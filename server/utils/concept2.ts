import { averageSplit, splitToWatts, wattsToSplit } from '../../shared/rowing'

/**
 * Concept2 Logbook API (https://log.concept2.com/developers/documentation).
 * Auth: the user's personal long-lived token (Logbook → Edit Profile → Applications),
 * sent as a Bearer token. Single-user, pull-only.
 * ponytail: personal token only; register an OAuth client (authorize + rotating refresh
 * tokens, 7-day access tokens) if other users ever need to connect.
 */
const BASE_URL = 'https://log.concept2.com'
const HEADERS = { Accept: 'application/vnd.c2logbook.v1+json' }

/** Logbook types we import, with the workout type each becomes. */
export const CONCEPT2_TYPES: Record<string, string> = {
  rower: 'Rowing',
  water: 'Rowing',
  skierg: 'NordicSki',
  bike: 'Ride'
}

export class Concept2ApiError extends Error {
  constructor(
    public statusCode: number,
    message: string
  ) {
    super(message)
    this.name = 'Concept2ApiError'
  }
}

async function concept2Fetch(token: string, path: string): Promise<Response> {
  const res = await fetch(`${BASE_URL}${path}`, {
    headers: { ...HEADERS, Authorization: `Bearer ${token}` }
  })
  if (!res.ok) {
    throw new Concept2ApiError(res.status, `Concept2 ${path} failed: ${res.status}`)
  }
  return res
}

export async function fetchConcept2User(token: string) {
  const res = await concept2Fetch(token, '/api/users/me')
  return ((await res.json()) as any).data as { id: number; username: string }
}

/** All results of one Logbook type on or after `from` (YYYY-MM-DD). */
export async function fetchConcept2Results(token: string, type: string, from: string) {
  const results: any[] = []
  for (let page = 1; ; page++) {
    const res = await concept2Fetch(
      token,
      `/api/users/me/results?type=${type}&from=${from}&number=250&page=${page}`
    )
    const body = (await res.json()) as any
    results.push(...(body.data || []))
    const pages = body.meta?.pagination?.total_pages ?? 1
    if (page >= pages) return results
  }
}

/** FIT export of a result (per-stroke records when the result has stroke data). */
export async function fetchConcept2FitFile(token: string, resultId: number | string) {
  const res = await concept2Fetch(token, `/api/users/me/results/${resultId}/export/fit`)
  return Buffer.from(await res.arrayBuffer())
}

/** Logbook dates are "YYYY-MM-DD HH:MM:SS"; date_utc is UTC, date is the monitor's local time. */
function parseConcept2Date(result: any): Date {
  const raw = result.date_utc || result.date
  return new Date(`${String(raw).replace(' ', 'T')}Z`)
}

/** One lap before it is placed on the time axis. */
export interface LapPiece {
  label: string
  duration: number
  distance?: number
  watts?: number | null
  heartRate?: number | null
  maxHeartRate?: number | null
  strokeRate?: number | null
  rest?: boolean
}

/**
 * Laps in the Intervals.icu `icu_intervals` shape that the intervals endpoint/list and the
 * analysis read from `rawJson.intervals`. Pieces are laid end to end from t = 0 (seconds).
 */
export function buildLaps(pieces: LapPiece[]): any[] {
  let t = 0
  return pieces.map((p) => {
    const base = { label: p.label, start_time: t, end_time: t + p.duration, duration: p.duration }
    t += p.duration
    if (p.rest) return { type: 'RECOVERY', ...base, distance: p.distance || 0 }
    return {
      type: 'WORK',
      ...base,
      distance: p.distance,
      average_watts: p.watts ? Math.round(p.watts) : undefined,
      average_heartrate: p.heartRate || undefined,
      max_heartrate: p.maxHeartRate || undefined,
      average_cadence: p.strokeRate || undefined,
      average_speed: p.distance && p.duration ? p.distance / p.duration : undefined
    }
  })
}

/**
 * Logbook intervals/splits as provider laps (see `buildLaps`). Intervals get a RECOVERY lap
 * for their rest; times are seconds from the start, matching the FIT stream's elapsed-time axis.
 */
export function concept2Intervals(result: any): any[] {
  const intervals = result.workout?.intervals
  const source: any[] = intervals || result.workout?.splits || []
  const hasErgPace = result.type === 'rower' || result.type === 'skierg'
  const pieces: LapPiece[] = []
  source.forEach((piece, index) => {
    const duration = (piece.time || 0) / 10
    pieces.push({
      label: `${intervals ? 'Interval' : 'Split'} ${index + 1}`,
      duration,
      distance: piece.distance,
      watts: hasErgPace ? splitToWatts(averageSplit(duration, piece.distance)) : null,
      heartRate: piece.heart_rate?.average,
      maxHeartRate: piece.heart_rate?.max,
      strokeRate: piece.stroke_rate
    })
    const rest = (piece.rest_time || 0) / 10
    // The last interval's rest is after the stroke data ends, so it's left out.
    if (intervals && rest > 0 && index < source.length - 1) {
      pieces.push({
        label: `Rest ${index + 1}`,
        duration: rest,
        distance: piece.rest_distance || 0,
        rest: true
      })
    }
  })
  return buildLaps(pieces)
}

