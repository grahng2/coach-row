import './init'
import { logger, task } from '@trigger.dev/sdk/v3'
import { prisma } from '../server/utils/db'
import {
  CONCEPT2_TYPES,
  Concept2ApiError,
  concept2Title,
  concept2ResultToWorkout,
  fetchConcept2FitFile,
  fetchConcept2Results
} from '../server/utils/concept2'
import {
  parseFitFile,
  normalizeFitSession,
  reconstructSessionFromRecords
} from '../server/utils/fit'
import { workoutRepository } from '../server/utils/repositories/workoutRepository'
import { GarminService } from '../server/utils/services/garminService'
import { calculateWorkoutStress } from '../server/utils/calculate-workout-stress'
import { triggerWorkoutDeduplicationIfEnabled } from '../server/utils/trigger-workout-deduplication'
import { IntegrationAuthError } from '../server/utils/integration-errors'
import { refreshRowingGoalProgress } from '../server/utils/services/rowingGoalService'
import { autoUpdateRowingThresholds } from '../server/utils/services/rowingThresholdService'
import { userIngestionQueue } from './queues'
import type { IngestionResult } from './types'

/**
 * FIT fields that beat the Logbook summary (real start time, maxima). Not average power: for
 * interval workouts the FIT session average includes the rests (155 W for a 203 W 3×20′), while
 * the summary's pace-derived watts match the monitor.
 */
const FIT_PREFERRED = ['date', 'maxHr', 'maxCadence'] as const

/** Concept2's FIT export gives the first stroke after a rest absurd power (25 000+ W). */
const MAX_PLAUSIBLE_WATTS = 2000

/** Replaces impossible power samples with the previous stroke's; returns the clean max. */
export function dropPowerSpikes(records: any[]): number {
  let previous = 0
  let max = 0
  for (const record of records) {
    if (record.power === undefined) continue
    if (record.power > MAX_PLAUSIBLE_WATTS) record.power = previous
    previous = record.power
    max = Math.max(max, record.power)
  }
  return max
}

export const ingestConcept2Task = task({
  id: 'ingest-concept2',
  queue: userIngestionQueue,
  maxDuration: 900,
  run: async (payload: {
    userId: string
    startDate: string
    endDate: string
  }): Promise<IngestionResult> => {
    const { userId, startDate, endDate } = payload

    const integration = await prisma.integration.findUnique({
      where: { userId_provider: { userId, provider: 'concept2' } }
    })
    if (!integration?.accessToken) {
      throw new IntegrationAuthError({
        provider: 'concept2',
        integrationId: integration?.id || 'missing',
        code: 'AUTH_MISSING',
        message: 'Concept2 token not found. Reconnect Concept2.'
      })
    }
    const token = integration.accessToken

    await prisma.integration.update({
      where: { id: integration.id },
      data: { syncStatus: 'SYNCING', errorMessage: null }
    })

    let imported = 0
    let skipped = 0
    try {
      for (const type of Object.keys(CONCEPT2_TYPES)) {
        const results = await fetchConcept2Results(token, type, startDate.slice(0, 10))
        logger.log('Concept2 results found', { type, count: results.length })

        for (const result of results) {
          const externalId = String(result.id)
          try {
            const existing = await workoutRepository.getByExternalId(userId, 'concept2', externalId)
            const hasFit =
              existing && (await prisma.fitFile.findUnique({ where: { workoutId: existing.id } }))
            const workoutData: any = concept2ResultToWorkout(result, userId)
            if (hasFit || (existing && !result.stroke_data)) {
              // Already imported: refresh only the Logbook payload (laps, comments), so the
              // FIT-derived start time and power stay.
              // Keep a title the user changed; replace one we generated (or the old
              // "Concept2 rower 2000m" style).
              const previous = (existing!.rawJson as any)?.concept2
              const autoTitle =
                existing!.title.startsWith('Concept2 ') ||
                (previous && existing!.title === concept2Title(previous))
              await prisma.workout.update({
                where: { id: existing!.id },
                data: {
                  rawJson: workoutData.rawJson,
                  description: workoutData.description,
                  ...(autoTitle ? { title: workoutData.title } : {})
                }
              })
              continue
            }
            let fit: { buffer: Buffer; data: Awaited<ReturnType<typeof parseFitFile>> } | null =
              null
            if (result.stroke_data) {
              try {
                const buffer = await fetchConcept2FitFile(token, result.id)
                const data = await parseFitFile(buffer)
                const maxWatts = dropPowerSpikes(data.records ?? [])
                const session =
                  data.sessions[0] ??
                  (data.records?.length ? reconstructSessionFromRecords(data.records) : null)
                if (session) {
                  const fromFit: any = normalizeFitSession(session, userId, `${externalId}.fit`)
                  for (const key of FIT_PREFERRED) if (fromFit[key]) workoutData[key] = fromFit[key]
                  if (maxWatts) workoutData.maxWatts = maxWatts
                  fit = { buffer, data }
                }
              } catch (error) {
                if (error instanceof Concept2ApiError && error.statusCode === 401) throw error
                logger.warn('Concept2 FIT export failed; using summary only', {
                  resultId: externalId,
                  error
                })
              }
            }

            const { record } = await workoutRepository.upsert(
              userId,
              'concept2',
              externalId,
              workoutData,
              workoutData
            )
            if (fit) {
              // Saves FIT bytes + streams (provider-agnostic despite the name).
              await GarminService.ingestFitArtifactsForWorkout(
                userId,
                record.id,
                externalId,
                fit.buffer,
                fit.data
              )
            }
            await calculateWorkoutStress(record.id, userId).catch((error) =>
              logger.warn('Workout stress calculation failed', { workoutId: record.id, error })
            )
            imported++
          } catch (error) {
            if (error instanceof Concept2ApiError && error.statusCode === 401) throw error
            skipped++
            logger.error('Failed to import Concept2 result', { resultId: externalId, error })
          }
        }
      }

      if (imported > 0) await triggerWorkoutDeduplicationIfEnabled(userId)

      await prisma.integration.update({
        where: { id: integration.id },
        data: {
          syncStatus: 'SUCCESS',
          lastSyncAt: new Date(),
          initialSyncCompleted: true,
          errorMessage: skipped > 0 ? `${skipped} Concept2 result(s) could not be imported.` : null
        }
      })

      // Always (not only on new imports): metres/week goals also change when a new week starts.
      await refreshRowingGoalProgress(userId).catch((error) =>
        logger.warn('Failed to refresh rowing goal progress', { userId, error })
      )
      await autoUpdateRowingThresholds(userId, 'Concept2 sync', { changed: imported > 0 }).catch(
        (error) => logger.warn('Failed to update rowing thresholds', { userId, error })
      )

      return { success: true, counts: { workouts: imported }, skipped, userId, startDate, endDate }
    } catch (error) {
      const authFailed = error instanceof Concept2ApiError && error.statusCode === 401
      const message = authFailed
        ? 'Concept2 rejected the token (revoked or expired). Reconnect with a new token.'
        : error instanceof Error
          ? error.message
          : 'Concept2 sync failed.'
      await prisma.integration.update({
        where: { id: integration.id },
        data: { syncStatus: 'FAILED', errorMessage: message }
      })
      throw authFailed
        ? new IntegrationAuthError({
            provider: 'concept2',
            integrationId: integration.id,
            code: 'AUTH_REVOKED',
            statusCode: 401,
            message
          })
        : error
    }
  }
})
