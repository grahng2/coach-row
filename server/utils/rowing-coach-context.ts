import {
  ROWING_BAND_RATES,
  averageSplit,
  formatRowingZoneLines,
  formatSplit,
  getRowingTest,
  isRowingWorkoutType,
  isRowingZoneSet,
  resolveRowingZones,
  rowingPowerZones,
  rowingTestSplit,
  splitToWatts,
  wattsToSplit
} from '../../shared/rowing'
import { thresholdLines, type StoredRowingThresholdConfig } from '../../shared/rowing-thresholds'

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

/** Band name for a power, from the rowing power zones of the 2k. */
export function rowingBandForPower(watts: number, twoKWatts: number): string {
  const w = Math.round(watts)
  const zones = rowingPowerZones(twoKWatts)
  return (zones.find((z) => w <= z.max) ?? zones[zones.length - 1]!).name
}

/** "UT2 18–20 spm, UT1 20–22, AT 22–24, TR 24–28, AN 30+" */
const TYPICAL_RATES = ['UT2', 'UT1', 'AT', 'TR', 'AN']
  .map((b, i) => `${b} ${i ? ROWING_BAND_RATES[b]!.replace(' spm', '') : ROWING_BAND_RATES[b]}`)
  .join(', ')

export const ROWING_COACH_GUIDANCE = `This is a rowing session. Analyse it as an experienced rowing coach.
- Primary metric: split per 500 m (lower is faster). Talk in splits (e.g. 1:52.0 /500m) rather than km/h or min/km.
- Cadence is STROKE RATE in strokes per minute (spm), not steps or rpm. Judge intensity together with rate: low-rate, high-power work is a sign of good application; rate drifting up with no split gain suggests rushing the slide.
- Typical rate caps by band: ${TYPICAL_RATES}. Call out rate creep above the band's cap in steady-state work.
- Training bands are UT2 / UT1 / AT / TR / AN (split offsets from the 2k split and % of max HR). Most volume should be UT2; criticise "grey zone" UT1/AT drift during sessions meant to be UT2.
- Benchmarks: the 2k test is the reference effort. Relate sessions to the athlete's 2k split when given (Rowing Metrics section below); 6k pace is roughly 2k split + 8 s (Paul's Law).
- Erg vs water: erg split and watts are exact and comparable between sessions. On water, split depends on boat class, crew, wind, stream and GPS noise, so compare on-water splits only loosely and lean on stroke rate, heart rate and feel; never compare an on-water split directly with an erg split.
- Distance per stroke (metres travelled per stroke) is an efficiency signal: at the same rate, more distance per stroke means better connection and power application.
- The terms above (bands, grey zone, Paul's Law, rushing the slide, distance per stroke) are for your reasoning. When talking to the athlete, use plain words (e.g. "easy UT2 pace", "hard AT effort", "predicted 6k pace", "coming forward too fast") and always give intensity as split /500m.`

export const ROWING_THRESHOLD_GUIDANCE = `ROWING THRESHOLDS (LT1/LT2):
- LT1 = aerobic threshold (~2 mmol lactate), the top of UT2. LT2 = anaerobic threshold / MLSS (~4 mmol), the top of UT1.
- Three-zone model: zone 1 below LT1 (Recovery + UT2), zone 2 between LT1 and LT2 (UT1), zone 3 above LT2 (AT + TR + AN).
- Most rowing volume (~80–90% of time) belongs below LT1; keep zone 2 limited and zone 3 deliberate.
- Prescribe every intensity as split /500m + watts + stroke rate (spm) + HR.
- HR lags 60–90 s behind effort in intervals: judge short intervals by split/watts, not HR.
- Report the thresholds' confidence honestly. When they are stale or low-confidence, say so and suggest a 2k or 30-min test.`

type RowingZoneSettings =
  | {
      powerZones?: unknown
      hrZones?: unknown
      zoneConfiguration?: unknown
      maxHr?: number | null
    }
  | null
  | undefined

/**
 * Zone lines for AI prompts. With adaptive thresholds stored (zoneConfiguration.rowingThresholds.current):
 * LT1/LT2 lines in the athlete's model, plus the six bands under "Detailed rowing bands:" for the
 * three-zone model (plans still use UT2/UT1/AT words). Without: the saved/derived six bands, as before.
 */