/** A split row read off a PM5/Logbook screen (the chat tools' `splits` parameter). */
export interface ManualSplit {
  time_sec?: number
  distance_m?: number
  split_sec_per_500m?: number
  watts?: number
  stroke_rate_spm?: number
  heart_rate?: number
  is_rest?: boolean
}

/**
 * Manual split rows → laps. Missing time/distance/split/watts are derived from each other
 * with the Concept2 pace formula when `ergPace` (rowing); rows with no duration are dropped.
 */
export function manualSplitLaps(splits: ManualSplit[], ergPace: boolean): any[] {
  let work = 0
  let rest = 0
  const pieces: LapPiece[] = []
  for (const s of splits) {
    let split = s.split_sec_per_500m || (ergPace ? wattsToSplit(s.watts) : null)
    const duration = s.time_sec || (split && s.distance_m ? (split * s.distance_m) / 500 : 0)
    if (!(duration > 0)) continue
    const distance =
      s.distance_m || (split ? Math.round(((duration * 500) / split) * 10) / 10 : undefined)
    split ||= averageSplit(duration, distance)
    if (s.is_rest) {
      pieces.push({ label: `Rest ${++rest}`, duration, distance, rest: true })
      continue
    }
    pieces.push({
      label: `Split ${++work}`,
      duration,
      distance,
      watts: s.watts || (ergPace ? splitToWatts(split) : null),
      heartRate: s.heart_rate,
      strokeRate: s.stroke_rate_spm
    })
  }
  return buildLaps(pieces)
}

const TYPE_PREFIX: Record<string, string> = {
  skierg: 'SkiErg ',
  bike: 'BikeErg ',
  water: 'On-water '
}

/** "20:00", "1:00:00" (whole seconds). */
function formatClock(totalSec: number): string {
  const sec = Math.round(totalSec)
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const ss = String(sec % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

/** An interval's target as the PM5 names it: time, distance or calories. */
function intervalTarget(interval: any): string {
  if (interval.type === 'time') return formatClock(interval.time / 10)
  if (interval.type === 'calorie') return `${interval.calories_total}cal`
  return `${interval.distance}m`
}

/**
 * Session name in Logbook/PM5 style: "3x20:00/2:00r", "8x500m/1:00r", variable intervals as
 * "1000m/2:00r + 500m/1:00r + 250m", otherwise the piece ("2000m", "30:00", "300cal").
 */
export function concept2Title(result: any): string {
  const prefix = TYPE_PREFIX[result.type] || ''
  const intervals: any[] = result.workout?.intervals || []
  if (intervals.length > 0) {
    // The last rest is after the session ends, so it doesn't count.
    const parts = intervals.map((interval, index) => {
      const rest = index < intervals.length - 1 ? (interval.rest_time || 0) / 10 : 0
      return { target: intervalTarget(interval), rest: rest ? `/${formatClock(rest)}r` : '' }
    })
    const first = parts[0]!
    const sameRest = parts.slice(0, -1).every((p) => p.rest === first.rest)
    if (parts.every((p) => p.target === first.target) && sameRest) {
      return `${prefix}${parts.length}x${first.target}${first.rest}`
    }
    return prefix + parts.map((p) => p.target + p.rest).join(' + ')
  }
  if (result.workout_type === 'FixedTimeSplits') return prefix + formatClock(result.time / 10)
  if (result.workout_type === 'FixedCalorie') return `${prefix}${result.calories_total}cal`
  return `${prefix}${result.distance}m`
}

/** Workout fields from a Logbook result's summary (used when there's no FIT/stroke data). */
export function concept2ResultToWorkout(result: any, userId: string) {
  const durationSec = Math.round((result.time || 0) / 10)
  const distanceMeters = result.distance || null
  // Erg pace → watts only for rower/SkiErg (BikeErg pace is per 1000 m, water has no monitor).
  const ergWatts =
    result.type === 'rower' || result.type === 'skierg'
      ? splitToWatts(averageSplit(durationSec, distanceMeters))
      : null

  return {
    userId,
    source: 'concept2',
    externalId: String(result.id),
    date: parseConcept2Date(result),
    title: concept2Title(result),
    description: result.comments || null,
    type: CONCEPT2_TYPES[result.type] || 'Workout',
    durationSec,
    distanceMeters,
    calories: result.calories_total || null,
    averageWatts: ergWatts ? Math.round(ergWatts) : null,
    averageHr: result.heart_rate?.average || null,
    maxHr: result.heart_rate?.max || null,
    averageCadence: result.stroke_rate || null,
    averageSpeed: distanceMeters && durationSec ? distanceMeters / durationSec : null,
    rawJson: { concept2: result, intervals: concept2Intervals(result) }
  }
}
