/**
 * Helper to calculate and update CTL/ATL for new workouts
 * This ensures training stress metrics are always up-to-date
 */

import { prisma } from './db'
import { computeDailyLoads, getStressScore, utcDayKey } from './training-stress'
import { getPowerThresholdForWorkout, normalizeTSS } from './normalize-tss'
import { workoutStreamRepository } from './repositories/workoutStreamRepository'

const verboseWorkoutStressLogs = process.env.CW_VERBOSE_WORKOUT_STRESS_LOGS === '1'

function getIntervalsSourceLoad(workout: {
  source?: string | null
  rawJson?: any
}): { ctl: number; atl: number } | null {
  if (workout.source !== 'intervals') return null

  const ctl = workout?.rawJson?.icu_ctl
  const atl = workout?.rawJson?.icu_atl

  if (typeof ctl !== 'number' || typeof atl !== 'number') return null

  return { ctl, atl }
}

function getAuthoritativeLoad(workout: {
  source?: string | null
  rawJson?: any
  ctl?: number | null
  atl?: number | null
}): { ctl: number; atl: number } | null {
  const intervalsLoad = getIntervalsSourceLoad(workout)
  if (intervalsLoad) return intervalsLoad

  if (workout.ctl === null || workout.ctl === undefined) return null
  if (workout.atl === null || workout.atl === undefined) return null

  return {
    ctl: workout.ctl,
    atl: workout.atl
  }
}

/**
 * Calculate and update CTL/ATL for a new or updated workout
 * Should be called after a workout is created/updated
 */
export async function calculateWorkoutStress(
  workoutId: string,
  userId: string
): Promise<{ ctl: number; atl: number }> {
  // Get the workout
  const workout = await prisma.workout.findUnique({
    where: { id: workoutId },
    select: {
      id: true,
      date: true,
      type: true,
      durationSec: true,
      normalizedPower: true,
      tss: true,
      trimp: true,
      ctl: true,
      atl: true,
      source: true,
      rawJson: true
    }
  })

  if (!workout) {
    throw new Error(`Workout ${workoutId} not found`)
  }

  // Only Intervals' own load is authoritative here; stored columns are recomputed below.
  const authoritativeLoad = getIntervalsSourceLoad(workout)

  // Intervals raw CTL/ATL are the source of truth. If they exist, keep columns aligned to them.
  if (authoritativeLoad) {
    if (workout.ctl !== authoritativeLoad.ctl || workout.atl !== authoritativeLoad.atl) {
      await prisma.workout.update({
        where: { id: workoutId },
        data: authoritativeLoad
      })
    }

    return authoritativeLoad
  }

  // Calculate stress score
  let tss = getStressScore(workout)
  if (verboseWorkoutStressLogs) {
    console.log(
      `[calculateWorkoutStress] Workout ${workout.id}: Initial TSS=${tss} (from DB=${workout.tss}, TRIMP=${workout.trimp})`
    )
  }

  if (tss === 0) {
    // If TSS is 0, try to calculate it from streams if available
    // This handles cases where TSS wasn't in the FIT file header but can be derived

    // Power TSS only against a threshold for THIS sport (a cycling FTP says nothing about
    // running power). ponytail: current profile threshold, not historical per date.
    const ftp = (await getPowerThresholdForWorkout(userId, workout.type)) ?? 0
    if (verboseWorkoutStressLogs) {
      console.log(`[calculateWorkoutStress] Power threshold ${ftp}W for ${workout.type}`)
    }

    if (ftp > 0) {
      const streams = await workoutStreamRepository.findByWorkoutId(workoutId)

      if (streams?.watts && Array.isArray(streams.watts) && streams.watts.length > 0) {
        // Simple TSS calculation: (sec * NP * IF) / (FTP * 3600) * 100
        // Need NP first. For now, let's use Average Power as a rough proxy if NP is missing
        // or re-implement simple NP calculation here
        const watts = streams.watts as number[]
        const avgPower = watts.reduce((a, b) => a + b, 0) / watts.length

        // Simple normalized power approximation (often ~5-10% higher than avg for variable rides)
        // Ideally we'd do the real 30s rolling avg calculation
        const np = workout.normalizedPower || avgPower

        const intensity = np / ftp
        // Streams can be per stroke/sample (Concept2), so use the recorded duration.
        const durationSec = workout.durationSec || watts.length

        const calculatedTss = ((durationSec * np * intensity) / (ftp * 3600)) * 100
        if (verboseWorkoutStressLogs) {
          console.log(
            `[calculateWorkoutStress] Calculated TSS fallback: ${calculatedTss} (FTP=${ftp}, NP=${np}, IF=${intensity}, Duration=${durationSec})`
          )
        }

        if (calculatedTss > 0) {
          // Update workout with calculated TSS
          await prisma.workout.update({
            where: { id: workoutId },
            data: {
              tss: Math.round(calculatedTss * 10) / 10,
              ftp: ftp // Store the FTP used for calculation!
            }
          })
          // Use this new TSS for CTL/ATL
          tss = Math.round(calculatedTss * 10) / 10
        }
      } else {
        if (verboseWorkoutStressLogs) {
          console.log(`[calculateWorkoutStress] No watts stream available for TSS calculation`)
        }
      }
    } else {
      if (verboseWorkoutStressLogs) {
        console.log(`[calculateWorkoutStress] User ${userId} has no FTP set, cannot calculate TSS`)
      }
    }

    // If still zero, try full normalization pipeline (HR stream, TRIMP, duration estimate).
    if (tss === 0) {
      try {
        const normalized = await normalizeTSS(workoutId, userId, false)
        if (normalized.tss !== null && normalized.tss > 0) {
          tss = normalized.tss
          if (verboseWorkoutStressLogs) {
            console.log(
              `[calculateWorkoutStress] Applied normalizeTSS fallback: ${tss} (source=${normalized.source}, method=${normalized.method})`
            )
          }
        }
      } catch (error) {
        console.error(
          `[calculateWorkoutStress] normalizeTSS fallback failed for workout ${workoutId}:`,
          error
        )
      }
    }
  }

  // A new workout changes its day's total and every later day, so recompute from its day.
  // ponytail: rewrites later workouts on each ingest; batch if backfills get slow.
  await recalculateStressAfterDate(userId, workout.date)
  const updated = await prisma.workout.findUnique({
    where: { id: workoutId },
    select: { ctl: true, atl: true }
  })
  return { ctl: updated?.ctl ?? 0, atl: updated?.atl ?? 0 }
}

