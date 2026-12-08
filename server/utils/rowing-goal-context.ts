import { workoutRepository } from './repositories/workoutRepository'
import { sportSettingsRepository } from './repositories/sportSettingsRepository'
import { rowingTestService } from './services/rowingTestService'
import { getStartOfDaysAgoUTC, formatUserDate } from './date'
import { buildRowingAthleteContext } from './rowing-coach-context'
import {
  ROWING_GOAL_METRICS,
  averageSplit,
  formatRowingGoalValue,
  formatRowingPace,
  formatRowingPower,
  getRowingGoalMetric,
  isRowingSportProfile,
  isRowingWorkoutType,
  parseRowingGoalInput,
  speedToSplit
} from '../../shared/rowing'

/** Rowing goal prompt helpers, shared by the suggest-goals and review-goals tasks. */

/** Units the model must use for each rowing goal metric, for prompts. */
export const ROWING_GOAL_METRICS_GUIDE = ROWING_GOAL_METRICS.map((m) => {
  const unit =
    m.kind === 'time'
      ? 'seconds, lower is better (6:55.0 = 415)'
      : m.kind === 'watts'
        ? 'watts'
        : m.kind === 'sessions'
          ? 'sessions'
          : 'metres'
  return `- ${m.id}: ${m.label} (${unit})`
}).join('\n')

const toNumber = (metricId: string, value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null
  if (typeof value === 'string') return parseRowingGoalInput(metricId, value)
  return null
}

/**
 * Rowing goals: metric → catalogue id (case-insensitive), values → catalogue units ("6:55" → 415 s),
 * and the description gets the formatted values (time + split /500m + watts).
 * Other goals pass through unchanged.
 */
export function normalizeRowingGoalSuggestion<T extends Record<string, any>>(goal: T): T {
  const id = typeof goal.metric === 'string' ? goal.metric.trim().toUpperCase() : ''
  const metric = getRowingGoalMetric(id)
  if (!metric) return goal
  const currentValue = toNumber(id, goal.currentValue)
  const targetValue = toNumber(id, goal.targetValue)
  const values = [
    currentValue !== null ? formatRowingGoalValue(id, currentValue) : null,
    targetValue !== null ? formatRowingGoalValue(id, targetValue) : null
  ]
    .filter(Boolean)
    .join(' → ')
  const description = String(goal.description || '')
  return {
    ...goal,
    metric: id,
    currentValue: currentValue ?? undefined,
    targetValue: targetValue ?? undefined,
    description:
      values && !description.includes(values)
        ? `${description}${description ? '\n\n' : ''}${metric.label}: ${values}`
        : description
  }
}

/** Split · watts for a workout: measured watts if present, else from speed/distance (Concept2 formula). */
function workoutPace(w: {
  averageWatts?: number | null
  averageSpeed?: number | null
  durationSec: number
  distanceMeters?: number | null
}): string {
  if (w.averageWatts) return formatRowingPower(w.averageWatts)
  return formatRowingPace(
    speedToSplit(w.averageSpeed) ?? averageSplit(w.durationSec, w.distanceMeters)
  )
}

/**
 * Rowing context for goal prompts: 2k reference + latest tests, test history, the last 20 rowing
 * sessions (metres, split · watts, spm) and rowing metres per week over 8 weeks.
 * isRower: rowing sport profile, rowing tests, or rowing sessions in the last 8 weeks.
 */
