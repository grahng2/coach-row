import { createError } from 'h3'
import type { Prisma } from '@prisma/client'
import { prisma } from './db'
import { metabolicService } from './services/metabolicService'
import { isNutritionTrackingEnabled } from './nutrition/feature'
import { formatDateUTC, formatUserDate, getUserTimezone } from './date'

/** Back to PENDING unless another workout is still linked to it. */
async function resetPlannedIfOrphaned(
  tx: Prisma.TransactionClient,
  plannedWorkoutId: string,
  workoutId: string
) {
  const others = await tx.workout.count({
    where: { plannedWorkoutId, id: { not: workoutId } }
  })
  if (others === 0) {
    await tx.plannedWorkout.update({
      where: { id: plannedWorkoutId },
      data: { completed: false, completionStatus: 'PENDING' }
    })
  }
}

async function refreshFueling(userId: string, date: Date) {
  try {
    if (await isNutritionTrackingEnabled(userId)) {
      await metabolicService.calculateFuelingPlanForDate(userId, date, { persist: true })
    }
  } catch (err) {
    console.error('[WorkoutLink] Failed to trigger regeneration:', err)
  }
}

/**
 * Links a completed workout to a planned workout on the same day and marks the planned one
 * COMPLETED (shared by `POST /api/workouts/:id/link` and the chat's `link_workout_to_planned`).
 * A workout already linked elsewhere is moved; its old planned workout goes back to PENDING.
 */
export async function linkWorkoutToPlanned(
  userId: string,
  workoutId: string,
  plannedWorkoutId: string
) {
  const [workout, plannedWorkout] = await Promise.all([
    prisma.workout.findFirst({ where: { id: workoutId, userId } }),
    prisma.plannedWorkout.findFirst({ where: { id: plannedWorkoutId, userId } })
  ])
  if (!workout || !plannedWorkout) {
    throw createError({ statusCode: 404, message: 'Workout or planned workout not found' })
  }

  const timezone = await getUserTimezone(userId)
  if (
    formatUserDate(workout.date, timezone, 'yyyy-MM-dd') !==
    formatDateUTC(plannedWorkout.date, 'yyyy-MM-dd')
  ) {
    throw createError({
      statusCode: 400,
      message: 'Workout and planned workout must be on the same day to link.'
    })
  }

  const previousPlannedWorkoutId =
    workout.plannedWorkoutId && workout.plannedWorkoutId !== plannedWorkoutId
      ? workout.plannedWorkoutId
      : null

  await prisma.$transaction(async (tx) => {
    await tx.workout.update({ where: { id: workoutId }, data: { plannedWorkoutId } })
    await tx.plannedWorkout.update({
      where: { id: plannedWorkoutId },
      data: { completed: true, completionStatus: 'COMPLETED' }
    })
    if (previousPlannedWorkoutId) {
      await resetPlannedIfOrphaned(tx, previousPlannedWorkoutId, workoutId)
    }
  })

  await refreshFueling(userId, workout.date)
  return { workout, plannedWorkout, previousPlannedWorkoutId }
}

/** Removes a workout's planned-workout link; the planned one goes back to PENDING if orphaned. */
export async function unlinkWorkoutFromPlanned(userId: string, workoutId: string) {
  const workout = await prisma.workout.findFirst({ where: { id: workoutId, userId } })
  if (!workout) throw createError({ statusCode: 404, message: 'Workout not found' })

  const plannedWorkoutId = workout.plannedWorkoutId
  if (!plannedWorkoutId) return { workout, plannedWorkoutId: null }

  await prisma.$transaction(async (tx) => {
    await tx.workout.update({ where: { id: workoutId }, data: { plannedWorkoutId: null } })
    await resetPlannedIfOrphaned(tx, plannedWorkoutId, workoutId)
  })

  await refreshFueling(userId, workout.date)
  return { workout, plannedWorkoutId }
}