export function rowingZoneContextLines(settings: RowingZoneSettings): string[] {
  const config = (settings?.zoneConfiguration as any) ?? {}
  const zones = resolveRowingZones({
    powerZones: settings?.powerZones,
    hrZones: settings?.hrZones,
    twoKSec: config.rowing2kSec,
    maxHr: settings?.maxHr
  })
  const bandLines =
    zones.powerZones || zones.hrZones ? formatRowingZoneLines(zones.powerZones, zones.hrZones) : []
  const th = config.rowingThresholds as StoredRowingThresholdConfig | undefined
  if (!th?.current) return bandLines
  const model = th.model === 'three' ? 'three' : 'six'
  const lines = thresholdLines(th.current, model)
  return model === 'three' && bandLines.length
    ? [...lines, 'Detailed rowing bands:', ...bandLines]
    : lines
}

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

export interface RowingContextInput {
  twoKSec?: number | null
  /** Stored zones (SportSettings.powerZones/hrZones); used only when they are rowing bands, else power from the 2k / HR from maxHr. */
  powerZones?: unknown
  hrZones?: unknown
  maxHr?: number | null
  /** SportSettings.zoneConfiguration of the rowing profile (adaptive LT1/LT2 thresholds). */
  zoneConfiguration?: unknown
  tests: { type: string; value: number; date: Date | string; notes?: string | null }[]
}

/**
 * "### Rowing" block for the athlete context: the 2k reference and the latest result per
 * test type. Coach Row is a rowing-first platform, so this is always included, even when empty.
 * includeChatTools (default true) adds the chat-only create_manual_workout/log_rowing_test line.
 */
export function buildRowingAthleteContext(
  input: RowingContextInput,
  { includeChatTools = true }: { includeChatTools?: boolean } = {}
): string {
  const lines = [
    '\n### Rowing (primary sport on Coach Row)',
    '- Treat the athlete as a rower unless their data clearly shows otherwise.'
  ]
  if (includeChatTools) {
    lines.push(
      '- A session shown in a photo/screenshot (e.g. a PM5 "View Detail" screen) or described in the past tense is COMPLETED: log it with create_manual_workout (type "Rowing"; date from the screen, not today; distance, duration, avg watts/HR/rate if shown), never as a planned workout. Put EVERY split/interval row on the screen into its `splits` parameter (times in seconds, "1:45.3" = 105.3; rest rows with is_rest) so they show as split times, not only in the description. To add splits to an already-logged workout use update_workout with `splits`.',
      '- If such a piece is a standard test (500m, 1k, 2k, 5k, 6k, 10k, 30min, 60min) rowed as a max effort, also call log_rowing_test (after create_manual_workout with splits, passing the new workout id) so it is saved as a test score. Always show rowing numbers as split /500m and watts.'
    )
  }
  if (input.twoKSec) {
    const split = input.twoKSec / 4
    lines.push(
      `- 2k reference: ${formatSplit(input.twoKSec, false)} (${formatSplit(split)}, ${Math.round(splitToWatts(split)!)} W); predicted 6k split ${formatSplit(predictSplitFrom2k(split, 6000))}`
    )
  } else {
    lines.push(
      '- 2k reference: not set. Ask for their 2k time when it matters (it sets UT2/UT1/AT/TR/AN zones).'
    )
  }
  const zoneLines = rowingZoneContextLines({
    ...input,
    zoneConfiguration: { rowing2kSec: input.twoKSec, ...((input.zoneConfiguration as any) ?? {}) }
  })
  const thresholds = (input.zoneConfiguration as any)?.rowingThresholds?.current
  if (zoneLines.length) {
    const intro = '— prescribe rowing intensities with these:'
    const zones = resolveRowingZones(input)
    if (thresholds) {
      lines.push(`- Training thresholds and zones (adaptive, from the athlete's data) ${intro}`)
    } else if (zones.powerSaved && zones.hrSaved) {
      lines.push(
        `- Athlete's saved training zones (split /500m · watts · stroke rate · HR) ${intro}`
      )
    } else {
      const power = zones.powerSaved
        ? 'power from saved zones'
        : zones.powerZones
          ? 'power from the 2k'
          : 'power zones unknown'
      const hr = zones.hrSaved
        ? 'HR from saved zones'
        : zones.hrZones
          ? 'HR from max HR'
          : 'HR zones unknown'
      lines.push(`- Training zones (${power}; ${hr}) ${intro}`)
    }
    for (const l of zoneLines) lines.push(`  - ${l}`)
    lines.push(ROWING_THRESHOLD_GUIDANCE)
  }

  const latest = new Map<string, (typeof input.tests)[number]>()
  for (const t of input.tests) {
    const prev = latest.get(t.type)
    if (!prev || new Date(t.date) > new Date(prev.date)) latest.set(t.type, t)
  }
  if (latest.size) {
    lines.push('- Latest test results:')
    for (const t of latest.values()) {
      const test = getRowingTest(t.type)
      const split = rowingTestSplit(t.type, t.value)
      const result =
        test?.kind === 'time' ? `${Math.round(t.value)} m` : formatSplit(t.value, false)
      const date = new Date(t.date).toISOString().slice(0, 10)
      lines.push(
        `  - ${test?.label ?? t.type} (${date}): ${result}, ${formatSplit(split)}, ${Math.round(splitToWatts(split) || 0)} W${t.notes ? ` [${t.notes}]` : ''}`
      )
    }
  } else {
    lines.push('- Test results: none recorded yet.')
  }
  return `${lines.join('\n')}\n`
}