export async function loadRowingGoalContext(userId: string, timezone: string, todayEnd: Date) {
  const [sportSettings, tests, workouts] = await Promise.all([
    sportSettingsRepository.getByUserId(userId).catch(() => [] as any[]),
    rowingTestService.list(userId).catch(() => []),
    workoutRepository.getForUser(userId, {
      startDate: getStartOfDaysAgoUTC(timezone, 56),
      endDate: todayEnd,
      orderBy: { date: 'desc' },
      includeDuplicates: false,
      select: {
        date: true,
        title: true,
        type: true,
        durationSec: true,
        distanceMeters: true,
        averageWatts: true,
        averageSpeed: true,
        averageCadence: true,
        averageHr: true,
        normalizedHr: true
      }
    })
  ])
  const rowingProfile = (sportSettings as any[]).find((s) => isRowingSportProfile(s.types))
  const twoKSec: number | null = (rowingProfile?.zoneConfiguration as any)?.rowing2kSec ?? null
  const rows = (workouts as any[]).filter((w) => isRowingWorkoutType(w.type))
  const isRower = !!rowingProfile || tests.length > 0 || rows.length > 0

  const lines = [
    buildRowingAthleteContext(
      {
        twoKSec,
        zoneConfiguration: rowingProfile?.zoneConfiguration,
        powerZones: (rowingProfile?.powerZones as any) ?? null,
        hrZones: (rowingProfile?.hrZones as any) ?? null,
        maxHr:
          rowingProfile?.maxHr ?? (sportSettings as any[]).find((s) => s.isDefault)?.maxHr ?? null,
        tests
      },
      { includeChatTools: false }
    ).trimEnd()
  ]
  if (tests.length) {
    lines.push('- Test history (newest first):')
    for (const t of tests.slice(0, 15)) {
      lines.push(
        `  - ${new Date(t.date).toISOString().slice(0, 10)} ${t.type}: ${formatRowingGoalValue(t.type, t.value)}${t.notes ? ` [${t.notes}]` : ''}`
      )
    }
  }

  const weekMs = 7 * 24 * 3600 * 1000
  const weekly = Array.from({ length: 8 }, () => 0)
  for (const w of rows) {
    const i = Math.floor((todayEnd.getTime() - new Date(w.date).getTime()) / weekMs)
    if (i >= 0 && i < 8) weekly[i]! += w.distanceMeters || 0
  }
  lines.push(
    `- Rowing metres per week, last 8 weeks (newest first): ${weekly.map((m) => Math.round(m).toLocaleString('en-US')).join(', ')}`
  )
  if (rows.length) {
    lines.push('- Recent rowing sessions (newest first):')
    for (const w of rows.slice(0, 20)) {
      const parts = [
        w.distanceMeters ? `${Math.round(w.distanceMeters).toLocaleString('en-US')} m` : null,
        `${Math.round(w.durationSec / 60)} min`,
        workoutPace(w),
        w.averageCadence ? `${w.averageCadence} spm` : null,
        w.averageHr
          ? `${w.averageHr} bpm${w.normalizedHr ? ` (normalized ${w.normalizedHr})` : ''}`
          : null
      ].filter((p) => p && p !== '—')
      lines.push(`  - ${formatUserDate(w.date, timezone)} ${w.title}: ${parts.join(', ')}`)
    }
  } else {
    lines.push('- Recent rowing sessions: none in the last 8 weeks.')
  }
  return { isRower, tests, text: `${lines.join('\n')}\n` }
}

export const ROWING_GOAL_GUIDANCE = `ROWING GOALS (rowing / Concept2 erg is the primary sport on Coach Row):
- Rowing goals MUST set "metric" to one of these catalogue ids, with currentValue/targetValue in its units:
${ROWING_GOAL_METRICS_GUIDE}
- Use PERFORMANCE for test targets (2k, 6k, 30' r20, 2k watts), CONSISTENCY for volume/frequency (metres per week/month, sessions per week), EVENT for head races, regattas and challenges (e.g. Concept2 Holiday Challenge 200,000 m; for EVENT goals with a metres target use ROWING_METERS_TOTAL).
- Every rowing intensity in titles/descriptions MUST give split /500m AND watts (Concept2: watts = 2.80 / (split/500)^3), e.g. "2k 7:05.0 → 6:55.0 (1:43.8 /500m · 313 W) in 12 weeks", "6k sub-22:00 (1:50.0 /500m · 263 W)", "30' r20 8,000 m (1:52.5 /500m · 246 W)", "200,000 m per month".
- Realistic rates: trained rowers improve the 2k by ~1–3% per 8–12 week training block (6:55 → ~6:45 at best); novices (first year) 5–10%+. 6k/30' r20 improve similarly with aerobic volume. Volume goals: add ~10% per month at most.
- Base targets on the athlete's test results and recent sessions below; if no 2k is recorded, suggest a 2k (or 6k) test first.`
