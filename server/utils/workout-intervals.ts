import { mapSyncedIntervals } from './workout-laps'
import {
  buildDetectedIntervalCandidate,
  getActualIntervalsSourceForAnalysis
} from './workout-analysis-facts'

/**
 * Interval selection shared by `GET /api/workouts/:id/intervals` and the chat's
 * `get_workout_intervals`: provider laps vs detected intervals (arbitrated), enriched with
 * stream averages. `workout` must have streams attached (`attachStreamToWorkout`) and its
 * `plannedWorkout` included. Returns null when there is no time stream.
 */
export function resolveWorkoutIntervals(
  workout: any,
  sportSettings: any,
  user: { ftp?: number | null; lthr?: number | null; maxHr?: number | null }
) {
  const streams = workout.streams
  if (!streams) return null

  // Parse streams safely
  const getStreamData = (stream: any): number[] | null => {
    if (!stream) return null
    if (Array.isArray(stream)) return stream
    if (stream.data && Array.isArray(stream.data)) return stream.data
    return null
  }

  const time = getStreamData(streams.time)

  if (!time || time.length === 0) return null

  const wattsStream = getStreamData(streams.watts)
  const hrStream = getStreamData(streams.heartrate)
  const cadenceStream = getStreamData(streams.cadence)
  const velocityStream = getStreamData(streams.velocity)

  const hasWatts = !!(wattsStream && wattsStream.length > 0)
  const hasHr = !!(hrStream && hrStream.length > 0)
  const hasCadence = !!(cadenceStream && cadenceStream.length > 0)

  const calculationFtp = workout.ftp || sportSettings?.ftp || user?.ftp || 250
  // Threshold pace is stored in m/s (same convention as calculatePaceZones), so it can be
  // handed to the detection engine directly as the pace work/recovery reference.
  const calculationThresholdPace = Number(sportSettings?.thresholdPace || 0) || undefined
  // Source the HR references from the athlete's PROFILE (the `sportSettings` loaded above,
  // then the user record). Using this workout's own max HR would make the bar
  // self-referential and drift session to session, so it is only reached as an explicit last
  // resort inside `resolveHrWorkThreshold` when the profile carries neither LTHR nor max HR.
  const hrRefs = {
    lthr: sportSettings?.lthr ?? user.lthr,
    maxHr: sportSettings?.maxHr ?? user.maxHr
  }

  /**
   * The athlete's real reference values, in the shape the analysis/facts layer expects.
   *
   * These are deliberately the SAME numbers this endpoint hands to its own detection run
   * below, so when the facts layer re-derives its candidates to arbitrate between them it
   * scores the same two segmentations the chart is choosing from. Passing zeroed
   * placeholders here would make the arbitration score blind — that exact bug was CW-384.
   */
  const analysisRefs = {
    ftp: Number(calculationFtp || 0),
    lthr: Number(hrRefs.lthr || 0),
    maxHr: Number(hrRefs.maxHr || 0),
    thresholdPace: Number(calculationThresholdPace || 0),
    hrZones: sportSettings?.hrZones || [],
    powerZones: sportSettings?.powerZones || [],
    paceZones: sportSettings?.paceZones || []
  }

  // 1. INTERVAL DETECTION LOGIC

  // A. Intervals from Sync (Intervals.icu / Strava)
  const raw = workout.rawJson as any
  const icuIntervalsRaw = raw?.icu_intervals || raw?.intervals

  const syncedIntervals = mapSyncedIntervals(icuIntervalsRaw, time)

  // Audit-only since CW-434: the detection run gets its planned steps from the shared
  // builder (which flattens them through `toDetectionPlannedSteps`), so this raw list is
  // used purely to report whether a plan was available to arbitrate against.
  const plannedSteps = (workout.plannedWorkout?.structuredWorkout as any)?.steps || []

  // B. Intervals from our engine
  //
  // Built by the shared builder in the facts layer, NOT rebuilt here (CW-434). This
  // endpoint used to have its own copy of the metric-priority rule, and it disagreed
  // with the facts layer's on three points — watts before pace regardless of sport, a
  // raw `type === 'Run' || 'Swim'` string match instead of `getWorkoutFamily`, and no
  // `stream.length === time.length` check. The arbitration below is computed in the
  // facts layer, so it scored ITS candidate while the chart rendered this one: for a
  // power-metered run the verdict described a pace-detected segmentation the athlete
  // never saw. One builder, one candidate, one verdict.
  //
  // `buildDetectedIntervalCandidate` returns engine-shaped `Interval`s, so the
  // `start_index`/`end_index` that enrichment and charting need are already here and
  // nothing is converted between shapes.
  const detectionCandidate = buildDetectedIntervalCandidate(
    workout,
    workout.plannedWorkout,
    analysisRefs
  )
  const detectedEngineIntervals: any[] = detectionCandidate.intervals
  // The metric the shared builder actually segmented on, not a guess re-derived here.
  const autoDetectionMetric = detectionCandidate.metric ?? ''

  // C. Selection Logic
  //
  // Provider laps used to win unconditionally here, while the analysis side arbitrates
  // between the same two candidates (`chooseActualIntervalsSource`) and can pick either.
  // The chart and every AI claim could therefore describe the same session with different
  // reps. The chart now follows the arbitration too (CW-430).
  //
  // The facts layer works in `ActualInterval` shape, which carries no stream indices, so we
  // ask it ONLY which source won and then select between the `Interval`-shaped objects this
  // endpoint has already built. Nothing is converted between the two shapes.
  //
  // Nothing is persisted: the verdict is recomputed on every request, so a chart picks up
  // detection and threshold fixes as soon as they ship (accepted tradeoff: the segmentation
  // of a historical workout can change between two views of it).
  //
  // `arbitratedSource` stays `null` when there is nothing to arbitrate (one side has no
  // candidates at all); the fallback below is then the endpoint's long-standing behaviour.
  let arbitratedSource: 'raw' | 'detected' | 'none' | null = null
  if (syncedIntervals.length > 0 && detectedEngineIntervals.length > 0) {
    arbitratedSource = getActualIntervalsSourceForAnalysis(
      workout,
      workout.plannedWorkout,
      analysisRefs
    )
  }

  // With no linked plan there is nothing to score the two candidates against, and
  // `getActualIntervalsSourceForAnalysis` returns `'raw'` — provider laps win, which is the
  // same answer this endpoint gave before CW-430 and a defensible default: without a plan we
  // have no evidence the engine's segmentation describes the session any better. `'none'`
  // (the facts layer found neither candidate, e.g. streams it cannot read) also falls back to
  // provider laps rather than rendering an empty chart.
  const useDetectedIntervals =
    arbitratedSource === null ? syncedIntervals.length === 0 : arbitratedSource === 'detected'

  const finalIntervals: typeof syncedIntervals = useDetectedIntervals
    ? detectedEngineIntervals
    : syncedIntervals
  // Keep the reported metric meaningful for existing consumers: the provider name when its
  // laps won, the detection metric when our engine did.
  const detectionMetric: string = useDetectedIntervals ? autoDetectionMetric : 'intervals.icu'

  // 4. ENRICHMENT
  const enrich = (intervals: any[]) => {
    return intervals.map((interval) => {
      const startIdx = interval.start_index
      const endIdx = interval.end_index
      const stats: any = { ...interval }

      if (hasWatts && !stats.avg_power) {
        const vals = wattsStream!.slice(startIdx, endIdx + 1)
        stats.avg_power = vals.reduce((a, b) => a + b, 0) / vals.length
        stats.max_power = Math.max(...vals)
      }
      if (hasHr && !stats.avg_heartrate) {
        // 0 = no reading (e.g. gaps in HR merged from another device), not a real heart rate.
        const vals = hrStream!.slice(startIdx, endIdx + 1).filter((v) => v > 0)
        if (vals.length) {
          stats.avg_heartrate = vals.reduce((a, b) => a + b, 0) / vals.length
          stats.max_heartrate ??= Math.max(...vals)
        }
      }
      if (velocityStream && !stats.avg_pace) {
        const vals = velocityStream!.slice(startIdx, endIdx + 1)
        stats.avg_pace = vals.reduce((a, b) => a + b, 0) / vals.length
      }
      if (hasCadence && !stats.avg_cadence) {
        const vals = cadenceStream!.slice(startIdx, endIdx + 1)
        stats.avg_cadence = vals.reduce((a, b) => a + b, 0) / vals.length
      }
      return stats
    })
  }

  const enrichedIntervals = enrich(finalIntervals)

  return {
    time,
    wattsStream,
    hrStream,
    cadenceStream,
    velocityStream,
    hasWatts,
    hasHr,
    hasCadence,
    calculationFtp,
    calculationThresholdPace,
    syncedIntervals,
    plannedSteps,
    detectedEngineIntervals,
    autoDetectionMetric,
    arbitratedSource,
    useDetectedIntervals,
    finalIntervals,
    detectionMetric,
    enrich,
    enrichedIntervals
  }
}
