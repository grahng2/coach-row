import { createError } from 'h3'
import { prisma } from './db'
import { dispatchTask } from './task-dispatcher'
import { publishTaskRunStartedEvent } from './task-run-events'
import { workoutRepository } from './repositories/workoutRepository'
import { getUserTimezone, getUserLocalDate } from './date'
import { formatSyncInProgressMessage, resolveSyncAllBlock } from './integration-sync-guard'

/**
 * Workout analysis / duplicate / sync operations shared by the API routes and the chat tools.
 * Errors are thrown as h3 errors (statusCode + message). Quota checks stay with the caller.
 */

const errMsg = (error: unknown) => (error instanceof Error ? error.message : 'Unknown error')

export async function startWorkoutAnalysis(userId: string, workoutId: string) {
  const workout = await workoutRepository.getById(workoutId, userId)
  if (!workout) throw createError({ statusCode: 404, message: 'Workout not found' })

  // Prevent duplicate concurrent analyses
  if (workout.aiAnalysisStatus === 'PROCESSING') {
    return {
      success: true,
      workoutId,
      status: 'PROCESSING',
      message: 'Analysis is currently being generated'
    }
  }

  try {
    await workoutRepository.updateStatus(workoutId, 'PENDING')
    const handle = await dispatchTask(
      'analyze-workout',
      { workoutId },
      { concurrencyKey: userId, tags: [`user:${userId}`], id: workoutId }
    )
    await publishTaskRunStartedEvent(userId, 'analyze-workout', handle)
    return {
      success: true,
      workoutId,
      jobId: handle.id,
      status: 'PENDING',
      message: 'Workout analysis started'
    }
  } catch (error) {
    await workoutRepository.updateStatus(workoutId, 'FAILED')
    throw createError({
      statusCode: 500,
      message: `Failed to trigger workout analysis: ${errMsg(error)}`
    })
  }
}

export async function startAdherenceAnalysis(userId: string, workoutId: string) {
  const workout = await prisma.workout.findFirst({
    where: { id: workoutId, userId },
    select: { id: true, plannedWorkoutId: true }
  })
  if (!workout) throw createError({ statusCode: 404, message: 'Workout not found' })
  if (!workout.plannedWorkoutId) {
    throw createError({ statusCode: 400, message: 'Workout is not linked to a plan' })
  }

  try {
    const handle = await dispatchTask(
      'analyze-plan-adherence',
      { workoutId: workout.id, plannedWorkoutId: workout.plannedWorkoutId },
      { tags: [`user:${userId}`] }
    )
    await publishTaskRunStartedEvent(userId, 'analyze-plan-adherence', handle)
    return { success: true, taskId: handle.id, status: 'PENDING' }
  } catch (error) {
    console.error('Failed to trigger adherence analysis:', error)
    throw createError({ statusCode: 500, message: 'Failed to start analysis' })
  }
}

/** Make a duplicate workout the primary one; the old primary (and its other duplicates) follow it. */
export async function promoteWorkout(userId: string, id: string) {
  const workoutToPromote = await prisma.workout.findFirst({ where: { id, userId } })
  if (!workoutToPromote) throw createError({ statusCode: 404, message: 'Workout not found' })

  if (!workoutToPromote.isDuplicate || !workoutToPromote.duplicateOf) {
    throw createError({
      statusCode: 400,
      message: 'This workout is not a duplicate and cannot be promoted'
    })
  }

  const oldPrimaryId = workoutToPromote.duplicateOf
  const oldPrimaryWorkout = await prisma.workout.findFirst({ where: { id: oldPrimaryId, userId } })
  if (!oldPrimaryWorkout) {
    throw createError({ statusCode: 404, message: 'Primary workout not found' })
  }

  try {
    await prisma.$transaction(async (tx) => {
      // The new primary takes the old one's planned-workout link if it has none.
      const plannedWorkoutId =
        !workoutToPromote.plannedWorkoutId && oldPrimaryWorkout.plannedWorkoutId
          ? oldPrimaryWorkout.plannedWorkoutId
          : undefined

      await tx.workout.update({
        where: { id },
        data: {
          isDuplicate: false,
          duplicateOf: null,
          ...(plannedWorkoutId ? { plannedWorkoutId } : {})
        }
      })
      await tx.workout.update({
        where: { id: oldPrimaryId },
        data: { isDuplicate: true, duplicateOf: id }
      })
      await tx.workout.updateMany({
        where: { userId, duplicateOf: oldPrimaryId, id: { not: id } },
        data: { duplicateOf: id }
      })
    })
    return { success: true, previousPrimaryId: oldPrimaryId }
  } catch (error) {
    console.error('Error promoting workout:', error)
    throw createError({ statusCode: 500, message: 'Failed to promote workout' })
  }
}

export async function startDeduplication(
  userId: string,
  opts: { dryRun?: boolean; targetBestWorkoutIds?: unknown } = {}
) {
  const { dryRun, targetBestWorkoutIds } = opts
  const targetIds = Array.isArray(targetBestWorkoutIds)
    ? [...targetBestWorkoutIds].map(String).sort()
    : []
  const idempotencyKey = `deduplicate-workouts:manual:${userId}:${dryRun ? 'dry' : 'live'}:${targetIds.join(',') || 'all'}`
  try {
    const handle = await dispatchTask(
      'deduplicate-workouts',
      { userId, dryRun, targetBestWorkoutIds },
      {
        concurrencyKey: userId,
        tags: [`user:${userId}`],
        idempotencyKey,
        idempotencyKeyTTL: '2m'
      }
    )
    return { success: true, taskId: handle.id }
  } catch (error) {
    console.error('Error triggering workout deduplication:', error)
    throw createError({ statusCode: 500, message: 'Failed to trigger workout deduplication' })
  }
}

/**
 * Start the ingest-all sync (sidebar Sync button). Window: `days` back (default 7) to
 * today + 30 days (planned workouts). Throws 409 SYNC_IN_PROGRESS when a sync is running.
 */
export async function startSyncAll(userId: string, days?: number) {
  const timezone = await getUserTimezone(userId)
  const now = getUserLocalDate(timezone) // UTC midnight of user's "today"
  const startDate = new Date(now)
  startDate.setUTCDate(startDate.getUTCDate() - (days || 7))
  const endDate = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)

  const block = await resolveSyncAllBlock(userId)
  if (block.blocked) {
    throw createError({
      statusCode: 409,
      message: formatSyncInProgressMessage(block),
      data: { code: 'SYNC_IN_PROGRESS', provider: block.provider, reason: block.reason }
    })
  }

  try {
    const handle = await dispatchTask(
      'ingest-all',
      {
        userId,
        startDate: startDate.toISOString(),
        endDate: endDate.toISOString(),
        manualSync: true
      },
      { concurrencyKey: userId, tags: [`user:${userId}`] }
    )
    await publishTaskRunStartedEvent(userId, 'ingest-all', handle)
    return {
      success: true,
      jobId: handle.id,
      provider: 'all',
      message: 'Started syncing all data',
      dateRange: { start: startDate.toISOString(), end: endDate.toISOString() }
    }
  } catch (error) {
    console.error(`[Sync] Failed to trigger task:`, error)
    throw createError({ statusCode: 500, message: `Failed to trigger sync: ${errMsg(error)}` })
  }
}