/**
 * Rowing block for plan prompts: 2k reference + tests (buildRowingAthleteContext), then every band
 * as split /500m AND watts AND stroke rate, computed here so the model never converts itself.
 * Used by generate-weekly-plan and generate-training-block.
 */
export function buildRowingPlanningContext(
  input: RowingContextInput & { thresholdWatts?: number | null }
): string {
  // Band targets (stored zones, else from the 2k) come from the athlete context's zone block.
  const lines = buildRowingAthleteContext(input, { includeChatTools: false }).trimEnd().split('\n')
  if (input.twoKSec && input.twoKSec > 0) {
    const threshold = input.thresholdWatts || Math.round(splitToWatts(input.twoKSec / 4)! * 0.8)
    lines.push(
      `- Rowing threshold power for TSS: ${threshold} W (${formatSplit(wattsToSplit(threshold))})${input.thresholdWatts ? ' (rowing sport profile FTP)' : ' (80% of 2k watts)'}. Rowing TSS = hours × (session avg watts / threshold)² × 100.`
    )
  } else if (!isRowingZoneSet(input.powerZones)) {
    lines.push(
      '- No 2k reference: describe rowing intensities by band, stroke rate and RPE, and suggest a 2k or 6k test early in the plan.'
    )
  }
  return `${lines.join('\n')}\n`
}

export const ROWING_PLANNING_GUIDANCE = `ROWING SESSION GUIDANCE (rowing is the primary sport; prefer "Rowing" sessions):
- EVERY rowing intensity in titles/descriptions MUST give split /500m AND watts AND stroke rate, using the training zones above, e.g. "UT2: 2:05–2:15 /500m · 142–179 W, 18–20 spm". Never give only one of them.
- UT2 (bulk of volume): long steady pieces, 45–90 min or 10–20 km, e.g. 3×20′/2′r at r18–20.
- UT1: steady-state pressure, e.g. 3×15′/3′r at r20–22 or 2×5k.
- AT: threshold pieces, e.g. 3×10′/3′r at r22–24 or 4×8′/2′r at r24.
- TR (transport/VO2): e.g. 8×500m/2′r at r26–28, 5×1500m/5′r.
- AN (anaerobic/race pace): e.g. 8–10×250m/2′r or 1′on/1′off, r30+; low volume, only when fresh.
- Tests: 2k (race), 6k, 30′ r20 (rate-capped). Place tests after an easy day; at most one test per week.
- Recovery days: light Rowing (Recovery/UT2, ≤20 spm) or Rest, not Ride/Run, unless the athlete asks for cross-training.
- Erg vs on-water: erg splits/watts are exact targets. On water, split varies with boat, crew, wind and stream, so set on-water work by stroke rate, HR and feel, using splits only as a loose guide. Note the environment (erg/on-water) in the description.
- Cross-training (Ride/Run/Swim/Gym) is supplementary: Gym for strength (legs, posterior chain, core), others for low-impact aerobic volume.`

/** "UT2: 150-200 W (2:12.6–2:00.5 /500m)"; tiled rowing zones start at 0 W and end at 2000 W. */
export function formatRowingPowerZone(z: { name: string; min: number; max: number }): string {
  const fast = z.max < 2000 ? formatSplit(wattsToSplit(z.max), false) : null
  const slow = z.min > 0 ? formatSplit(wattsToSplit(z.min), false) : null
  const split =
    slow && fast ? `${slow}–${fast}` : fast ? `slower than ${fast}` : `faster than ${slow}`
  return `${z.name}: ${z.min}-${z.max} W (${split} /500m)`
}
