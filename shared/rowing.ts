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
