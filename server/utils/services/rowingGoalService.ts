import { startOfISOWeek, startOfMonth } from 'date-fns'
import { fromZonedTime, toZonedTime } from 'date-fns-tz'
import { prisma } from '../db'
import { getUserTimezone } from '../date'
import {
  ROWING_GOAL_METRICS,
  getRowingGoalMetric,
  isRowingWorkoutType,
  splitToWatts
} from '../../../shared/rowing'

const ROWING_GOAL_IDS = ROWING_GOAL_METRICS.map((m) => m.id)

/** Start of the current ISO week / calendar month in the user's timezone, as a UTC instant. */
function periodStart(period: 'week' | 'month', timezone: string, now: Date): Date {
  try {
    const zoned = toZonedTime(now, timezone)
    return fromZonedTime(period === 'week' ? startOfISOWeek(zoned) : startOfMonth(zoned), timezone)
  } catch {
    return period === 'week' ? startOfISOWeek(now) : startOfMonth(now)
  }
}

async function bestTest(userId: string, type: string, lowerIsBetter: boolean, since: Date) {
  const best = async (date?: { gte: Date }) => {
    const agg = await prisma.metricHistory.aggregate({
      where: { userId, type, ...(date ? { date } : {}) },
      _min: { value: true },
      _max: { value: true }
    })
    return (lowerIsBetter ? agg._min.value : agg._max.value) ?? null
  }
  return (await best({ gte: since })) ?? (await best())
}

async function rowingWorkouts(userId: string, since: Date) {
  const workouts = await prisma.workout.findMany({
    where: { userId, isDuplicate: false, date: { gte: since } },
    select: { type: true, distanceMeters: true }
  })
  return workouts.filter((w) => isRowingWorkoutType(w.type))
}

/**
 * Current value of a rowing goal metric, in catalogue units. Null when there is no data
 * (or the metric is not a rowing catalogue id). `since` is the goal's creation time.
 */
export async function computeRowingGoalValue(
  userId: string,
  metricId: string,
  since: Date,
  timezone = 'UTC',
  now = new Date()
): Promise<number | null> {
  const metric = getRowingGoalMetric(metricId)
  if (!metric) return null

  if (metric.testType) return bestTest(userId, metric.testType, metric.lowerIsBetter, since)

  if (metric.id === 'ROWING_2K_WATTS') {
    const twoK = await bestTest(userId, 'ROWING_TEST_2K', true, since)
    const watts = twoK ? splitToWatts(twoK / 4) : null
    return watts ? Math.round(watts) : null
  }

  if (!metric.period) return null
  const from = metric.period === 'total' ? since : periodStart(metric.period, timezone, now)
  const workouts = await rowingWorkouts(userId, from)
  if (metric.kind === 'sessions') return workouts.length
  return Math.round(workouts.reduce((sum, w) => sum + (w.distanceMeters || 0), 0))
}

/**
 * Updates currentValue of the user's ACTIVE rowing goals. Never changes status. Returns the number updated.
 * Test/watts metrics (no period) never get worse than the goal's startValue (the athlete's value at
 * creation, possibly entered by hand without a logged test): current = better of best test and startValue.
 * startValue rather than the stored currentValue, so deleting a mistaken test row still lowers progress.
 */
export async function refreshRowingGoalProgress(userId: string, now = new Date()): Promise<number> {
  const goals = await prisma.goal.findMany({
    where: { userId, status: 'ACTIVE', metric: { in: ROWING_GOAL_IDS } },
    select: { id: true, metric: true, startValue: true, currentValue: true, createdAt: true }
  })
  if (!goals.length) return 0

  const timezone = await getUserTimezone(userId)
  let updated = 0
  for (const goal of goals) {
    let value = await computeRowingGoalValue(userId, goal.metric!, goal.createdAt, timezone, now)
    const metric = getRowingGoalMetric(goal.metric!)
    if (value !== null && goal.startValue != null && !metric?.period) {
      value = metric?.lowerIsBetter
        ? Math.min(value, goal.startValue)
        : Math.max(value, goal.startValue)
    }
    if (value === null || value === goal.currentValue) continue
    await prisma.goal.update({ where: { id: goal.id }, data: { currentValue: value } })
    updated++
  }
  return updated
}
