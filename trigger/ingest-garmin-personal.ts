import './init'
import { logger, task } from '@trigger.dev/sdk/v3'
import { prisma } from '../server/utils/db'
import {
  ensureGarminPersonalToken,
  fetchGarminPersonalActivities,
  fetchGarminPersonalFitFile,
  fetchGarminPersonalWellness,
  GarminPersonalApiError
} from '../server/utils/garmin-personal'
import { shouldIngestWellness } from '../server/utils/integration-settings'
import { wellnessRepository } from '../server/utils/repositories/wellnessRepository'
import { normalizeStressScoreForStorage } from '../server/utils/wellness'
import { getUserLocalDate, getUserTimezone, parseCalendarDate } from '../server/utils/date'
import {
  parseFitFile,
  normalizeFitSession,
  reconstructSessionFromRecords
} from '../server/utils/fit'
import { normalizeGarminActivityType } from '../server/utils/activity-mapping'
import { workoutRepository } from '../server/utils/repositories/workoutRepository'
import { GarminService } from '../server/utils/services/garminService'
import { calculateWorkoutStress } from '../server/utils/calculate-workout-stress'
import { triggerWorkoutDeduplicationIfEnabled } from '../server/utils/trigger-workout-deduplication'
import { IntegrationAuthError } from '../server/utils/integration-errors'
import { refreshRowingGoalProgress } from '../server/utils/services/rowingGoalService'
import { autoUpdateRowingThresholds } from '../server/utils/services/rowingThresholdService'
import { userIngestionQueue } from './queues'
import type { IngestionResult } from './types'

