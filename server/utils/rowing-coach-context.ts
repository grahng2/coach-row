import {
  ROWING_BANDS,
  averageSplit,
  formatSplit,
  isRowingWorkoutType,
  splitToWatts
} from '../../shared/rowing'

/**
 * Rowing-specific context for AI prompts. Numbers are computed here so the model
 * never does split/watts arithmetic itself.
 */

export type RowingEnvironment = 'erg' | 'water' | 'unknown'

/** Erg when the type says indoor/virtual/erg or the device flagged an indoor trainer. */
export function rowingEnvironment(
  workoutType: string | null | undefined,
  trainer?: boolean | null
): RowingEnvironment {
  const t = String(workoutType || '').toLowerCase()
  if (/indoor|virtual|erg/.test(t) || trainer === true) return 'erg'
  if (trainer === false) return 'water'
  return 'unknown'
}

/** Paul's Law: split slows ~5 s/500m for each doubling of distance. */
export function predictSplitFrom2k(twoKSplitSec: number, distanceM: number): number {
  return twoKSplitSec + 5 * Math.log2(distanceM / 2000)
}

/** Band name for a power, from upper bounds as % of 2k watts. */
export function rowingBandForPower(watts: number, twoKWatts: number): string {
  const pct = (watts / twoKWatts) * 100
  return ROWING_BANDS.find((b) => b.power === null || pct <= b.power)!.name
}

/**
 * Typical stroke-rate ranges per band. Conventional rowing guidance (e.g. British Rowing
 * club practice), not hard limits; on-water crews often rate a little higher.
 */
const TYPICAL_RATES = 'UT2 18–20 spm, UT1 20–24, AT 24–28, TR 28–34, AN 34+'

export const ROWING_COACH_GUIDANCE = `This is a rowing session. Analyse it as an experienced rowing coach.
- Primary metric: split per 500 m (lower is faster). Talk in splits (e.g. 1:52.0 /500m) rather than km/h or min/km.
- Cadence is STROKE RATE in strokes per minute (spm), not steps or rpm. Judge intensity together with rate: low-rate, high-power work is a sign of good application; rate drifting up with no split gain suggests rushing the slide.
- Typical rate caps by band: ${TYPICAL_RATES}. Call out rate creep above the band's cap in steady-state work.
- Training bands are UT2 / UT1 / AT / TR / AN (based on % of 2k power and heart-rate reserve). Most volume should be UT2; criticise "grey zone" UT1/AT drift during sessions meant to be UT2.
- Benchmarks: the 2k test is the reference effort. Relate sessions to the athlete's 2k split when given (Rowing Metrics section below); 6k pace is roughly 2k split + 8 s (Paul's Law).
- Erg vs water: erg split and watts are exact and comparable between sessions. On water, split depends on boat class, crew, wind, stream and GPS noise, so compare on-water splits only loosely and lean on stroke rate, heart rate and feel; never compare an on-water split directly with an erg split.
- Distance per stroke (metres travelled per stroke) is an efficiency signal: at the same rate, more distance per stroke means better connection and power application.`

export interface RowingMetricsInput {
  workoutType: string | null | undefined
  durationSec?: number | null
  distanceM?: number | null
  avgWatts?: number | null
  avgStrokeRate?: number | null
  trainer?: boolean | null
  /** Athlete's 2k test time in seconds (SportSettings.zoneConfiguration.rowing2kSec). */
  twoKSec?: number | null
}

/** "## Rowing Metrics" prompt section, or '' for non-rowing workouts. */
export function buildRowingMetricsSection(input: RowingMetricsInput): string {
  if (!isRowingWorkoutType(input.workoutType)) return ''

  const env = rowingEnvironment(input.workoutType, input.trainer)
  const lines: string[] = [
    `- Environment: ${env === 'erg' ? 'Indoor erg (split/watts exact)' : env === 'water' ? 'On water (split affected by boat, crew, wind, stream)' : 'Unknown (treat splits cautiously)'}`
  ]

  const split = averageSplit(input.durationSec, input.distanceM)
  if (split) lines.push(`- Average Split: ${formatSplit(split)}`)

  const rate = input.avgStrokeRate && input.avgStrokeRate > 0 ? input.avgStrokeRate : null
  if (rate) lines.push(`- Average Stroke Rate: ${Math.round(rate)} spm`)

  if (rate && input.durationSec && input.distanceM) {
    const strokes = (input.durationSec / 60) * rate
    lines.push(`- Distance per Stroke: ${(input.distanceM / strokes).toFixed(1)} m`)
  }

  // Erg: watts from the device, else from split. On water, split-derived watts are only an erg-equivalent guess.
  const watts = input.avgWatts || (env === 'erg' && split ? splitToWatts(split) : null)
  if (watts) lines.push(`- Average Power: ${Math.round(watts)} W`)

  if (input.twoKSec && input.twoKSec > 0) {
    const twoKSplit = input.twoKSec / 4
    const twoKWatts = splitToWatts(twoKSplit)!
    lines.push(
      `- Athlete 2k Test: ${formatSplit(input.twoKSec, false)} (${formatSplit(twoKSplit)}, ${Math.round(twoKWatts)} W)`,
      `- Predicted 6k Split (Paul's Law): ${formatSplit(predictSplitFrom2k(twoKSplit, 6000))}`
    )
    if (watts && env !== 'water') {
      const pct = Math.round((watts / twoKWatts) * 100)
      lines.push(
        `- Session Power vs 2k: ${pct}% of 2k watts → ${rowingBandForPower(watts, twoKWatts)} band (whole-session average incl. warmup/rest)`
      )
    }
    if (split && input.distanceM && input.distanceM >= 1000) {
      const expected = predictSplitFrom2k(twoKSplit, input.distanceM)
      lines.push(
        `- Split vs Paul's-Law prediction for ${Math.round(input.distanceM)} m: ${formatSplit(split, false)} vs ${formatSplit(expected, false)} (${split - expected >= 0 ? '+' : ''}${(split - expected).toFixed(1)} s)`
      )
    }
  } else {
    lines.push('- Athlete 2k Test: not set (relative-to-2k analysis unavailable)')
  }

  return `\n## Rowing Metrics\n${lines.join('\n')}\n`
}
