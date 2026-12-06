/**
 * Rowing units shared by app and server.
 * Split = time per 500 m. Power <-> split uses the Concept2 ergometer formula
 * (watts = 2.80 / pace^3, pace in s/m); on water it is only an erg-equivalent estimate.
 */

// Rowing, VirtualRowing, INDOOR_ROWING, erg... but not e.g. "Throwing".
const ROWING_TYPE = /^(indoor|virtual|onwater)?(rowing|row|sculling)$|^erg(ometer)?$/

export function isRowingWorkoutType(type: string | null | undefined): boolean {
  return ROWING_TYPE.test(
    String(type || '')
      .toLowerCase()
      .replace(/[^a-z]/g, '')
  )
}

/** Seconds per 500 m from speed (m/s). Null when stationary. */
export function speedToSplit(metersPerSecond: number | null | undefined): number | null {
  if (!metersPerSecond || !Number.isFinite(metersPerSecond) || metersPerSecond <= 0) return null
  return 500 / metersPerSecond
}

/** Average split for a piece: duration over distance. */
export function averageSplit(
  durationSec: number | null | undefined,
  distanceMeters: number | null | undefined
): number | null {
  if (!durationSec || !distanceMeters || distanceMeters <= 0) return null
  return (durationSec / distanceMeters) * 500
}

/** Concept2: watts = 2.80 / (split/500)^3 */
export function splitToWatts(splitSec: number | null | undefined): number | null {
  if (!splitSec || splitSec <= 0) return null
  return 2.8 / (splitSec / 500) ** 3
}

/** Concept2 inverse: split = 500 * (2.80 / watts)^(1/3) */
export function wattsToSplit(watts: number | null | undefined): number | null {
  if (!watts || watts <= 0) return null
  return 500 * Math.cbrt(2.8 / watts)
}

/** "1:45.3" (tenths, like a PM5). */
export function formatSplit(splitSec: number | null | undefined, withUnit = true): string {
  if (splitSec === null || splitSec === undefined || !Number.isFinite(splitSec) || splitSec <= 0) {
    return 'N/A'
  }
  const tenths = Math.round(splitSec * 10)
  const minutes = Math.floor(tenths / 600)
  const seconds = (tenths - minutes * 600) / 10
  const label = `${minutes}:${seconds.toFixed(1).padStart(4, '0')}`
  return withUnit ? `${label} /500m` : label
}

/**
 * Rowing training bands (Interactive 2000m Programme, Indoor Sports Services; as implemented in
 * github.com/guyru/calculators). Upper bound of each band: % of 2k average watts, and % of
 * heart-rate reserve (Karvonen: rest + pct × (max − rest)). Anything below UT2 is "Recovery".
 */
export const ROWING_BANDS = [
  { name: 'Recovery', power: 45, hrr: 65 },
  { name: 'UT2', power: 60, hrr: 70 },
  { name: 'UT1', power: 70, hrr: 80 },
  { name: 'AT', power: 80, hrr: 85 },
  { name: 'TR', power: 105, hrr: 95 },
  { name: 'AN', power: null, hrr: null } // open-ended top band
] as const

export interface RowingZone {
  name: string
  min: number
  max: number
}

/** Integer bands that tile [0, top] with no gaps: min = previous max + 1. */
function tile(uppers: number[], top: number): RowingZone[] {
  let min = 0
  return ROWING_BANDS.map((band, i) => {
    const max = Math.max(i < uppers.length ? uppers[i]! : top, min)
    const zone = { name: band.name, min, max }
    min = max + 1
    return zone
  })
}

export function isRowingSportProfile(types: string[] | null | undefined): boolean {
  return (types || []).some((t) => isRowingWorkoutType(t))
}

/** Power zones (W) from 2k average watts. */
export function rowingPowerZones(twoKWatts: number): RowingZone[] {
  const uppers = ROWING_BANDS.slice(0, -1).map((b) => Math.round((twoKWatts * b.power!) / 100))
  return tile(uppers, 2000)
}

/** HR zones (bpm) from max and resting HR via heart-rate reserve. */
export function rowingHrZones(maxHr: number, restingHr: number): RowingZone[] {
  const reserve = maxHr - restingHr
  const uppers = ROWING_BANDS.slice(0, -1).map((b) =>
    Math.round(restingHr + (reserve * b.hrr!) / 100)
  )
  return tile(uppers, maxHr)
}

/**
 * Standard rowing tests, stored as MetricHistory rows (type = ROWING_TEST_*).
 * Distance tests record time (s); timed tests record distance (m).
 */
export const ROWING_TESTS = [
  { type: 'ROWING_TEST_500M', label: '500m', kind: 'distance', meters: 500 },
  { type: 'ROWING_TEST_1K', label: '1k', kind: 'distance', meters: 1000 },
  { type: 'ROWING_TEST_2K', label: '2k', kind: 'distance', meters: 2000 },
  { type: 'ROWING_TEST_5K', label: '5k', kind: 'distance', meters: 5000 },
  { type: 'ROWING_TEST_6K', label: '6k', kind: 'distance', meters: 6000 },
  { type: 'ROWING_TEST_10K', label: '10k', kind: 'distance', meters: 10000 },
  { type: 'ROWING_TEST_30MIN', label: '30 min', kind: 'time', seconds: 1800 },
  { type: 'ROWING_TEST_60MIN', label: '60 min', kind: 'time', seconds: 3600 }
] as const