/**
 * Recalculate CTL/ATL for all workouts from the (UTC) day of `afterDate` onwards,
 * one EWMA step per day (see computeDailyLoads).
 * Useful when a workout is added, deleted or modified
 */
export async function recalculateStressAfterDate(userId: string, afterDate: Date): Promise<number> {
  const dayStart = new Date(afterDate)
  dayStart.setUTCHours(0, 0, 0, 0)

  // End-of-day CTL/ATL of the last workout day before the affected day
  const lastGoodWorkout = await prisma.workout.findFirst({
    where: {
      userId,
      date: { lt: dayStart },
      isDuplicate: false
    },
    orderBy: { date: 'desc' },
    select: { date: true, ctl: true, atl: true, source: true, rawJson: true }
  })

  const lastGoodLoad = lastGoodWorkout ? getAuthoritativeLoad(lastGoodWorkout) : null
  const seed = lastGoodLoad ? { ...lastGoodLoad, day: utcDayKey(lastGoodWorkout!.date) } : null

  const workoutsToUpdate = await prisma.workout.findMany({
    where: {
      userId,
      date: { gte: dayStart },
      isDuplicate: false
    },
    orderBy: { date: 'asc' }
  })

  // Only Intervals' own load overrides; stored ctl/atl columns are what we're recomputing.
  const loads = computeDailyLoads(workoutsToUpdate, seed, getStressScore, getIntervalsSourceLoad)

  for (const [i, workout] of workoutsToUpdate.entries()) {
    const { ctl, atl } = loads[i]!
    if (workout.ctl !== ctl || workout.atl !== atl) {
      await prisma.workout.update({
        where: { id: workout.id },
        data: { ctl, atl }
      })
    }
  }

  return workoutsToUpdate.length
}
