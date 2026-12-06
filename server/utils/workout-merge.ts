import { prisma } from './db'

type MergeWorkout = { id: string; plannedWorkoutId: string | null }

/**
 * Marks `secondary` as a duplicate of `primary` (shared by `POST /api/workouts/merge` and the
 * chat's `merge_workouts`): the primary takes over the secondary's planned-workout link if it
 * has none, and the primary is un-marked as a duplicate.
 */
export async function markWorkoutAsDuplicate(primary: MergeWorkout, secondary: MergeWorkout) {
  await prisma.$transaction(async (tx) => {
    if (!primary.plannedWorkoutId && secondary.plannedWorkoutId) {
      await tx.workout.update({
        where: { id: primary.id },
        data: { plannedWorkoutId: secondary.plannedWorkoutId }
      })
      await tx.plannedWorkout.update({
        where: { id: secondary.plannedWorkoutId },
        data: { completed: true, completionStatus: 'COMPLETED' }
      })
    }
    await tx.workout.update({
      where: { id: secondary.id },
      data: { isDuplicate: true, duplicateOf: primary.id }
    })
    await tx.workout.update({
      where: { id: primary.id },
      data: { isDuplicate: false, duplicateOf: null }
    })
  })
}

/**
 * Heart rate from another recording, sampled at `targetTime` (seconds from the target's start).
 * `offsetSec` = seconds from the source's start to the target's start. Samples with no source
 * reading within `maxGapSec` are 0 (stream columns can't hold nulls; 0 = no reading).
 */
export function alignHeartRate(
  targetTime: number[],
  sourceTime: number[],
  sourceHr: number[],
  offsetSec: number,
  maxGapSec = 10
): number[] {
  let j = 0
  return targetTime.map((t) => {
    const want = t + offsetSec
    while (
      j + 1 < sourceTime.length &&
      Math.abs(sourceTime[j + 1]! - want) <= Math.abs(sourceTime[j]! - want)
    )
      j++
    const hr = sourceHr[j]
    return sourceTime.length && Math.abs(sourceTime[j]! - want) <= maxGapSec && hr && hr > 0
      ? hr
      : 0
  })
}