export type RowingTestType = (typeof ROWING_TESTS)[number]['type']

export function getRowingTest(type: string) {
  return ROWING_TESTS.find((t) => t.type === type)
}

/** Average split (s/500m) for a test result: value is seconds (distance tests) or metres (timed tests). */
export function rowingTestSplit(type: string, value: number): number | null {
  const test = getRowingTest(type)
  if (!test || !value) return null
  return test.kind === 'distance'
    ? averageSplit(value, test.meters)
    : averageSplit(test.seconds, value)
}

/** Parses "7:00.0", "1:05:30" or plain seconds. Null when unparseable. */
export function parseDuration(text: string): number | null {
  const parts = String(text).trim().split(':').map(Number)
  if (!parts.length || parts.some((p) => !Number.isFinite(p) || p < 0)) return null
  const sec = parts.reduce((acc, p) => acc * 60 + p, 0)
  return sec > 0 ? sec : null
}

const valid = (n: number | null | undefined): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n > 0

/** "1:45.0 /500m · 302 W" from watts; '—' when invalid. */
export function formatRowingPower(watts: number | null | undefined): string {
  if (!valid(watts)) return '—'
  return `${formatSplit(wattsToSplit(watts))} · ${Math.round(watts)} W`
}

/** Rowing power zone as split + watts; open-ended ends ("slower/faster than") instead of 0 W / 2000 W. */
export function rowingZoneLine(z: { name: string; min: number; max: number }): string {
  if (!(z.min > 0)) return `${z.name}: slower than ${formatRowingPower(z.max)}`
  if (z.max >= 2000) return `${z.name}: faster than ${formatRowingPower(z.min)}`
  return `${z.name}: ${formatRowingPower(z.min)} to ${formatRowingPower(z.max)}`
}

/**
 * Threshold watts for a rowing session: the rowing profile's FTP, else 80% of 2k average watts
 * (the top of the AT band, see ROWING_BANDS), else null so the caller uses the account FTP.
 */
export function rowingThresholdWatts(
  settings: { ftp?: number | null; zoneConfiguration?: any } | null | undefined
): number | null {
  if (settings?.ftp) return settings.ftp
  const twoKSec = Number(settings?.zoneConfiguration?.rowing2kSec)
  const twoKWatts = twoKSec > 0 ? splitToWatts(twoKSec / 4) : null
  return twoKWatts ? Math.round(twoKWatts * 0.8) : null
}

/** "1:45.0 /500m · 302 W" from a split (s/500m); '—' when invalid. */
export function formatRowingPace(splitSec: number | null | undefined): string {
  if (!valid(splitSec)) return '—'
  return `${formatSplit(splitSec)} · ${Math.round(splitToWatts(splitSec)!)} W`
}

/** "6:55.0" (m:ss.t), "1:05:30.0" from 1 h; '—' when invalid. */
export function formatDurationClock(sec: number | null | undefined): string {
  if (!valid(sec)) return '—'
  if (sec < 3600) return formatSplit(sec, false)
  const hours = Math.floor(sec / 3600)
  const rest = formatSplit(sec - hours * 3600, false)
  return `${hours}:${rest.padStart(7, '0')}`
}

export type RowingGoalKind =
  'time' | 'distance' | 'watts' | 'split' | 'meters_volume' | 'sessions' | 'spm'

export interface RowingGoalMetric {
  id: string
  label: string
  kind: RowingGoalKind
  lowerIsBetter: boolean
  testType?: RowingTestType
  period?: 'week' | 'month' | 'total'
}

/** Goal metrics. Test metrics use the test type as id and the same value units as MetricHistory. */
export const ROWING_GOAL_METRICS: readonly RowingGoalMetric[] = [
  ...ROWING_TESTS.map((t): RowingGoalMetric =>
    t.kind === 'distance'
      ? {
          id: t.type,
          label: `${t.label} time`,
          kind: 'time',
          lowerIsBetter: true,
          testType: t.type
        }
      : {
          id: t.type,
          label: `${t.label} distance`,
          kind: 'distance',
          lowerIsBetter: false,
          testType: t.type
        }
  ),
  { id: 'ROWING_2K_WATTS', label: '2k average watts', kind: 'watts', lowerIsBetter: false },
  {
    id: 'ROWING_METERS_WEEK',
    label: 'Metres per week',
    kind: 'meters_volume',
    lowerIsBetter: false,
    period: 'week'
  },
  {
    id: 'ROWING_METERS_MONTH',
    label: 'Metres per month',
    kind: 'meters_volume',
    lowerIsBetter: false,
    period: 'month'
  },
  {
    id: 'ROWING_METERS_TOTAL',
    label: 'Total metres',
    kind: 'meters_volume',
    lowerIsBetter: false,
    period: 'total'
  },
  {
    id: 'ROWING_SESSIONS_WEEK',
    label: 'Sessions per week',
    kind: 'sessions',
    lowerIsBetter: false,
    period: 'week'
  }
]