export const ingestGarminPersonalTask = task({
  id: 'ingest-garmin-personal',
  queue: userIngestionQueue,
  maxDuration: 900,
  run: async (payload: {
    userId: string
    startDate: string
    endDate: string
  }): Promise<IngestionResult> => {
    const { userId, startDate, endDate } = payload

    const integration = await prisma.integration.findUnique({
      where: { userId_provider: { userId, provider: 'garmin_personal' } }
    })
    if (!integration?.refreshToken) {
      throw new IntegrationAuthError({
        provider: 'garmin_personal',
        integrationId: integration?.id || 'missing',
        code: 'AUTH_MISSING',
        message: 'Garmin personal API key not found. Reconnect Garmin.'
      })
    }

    await prisma.integration.update({
      where: { id: integration.id },
      data: {
        syncStatus: 'SYNCING',
        errorMessage: null,
        // ingest-all throttles on this (lastSyncAt only moves on success).
        settings: {
          ...((integration.settings as Record<string, any>) || {}),
          lastAttemptAt: new Date().toISOString()
        }
      }
    })

    let imported = 0
    let skipped = 0
    try {
      const token = await ensureGarminPersonalToken(integration)
      const activities = await fetchGarminPersonalActivities(token, startDate.slice(0, 10))
      logger.log('Garmin personal activities found', { count: activities.length })

      for (const activity of activities) {
        const externalId = String(activity.activityId)
        const existing = await workoutRepository.getByExternalId(userId, 'garmin', externalId)
        if (existing && (await prisma.fitFile.findUnique({ where: { workoutId: existing.id } }))) {
          continue // already fully imported
        }

        try {
          const fitBuffer = await fetchGarminPersonalFitFile(token, activity.activityId)
          const fitData = await parseFitFile(fitBuffer)
          const session =
            fitData.sessions[0] ??
            (fitData.records?.length ? reconstructSessionFromRecords(fitData.records) : null)
          if (!session) throw new Error('No session data in FIT file')

          const workoutData = {
            ...normalizeFitSession(
              session,
              userId,
              `garmin_${externalId}.fit`,
              activity.activityName
            ),
            source: 'garmin',
            externalId,
            type: normalizeGarminActivityType(activity.activityType?.typeKey || session.sport),
            description: null
          }
          const { record } = await workoutRepository.upsert(
            userId,
            'garmin',
            externalId,
            workoutData,
            workoutData
          )
          // Saves FIT bytes + streams and releases the parsed FIT data.
          await GarminService.ingestFitArtifactsForWorkout(
            userId,
            record.id,
            externalId,
            fitBuffer,
            fitData
          )
          await calculateWorkoutStress(record.id, userId).catch((error) =>
            logger.warn('Workout stress calculation failed', { workoutId: record.id, error })
          )
          imported++
        } catch (error) {
          if (error instanceof GarminPersonalApiError && error.statusCode === 401) throw error
          skipped++
          logger.error('Failed to import Garmin activity', { activityId: externalId, error })
        }
      }

      if (imported > 0) await triggerWorkoutDeduplicationIfEnabled(userId)

      // Wellness: first sync covers the whole window; later syncs only the last 28 days
      // (sleep + resting HR are one request per day each).
      let wellnessDays = 0
      if (shouldIngestWellness(integration.settings as Record<string, any> | null)) {
        // 'all' syncs pass endDate = today + 30 days (for Intervals planned workouts); wellness
        // can't be in the future, and a future end would push the 28-day window past today.
        const today = getUserLocalDate(await getUserTimezone(userId))
          .toISOString()
          .slice(0, 10)
        const wellnessEnd = [endDate.slice(0, 10), today].sort()[0]!
        const cap = new Date(`${wellnessEnd}T00:00:00Z`)
        cap.setUTCDate(cap.getUTCDate() - 27)
        const wellnessStart = integration.initialSyncCompleted
          ? [startDate.slice(0, 10), cap.toISOString().slice(0, 10)].sort()[1]!
          : startDate.slice(0, 10)

        const days = await fetchGarminPersonalWellness(token, wellnessStart, wellnessEnd)
        for (const [date, w] of days) {
          const utcDate = parseCalendarDate(date)
          if (!utcDate) continue
          const data: any = {
            userId,
            date: utcDate,
            hrv: w.hrv,
            restingHr: w.restingHr,
            avgSleepingHr: w.avgSleepingHr,
            sleepSecs: w.sleepSecs,
            sleepHours: w.sleepSecs ? Math.round((w.sleepSecs / 3600) * 10) / 10 : null,
            sleepScore: w.sleepScore,
            sleepDeepSecs: w.sleepDeepSecs,
            sleepRemSecs: w.sleepRemSecs,
            sleepLightSecs: w.sleepLightSecs,
            sleepAwakeSecs: w.sleepAwakeSecs,
            respiration: w.respiration,
            spO2: w.spO2,
            steps: w.steps,
            distanceMeters: w.distanceMeters,
            stress: normalizeStressScoreForStorage(w.stressLevel),
            // undefined = keep existing value (VO2 max is only reported on days it changes)
            recoveryScore: w.bodyBattery ?? undefined,
            vo2max: w.vo2max ?? undefined,
            rawJson: { garminPersonal: w.raw }
          }
          await wellnessRepository.upsert(userId, utcDate, data, data, 'garmin')
          wellnessDays++
        }
        logger.log('Garmin personal wellness days saved', { count: wellnessDays })
      }

      await prisma.integration.update({
        where: { id: integration.id },
        data: {
          syncStatus: 'SUCCESS',
          lastSyncAt: new Date(),
          initialSyncCompleted: true,
          errorMessage:
            skipped > 0 ? `${skipped} Garmin activity file(s) could not be imported.` : null
        }
      })

      // Always (not only on new imports): metres/week goals also change when a new week starts.
      await refreshRowingGoalProgress(userId).catch((error) =>
        logger.warn('Failed to refresh rowing goal progress', { userId, error })
      )
      await autoUpdateRowingThresholds(userId, 'Garmin sync', { changed: imported > 0 }).catch(
        (error) => logger.warn('Failed to update rowing thresholds', { userId, error })
      )

      return {
        success: true,
        counts: { workouts: imported, wellness: wellnessDays },
        skipped,
        userId,
        startDate,
        endDate
      }
    } catch (error) {
      const authFailed = error instanceof GarminPersonalApiError && error.statusCode === 401
      const message = authFailed
        ? 'Garmin rejected the personal API key (expired or deleted). Reconnect with a new key.'
        : error instanceof Error
          ? error.message
          : 'Garmin sync failed.'
      await prisma.integration.update({
        where: { id: integration.id },
        data: { syncStatus: 'FAILED', errorMessage: message }
      })
      throw authFailed
        ? new IntegrationAuthError({
            provider: 'garmin_personal',
            integrationId: integration.id,
            code: 'AUTH_REVOKED',
            statusCode: 401,
            message
          })
        : error
    }
  }
})
