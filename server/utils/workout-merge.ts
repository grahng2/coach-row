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
 * `offsetSec` = seconds from the source's start to the target's start. A sample gets the nearest
 * source reading if it is within `maxGapSec`, or if it falls between two source readings at most
 * `MAX_SPARSE_SPACING_SEC` apart (Garmin smart recording logs HR every ~1–15 s). Otherwise 0
 * (stream columns can't hold nulls; 0 = no reading).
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
    if (!sourceTime.length || !hr || hr <= 0) return 0
    const at = sourceTime[j]!
    if (Math.abs(at - want) <= maxGapSec) return hr
    // between two readings of a sparse recording
    const k = want > at ? j + 1 : j - 1
    const other = sourceTime[k]
    return other !== undefined && Math.abs(other - at) <= MAX_SPARSE_SPACING_SEC ? hr : 0
  })
}

// ponytail: fixed bound; a longer hole is treated as a dropout. Tune if real recordings are sparser.
const MAX_SPARSE_SPACING_SEC = 60

/**
 * Merges copied HR into a target that may already have its own: the target's readings win, the
 * copy only fills samples without one. (Overwriting replaced a full ride's HR, avg 129 / max 140,
 * with 5 min of another recording.)
 */
export function fillHeartRateGaps(
  targetHr: number[] | null | undefined,
  copiedHr: number[]
): number[] {
  if (targetHr?.length !== copiedHr.length) return copiedHr
  return copiedHr.map((v, i) => (targetHr[i]! > 0 ? targetHr[i]! : v))
}

/** Avg/max of the non-zero readings, for the workout summary. */
export function heartRateSummary(hr: number[]): { averageHr: number; maxHr: number } | null {
  const readings = hr.filter((v) => v > 0)
  if (!readings.length) return null
  return {
    averageHr: Math.round(readings.reduce((a, b) => a + b, 0) / readings.length),
    maxHr: Math.max(...readings)
  }
}

// --- Back-to-back sessions (e.g. an outdoor warm-up ride, then the indoor ride) ---

type Series = number[] | boolean[] | null | undefined
export type StreamPart = { time?: number[] | null; [column: string]: unknown }

/** Columns padded by repeating the other part's nearest value (a 0 would be a fake reading). */
const HOLD_NEAREST = new Set(['altitude', 'latlng', 'temp'])
/** Per-sample series of a stream (`latlng` = [lat, lng] pairs). */
export const APPEND_SERIES = [
  'distance',
  'velocity',
  'heartrate',
  'cadence',
  'watts',
  'altitude',
  'latlng',
  'grade',
  'moving',
  'temp',
  'torque',
  'leftRightBalance',
  'hrv',
  'respiration',
  'targetPower'
] as const

/**
 * Joins two recordings into one time axis starting at `first` (the earlier one). `second`'s
 * samples are placed `gapSec` after `first`'s start; nothing is inserted in between (the chart's
 * axis is the sample list, so the gap shows as a jump in time, not as zeros). Cumulative distance
 * continues from `first`. No column is ever dropped: where only one part has a column, the other
 * part is padded (stream columns can't hold nulls): altitude/GPS/temperature repeat the nearest
 * value, `moving` = false, everything else 0 (= no reading; distance then holds its last value).
 * A part without samples leaves the other's columns unchanged. GPS that doesn't line up with its
 * part's `time` (null points are skipped on write) is concatenated as-is so the map keeps it.
 */
export function appendStreams(
  first: StreamPart | null | undefined,
  second: StreamPart | null | undefined,
  gapSec: number
): Record<string, unknown> & { time: number[] } {
  const t1 = first?.time ?? []
  const t2 = second?.time ?? []
  const out: Record<string, unknown> & { time: number[] } = {
    time: [...t1, ...t2.map((t) => Math.round(t + gapSec))]
  }
  const aligned = (part: StreamPart | null | undefined, times: number[], col: string) => {
    const v = part?.[col] as Series
    return Array.isArray(v) && v.length && v.length === times.length ? (v as any[]) : null
  }
  for (const col of APPEND_SERIES) {
    let a = aligned(first, t1, col)
    let b = aligned(second, t2, col)
    if (col === 'latlng') {
      const raw = (p: StreamPart | null | undefined) => (p?.latlng as any[] | undefined) ?? []
      if ((!a && raw(first).length) || (!b && raw(second).length)) {
        out.latlng = [...raw(first), ...raw(second)]
        continue
      }
    }
    if (!a && !b) continue
    const pad = (n: number, nearest: unknown) =>
      new Array(n).fill(HOLD_NEAREST.has(col) ? nearest : col === 'moving' ? false : 0) as unknown[]
    a ??= pad(t1.length, b![0])
    b ??= pad(t2.length, a.at(-1))
    if (col === 'distance') {
      const last = (a as number[]).at(-1) ?? 0
      b = (b as number[]).map((d) => d + last)
    }
    out[col] = [...a, ...b]
  }
  return out
}

/** Interval/lap entries as stored in `rawJson.intervals` (times in s, indices into the stream). */
type Lap = { start_time?: number; end_time?: number; start_index?: number; end_index?: number }

/**
 * Laps of two appended parts on the combined axis: `second`'s laps move by `gapSec` (times) and
 * `firstSamples` (indices); `first`'s stay. Either list may be missing.
 */
