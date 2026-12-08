import { createError } from 'h3'
import { Prisma } from '@prisma/client'
import { prisma } from './db'
import { publishActivityEvent } from './activity-realtime'
import { plannedWorkoutRepository } from './repositories/plannedWorkoutRepository'
import { workoutRepository } from './repositories/workoutRepository'
import { metabolicService } from './services/metabolicService'
import { isNutritionTrackingEnabled } from './nutrition/feature'
import { computeStructuredWorkoutHash } from './planned-workout-structure-sync'
import { enqueuePlannedWorkoutStructureGeneration } from './planned-workout-structure-trigger'
import { sportSettingsRepository } from './repositories/sportSettingsRepository'
import { resolveWorkoutTargeting } from '../../trigger/utils/workout-targeting'
import { writeCanonicalPlannedWorkoutStructure } from './canonical-planned-workout-write'
import { adaptStructuredWorkout } from '../../shared/structured-workout-contract'
import { deletePlannedWorkoutForUser } from './planned-workout-service'

// Shared by the planned-workout status/cleanup API routes and the chat tools (ai-tools/planned-status.ts).

async function getOwned(userId: string, plannedWorkoutId: string) {
  const plannedWorkout = await plannedWorkoutRepository.getById(plannedWorkoutId, userId)
  if (!plannedWorkout) throw createError({ statusCode: 404, message: 'Planned workout not found' })
  return plannedWorkout
}

/** Planned dates are date-only (UTC midnight): an inclusive YYYY-MM-DD range in UTC. */
export const plannedDateRange = (startDate: string, endDate: string) => ({
  gte: new Date(`${startDate}T00:00:00Z`),
  lte: new Date(`${endDate}T23:59:59.999Z`)
})

export async function skipPlannedWorkout(userId: string, plannedWorkoutId: string) {
  await getOwned(userId, plannedWorkoutId)
  return plannedWorkoutRepository.update(plannedWorkoutId, userId, {
    completed: false,
    completionStatus: 'SKIPPED'
  })
}

/** Marks a planned workout COMPLETED, optionally linking an actual workout to it. */
export async function completePlannedWorkout(
  userId: string,
  plannedWorkoutId: string,
  workoutId?: string | null
) {
  const plannedWorkout = await getOwned(userId, plannedWorkoutId)

  let updatedWorkout = null
  if (workoutId) {
    const workout = await workoutRepository.getById(workoutId, userId)
    if (!workout) throw createError({ statusCode: 404, message: 'Workout not found' })
    updatedWorkout = await workoutRepository.update(workoutId, {
      plannedWorkout: { connect: { id: plannedWorkoutId } }
    })
  }

  const updatedPlannedWorkout = await plannedWorkoutRepository.update(plannedWorkoutId, userId, {
    completed: true,
    completionStatus: 'COMPLETED'
  })

  try {
    if (await isNutritionTrackingEnabled(userId)) {
      const targetDate = new Date(updatedWorkout?.date || plannedWorkout.date)
      await metabolicService.calculateFuelingPlanForDate(userId, targetDate, { persist: true })
    }
  } catch (err) {
    console.error('[PlannedWorkoutComplete] Failed to trigger regeneration:', err)
  }

  return { plannedWorkout: updatedPlannedWorkout, workout: updatedWorkout }
}

/** Back to PENDING. Refused (409) while a completed workout is linked: unlink that instead. */
export async function resetPlannedWorkoutStatus(userId: string, plannedWorkoutId: string) {
  await getOwned(userId, plannedWorkoutId)
  const linked = await prisma.workout.findFirst({
    where: { plannedWorkoutId, userId },
    select: { id: true }
  })
  if (linked) {
    throw createError({
      statusCode: 409,
      message: `Completed workout ${linked.id} is linked to this planned workout; unlink it instead.`,
      data: { linkedWorkoutId: linked.id }
    })
  }
  return plannedWorkoutRepository.update(plannedWorkoutId, userId, {
    completed: false,
    completionStatus: 'PENDING'
  })
}

export interface BulkDeleteCalendarInput {
  startDate: string
  endDate: string
  source: 'all' | 'intervals' | 'coach-wattz'
  keyword?: string
  preview: boolean
}

/** `POST /api/workouts/planned/bulk-delete`: planned workouts, events and notes in a date range. */
export async function bulkDeleteCalendarItems(userId: string, body: BulkDeleteCalendarInput) {
  const range = plannedDateRange(body.startDate, body.endDate)
  const plannedWorkoutWhere: any = { userId, date: range }
  const eventWhere: any = { userId, date: range }
  const noteWhere: any = { userId, startDate: range }

  if (body.source === 'intervals') {
    plannedWorkoutWhere.externalId = { not: null }
    eventWhere.source = 'intervals'
    noteWhere.source = 'intervals'
  } else if (body.source === 'coach-wattz') {
    plannedWorkoutWhere.externalId = null
    eventWhere.source = { not: 'intervals' }
    noteWhere.source = { not: 'intervals' }
  }

  if (body.keyword) {
    const contains = { contains: body.keyword, mode: 'insensitive' }
    plannedWorkoutWhere.title = contains
    eventWhere.title = contains
    noteWhere.title = contains
  }

  if (body.preview) {
    const [plannedWorkouts, events, notes] = await Promise.all([
      prisma.plannedWorkout.count({ where: plannedWorkoutWhere }),
      prisma.event.count({ where: eventWhere }),
      prisma.calendarNote.count({ where: noteWhere })
    ])
    return {
      success: true,
      preview: true,
      counts: { plannedWorkouts, events, notes, total: plannedWorkouts + events + notes }
    }
  }

  const [deletedWorkouts, deletedEvents, deletedNotes] = await prisma.$transaction([
    prisma.plannedWorkout.deleteMany({ where: plannedWorkoutWhere }),
    prisma.event.deleteMany({ where: eventWhere }),
    prisma.calendarNote.deleteMany({ where: noteWhere })
  ])
  return {
    success: true,
    preview: false,
    deleted: {
      plannedWorkouts: deletedWorkouts.count,
      events: deletedEvents.count,
      notes: deletedNotes.count,
      total: deletedWorkouts.count + deletedEvents.count + deletedNotes.count
    }
  }
}