export function getRowingGoalMetric(id: string | null | undefined): RowingGoalMetric | undefined {
  return ROWING_GOAL_METRICS.find((m) => m.id === id)
}

const metres = (m: number) => `${Math.round(m).toLocaleString('en-US')} m`

/** Display a goal value, always with split and watts for intensity metrics. */
export function formatRowingGoalValue(metricId: string, value: number | null | undefined): string {
  const metric = getRowingGoalMetric(metricId)
  if (!metric) return String(value)
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const pace = () => {
    const split = metric.testType ? rowingTestSplit(metric.testType, value) : null
    return split ? ` (${formatRowingPace(split)})` : ''
  }
  switch (metric.kind) {
    case 'time':
      return `${formatDurationClock(value)}${pace()}`
    case 'distance':
      return `${metres(value)}${pace()}`
    case 'watts':
      return valid(value) ? `${Math.round(value)} W (${formatSplit(wattsToSplit(value))})` : '—'
    case 'split':
      return formatRowingPace(value)
    case 'meters_volume':
      return metres(value)
    case 'sessions':
      return `${Math.round(value)} ${Math.round(value) === 1 ? 'session' : 'sessions'}`
    case 'spm':
      return `${Math.round(value)} spm`
  }
}

/** Percent (0–100) from start toward target; null without start/current/target or when start = target. */
export function rowingGoalProgress(
  metricId: string,
  start: number | null | undefined,
  current: number | null | undefined,
  target: number | null | undefined
): number | null {
  const metric = getRowingGoalMetric(metricId)
  const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)
  if (!ok(current) || !ok(target)) return null
  const clamp = (pct: number) => Math.min(100, Math.max(0, pct))
  // Volume goals: current resets each period (or counts since creation for 'total'), so start is meaningless.
  if (metric?.period) return target > 0 ? clamp((current / target) * 100) : 100
  if (!ok(start)) return null
  const lower = metric?.lowerIsBetter ?? false
  if (lower ? current <= target : current >= target) return 100
  // Start already past the target (e.g. all-time best beats it): nothing to interpolate, not met yet.
  if (lower ? start <= target : start >= target) return 0
  return clamp(((current - start) / (target - start)) * 100)
}

/** Parse user input: "6:55.0" for time/split metrics, plain numbers otherwise. */
export function parseRowingGoalInput(metricId: string, text: string): number | null {
  const metric = getRowingGoalMetric(metricId)
  if (metric && (metric.kind === 'time' || metric.kind === 'split')) return parseDuration(text)
  const n = Number(String(text).replace(/[\s,]/g, '').replace(/m$/i, ''))
  return Number.isFinite(n) && n > 0 ? n : null
}

/** Distance (m) of ROW_* distance personal bests (value = seconds). */
export const ROWING_PB_DISTANCES: Record<string, number> = {
  ROW_500M: 500,
  ROW_1K: 1000,
  ROW_2K: 2000,
  ROW_5K: 5000,
  ROW_6K: 6000,
  ROW_10K: 10000
}
const ROWING_PB_MINUTES: Record<string, number> = { ROW_30MIN: 30, ROW_60MIN: 60 }

/**
 * Rowing personal-best detail: split /500m + watts from a time (distance PB) or distance (timed PB);
 * split only for watts PBs (unit 'W'). Null when the type is unknown or the value invalid.
 */
export function formatRowingPbDetail(type: string, value: number, unit: string): string | null {
  if (unit === 'W') return formatSplit(wattsToSplit(value))
  const split =
    type in ROWING_PB_DISTANCES
      ? averageSplit(value, ROWING_PB_DISTANCES[type])
      : type in ROWING_PB_MINUTES
        ? averageSplit(ROWING_PB_MINUTES[type]! * 60, value)
        : null
  if (!split) return null
  return `${formatSplit(split)} · ${Math.round(splitToWatts(split)!)} W`
}

/** Rowing event subtypes shared by the event form and the goal wizard; `value` is what gets stored. */
export const ROWING_EVENT_TYPES: readonly { label: string; value: string }[] = [
  { label: 'Head Race', value: 'Head Race' },
  { label: 'Regatta (2000m)', value: 'Regatta' },
  { label: 'Sprint (500m/1000m)', value: 'Sprint' },
  { label: 'Indoor Rowing Championship (2000m erg)', value: 'Indoor Rowing Championship' },
  { label: 'Concept2 Online Challenge', value: 'Concept2 Online Challenge' },
  { label: 'Erg Marathon (42,195 m)', value: 'Erg Marathon' },
  { label: 'Coastal/Beach Sprint', value: 'Coastal/Beach Sprint' }
]