export function appendLaps<T extends Lap>(
  first: T[] | null | undefined,
  second: T[] | null | undefined,
  gapSec: number,
  firstSamples: number
): T[] {
  const shift = (v: number | undefined, by: number) => (typeof v === 'number' ? v + by : v)
  return [
    ...(first ?? []),
    ...(second ?? []).map((l) => ({
      ...l,
      start_time: shift(l.start_time, gapSec),
      end_time: shift(l.end_time, gapSec),
      start_index: shift(l.start_index, firstSamples),
      end_index: shift(l.end_index, firstSamples)
    }))
  ]
}

/** True when `date` is midnight in UTC or in `timezone`, i.e. a workout logged by date only. */
export function isDateOnly(date: Date, timezone: string) {
  const clock = (timeZone: string) =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23'
    }).format(date)
  return clock('UTC') === '00:00:00' || clock(timezone) === '00:00:00'
}

export type WorkoutSummary = {
  date: Date
  durationSec: number
  elapsedTimeSec?: number | null
  distanceMeters?: number | null
  elevationGain?: number | null
  averageHr?: number | null
  maxHr?: number | null
  averageWatts?: number | null
  maxWatts?: number | null
  averageCadence?: number | null
  maxCadence?: number | null
  tss?: number | null
  kilojoules?: number | null
  calories?: number | null
  trimp?: number | null
  avgTemp?: number | null
  trainingLoad?: number | null
  hrLoad?: number | null
}

/**
 * Per-workout values that can't be combined from two parts' summaries (NP, IF, VI, EF, decoupling,
 * ...): cleared on append; `calculateWorkoutStress` and the next analysis rebuild what they can.
 */
export const NON_COMBINABLE_FIELDS = [
  'normalizedPower',
  'normalizedHr',
  'weightedAvgWatts',
  'intensity',
  'variabilityIndex',
  'efficiencyFactor',
  'powerHrRatio',
  'decoupling',
  'polarizationIndex',
  'lrBalance',
  'strainScore',
  'wBalDepletion',
  'workAboveFtp'
] as const

/**
 * Summary of two back-to-back sessions as one: starts at the earlier start, durations/distance/
 * load summed, averages weighted by duration, maxima = max. A field missing on one side keeps the
 * other's value (sums) or its weight only (averages). Average speed = distance / duration;
 * `NON_COMBINABLE_FIELDS` are set to null.
 */
export function combineSummaries(a: WorkoutSummary, b: WorkoutSummary) {
  const [first, second] = a.date <= b.date ? [a, b] : [b, a]
  const has = (v: number | null | undefined): v is number => v != null && Number.isFinite(v)
  const sum = (k: keyof WorkoutSummary) => {
    const vals = [a[k], b[k]].filter(has) as number[]
    return vals.length ? vals.reduce((x, y) => x + y, 0) : null
  }
  const max = (k: keyof WorkoutSummary) => {
    const vals = [a[k], b[k]].filter(has) as number[]
    return vals.length ? Math.max(...vals) : null
  }
  const weighted = (k: keyof WorkoutSummary) => {
    const parts = [a, b].filter((p) => has(p[k] as number) && p.durationSec > 0)
    const total = parts.reduce((s, p) => s + p.durationSec, 0)
    if (!total) return null
    return Math.round(parts.reduce((s, p) => s + (p[k] as number) * p.durationSec, 0) / total)
  }
  const gapSec = (second.date.getTime() - first.date.getTime()) / 1000
  const secondElapsed = second.elapsedTimeSec ?? second.durationSec
  const durationSec = a.durationSec + b.durationSec
  const distanceMeters = sum('distanceMeters')
  return {
    date: first.date,
    durationSec,
    elapsedTimeSec:
      a.elapsedTimeSec != null || b.elapsedTimeSec != null
        ? Math.round(gapSec + secondElapsed)
        : null,
    distanceMeters,
    averageSpeed: distanceMeters && durationSec > 0 ? distanceMeters / durationSec : null,
    elevationGain: sum('elevationGain'),
    averageHr: weighted('averageHr'),
    maxHr: max('maxHr'),
    averageWatts: weighted('averageWatts'),
    maxWatts: max('maxWatts'),
    averageCadence: weighted('averageCadence'),
    maxCadence: max('maxCadence'),
    tss: sum('tss'),
    kilojoules: sum('kilojoules'),
    calories: sum('calories'),
    trimp: sum('trimp'),
    trainingLoad: sum('trainingLoad'),
    hrLoad: sum('hrLoad'),
    avgTemp: weighted('avgTemp'),
    ...(Object.fromEntries(NON_COMBINABLE_FIELDS.map((k) => [k, null])) as Record<
      (typeof NON_COMBINABLE_FIELDS)[number],
      null
    >)
  }
}

/** Seconds from the earlier start to the later one, and whether the earlier one ends before it. */
export function backToBackGap(a: WorkoutSummary, b: WorkoutSummary) {
  const [first, second] = a.date <= b.date ? [a, b] : [b, a]
  const gapSec = (second.date.getTime() - first.date.getTime()) / 1000
  const firstLength = first.elapsedTimeSec ?? first.durationSec
  // ponytail: 60 s grace for watch clocks/auto-pause; tighten if real overlaps slip through.
  return { first, gapSec, overlaps: firstLength - 60 > gapSec }
}