/**
 * Deletes the user's planned workouts with these ids (others' ids 404) one by one through
 * `deletePlannedWorkoutForUser`, so Intervals.icu copies are deleted too and fueling is
 * regenerated. Callers cap the list (chat: 60).
 */
export async function deletePlannedWorkoutsByIds(userId: string, ids: string[]) {
  const results: Array<{ id: string; success: boolean; error?: string }> = []
  for (const id of ids) {
    try {
      await deletePlannedWorkoutForUser(userId, id)
      results.push({ id, success: true })
    } catch (e: any) {
      results.push({ id, success: false, error: e?.message || 'Failed to delete' })
    }
  }
  const deleted = results.filter((r) => r.success).length
  if (deleted) {
    await publishActivityEvent(userId, {
      scope: 'calendar',
      entityType: 'bulk',
      reason: 'deleted'
    })
  }
  return { deleted, results }
}

export type ConflictResolution = 'keep_local' | 'accept_remote' | 'regenerate'
export const CONFLICT_RESOLUTIONS: ConflictResolution[] = [
  'keep_local',
  'accept_remote',
  'regenerate'
]

/** Resolves a persisted Intervals/local structure conflict without discarding audit data. */
export async function resolvePlannedWorkoutConflict(
  userId: string,
  id: string,
  resolution: ConflictResolution,
  source: 'api' | 'chat' = 'api'
) {
  if (!CONFLICT_RESOLUTIONS.includes(resolution)) {
    throw createError({ statusCode: 400, message: 'Invalid conflict resolution' })
  }
  const workout = await prisma.plannedWorkout.findFirst({ where: { id, userId } })
  if (!workout) throw createError({ statusCode: 404, message: 'Workout not found' })
  if (!workout.syncConflict && resolution !== 'regenerate') {
    throw createError({ statusCode: 409, message: 'Workout has no pending remote conflict' })
  }

  if (resolution === 'regenerate') {
    const queued = await enqueuePlannedWorkoutStructureGeneration({
      userId,
      plannedWorkoutId: id,
      source
    })
    return { success: queued.status === 'queued', resolution, generation: queued, workout }
  }

  if (resolution === 'keep_local') {
    const updated = await prisma.plannedWorkout.update({
      where: { id },
      data: {
        syncConflict: false,
        pendingRemoteStructuredWorkout: Prisma.DbNull,
        modifiedLocally: true,
        syncStatus: 'PENDING',
        structureRevision: { increment: 1 }
      }
    })
    return { success: true, resolution, workout: updated }
  }

  const remote = adaptStructuredWorkout(workout.pendingRemoteStructuredWorkout, {
    source: 'INTERVALS_IMPORT',
    zoneProfileSnapshot: (workout.pendingRemoteStructuredWorkout as any)?.zoneProfileSnapshot
  })
  if (!remote)
    throw createError({ statusCode: 409, message: 'Pending remote structure is invalid' })

  const sportSettings = await sportSettingsRepository.getForActivityType(userId, workout.type || '')
  const { targetPolicy } = resolveWorkoutTargeting(sportSettings)
  const refs = {
    ftp: Number(sportSettings?.ftp || 250),
    lthr: Number(sportSettings?.lthr || 0),
    maxHr: Number(sportSettings?.maxHr || 0),
    thresholdPace: Number(sportSettings?.thresholdPace || 0)
  }

  const write = await writeCanonicalPlannedWorkoutStructure({
    plannedWorkoutId: id,
    source: 'INTERVALS_IMPORT',
    structure: remote,
    zoneProfileSnapshot: remote.zoneProfileSnapshot,
    syncStatus: 'SYNCED',
    refs,
    fallbackOrder: targetPolicy.fallbackOrder as Array<'power' | 'heartRate' | 'pace' | 'rpe'>,
    preservePlannedDuration: workout.durationSec,
    extra: {
      rawJson: {
        ...((workout.rawJson as any) || {}),
        acceptedRemoteStructureHash: computeStructuredWorkoutHash(remote),
        acceptedRemoteStructureAt: new Date().toISOString(),
        acceptedRemoteProvider: 'intervals'
      },
      lastRemoteStructureSeenAt: workout.lastRemoteStructureSeenAt || new Date(),
      remoteStructureHash: computeStructuredWorkoutHash(remote)
    }
  })

  return { success: true, resolution, workout: write.workout, stale: write.stale }
}
