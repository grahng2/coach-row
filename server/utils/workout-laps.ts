import { resolveProviderIntervalTypes } from './interval-detection'

/** Provider laps (`rawJson.icu_intervals`/`rawJson.intervals`) in this endpoint's interval shape. */
export function mapSyncedIntervals(intervals: any[], time: number[]) {
  if (!intervals || !Array.isArray(intervals)) return []
  // Providers (Intervals.icu especially) label almost every lap WORK, so the
  // recovery jogs of an interval session would otherwise render as reps.
  const resolvedTypes = resolveProviderIntervalTypes(
    intervals.map((i: any) => ({
      type: i.type,
      intensity: Number(i.intensity),
      avgPower: Number(i.average_watts),
      avgSpeed: Number(i.average_speed)
    }))
  )
  // Laps that carry only times (Concept2) get stream indices from the time axis.
  const indexAt = (t: number) => {
    const idx = time.findIndex((v: number) => v >= t)
    return idx === -1 ? time.length - 1 : idx
  }
  return intervals.map((i: any, index: number) => ({
    start_index: i.start_index ?? indexAt(i.start_time),
    end_index: i.end_index ?? Math.max(indexAt(i.start_time), indexAt(i.end_time) - 1),
    start_time: i.start_time,
    end_time: i.end_time,
    duration: i.duration || i.end_time - i.start_time,
    type: resolvedTypes[index] ?? i.type,
    avg_power: i.average_watts,
    max_power: i.max_watts,
    avg_heartrate: i.average_heartrate,
    max_heartrate: i.max_heartrate,
    avg_pace: i.average_speed,
    avg_cadence: i.average_cadence,
    distance: i.distance,
    label: i.label
  }))
}

/** Response for workouts without streams (e.g. logged manually from a PM5 photo) that still have stored laps; null otherwise. */
export function storedLapsOnlyResponse(rawJson: unknown) {
  const storedLaps = (rawJson as any)?.icu_intervals || (rawJson as any)?.intervals
  if (!Array.isArray(storedLaps) || storedLaps.length === 0) return null
  return {
    hasData: true,
    message: 'Intervals from stored laps (no stream data)',
    detectionMetric: 'laps',
    intervals: mapSyncedIntervals(storedLaps, []),
    peaks: { power: [], heartrate: [], pace: [] },
    recovery: null
  }
}
