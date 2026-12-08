/**
 * Rowing LT1/LT2 thresholds and the two zone profiles built on them.
 *
 * The 6 ROWING_BANDS (Recovery/UT2/UT1/AT/TR/AN) stay the single stored zone set. The "three"
 * profile is only a view: Z1 = Recovery+UT2 (below LT1), Z2 = UT1 (LT1–LT2), Z3 = AT+TR+AN (LT2+).
 *
 * Mapping to the 2k bands: LT1 = UT2 top (2k split + 14 s), LT2 = UT1 top (2k split + 9 s).
 * At 2k 6:28 (1:37.0) that is 0.667·P2k and 0.766·P2k, which matches lactate data for German
 * national rowers (Treff 2017: ~0.65–0.68·P2k at 2 mmol, ~0.76·P2k at 4 mmol).
 * All band edges are split offsets (s/500m) from LT1/LT2, so thresholds that are exactly the 2k
 * defaults reproduce rowingPowerZonesFromSplit for any 2k, not only the reference athlete.
 */
import {
  ROWING_BANDS,
  formatRowingZoneLines,
  formatSplit,
  predict2kSplit,
  rowingHrZones,
  splitToWatts,
  wattsToSplit,
  type RowingZone
} from './rowing'

export type RowingZoneModel = 'six' | 'three'

export type ThresholdSourceKind =
  | 'manual'
  | 'lab'
  | 'test'
  | 'performance'
  | 'hr_power'
  | 'lthr'
  | 'decoupling'
  | 'default_2k'
  | 'max_hr'

export type ThresholdTarget = 'lt1' | 'lt2' | 'lt1Hr' | 'lt2Hr' | 'maxHr'

export interface ThresholdEvidence {
  kind: ThresholdSourceKind
  target: ThresholdTarget
  value: number
  /** 1-sigma uncertainty in % of value. */
  sigmaPct: number
  /** ISO date. */
  date: string
  label: string
  workoutId?: string
  /** Final weight share within its target (set by resolveThresholds). */
  weight?: number
}

export interface RowingThresholds {
  lt1Watts: number | null
  lt2Watts: number | null
  lt1Hr: number | null
  lt2Hr: number | null
  maxHr: number | null
  /** 0..1 */
  confidence: number
  /** 0..1, HR thresholds only (auto-update HR gate). Absent on thresholds stored before 2026-12-07. */
  hrConfidence?: number
  hrEstimated: boolean
  sources: ThresholdEvidence[]
  computedAt: string
  stale: boolean
  staleReason?: string
}

export interface StoredRowingThresholdConfig {
  model: RowingZoneModel
  current: RowingThresholds | null
  manual?: {
    lt1Watts?: number
    lt2Watts?: number
    lt1Hr?: number
    lt2Hr?: number
    maxHr?: number
    date: string
    note?: string
  }
  history?: Array<{
    at: string
    lt1Watts: number | null
    lt2Watts: number | null
    lt1Hr: number | null
    lt2Hr: number | null
    maxHr: number | null
    reason: string
  }>
}

/** Split offsets (s/500m) from the 2k split: LT1 = UT2 top, LT2 = UT1 top. */
export const LT1_2K_OFFSET_SEC = ROWING_BANDS[1].fast // 14
export const LT2_2K_OFFSET_SEC = ROWING_BANDS[2].fast // 9
const REF_2K_SPLIT = 97 // 2k 6:28
const ratioAtRef = (offset: number) =>
  splitToWatts(REF_2K_SPLIT + offset)! / splitToWatts(REF_2K_SPLIT)!
/** Reference ratios at 2k 6:28 (≈0.667 / ≈0.766). Code uses the split offsets, which equal these at 6:28. */
export const LT1_OF_2K = ratioAtRef(LT1_2K_OFFSET_SEC)
export const LT2_OF_2K = ratioAtRef(LT2_2K_OFFSET_SEC)
/** LT1/LT2 power ratio at the reference (≈0.870) and its allowed physiological range. */
export const DEFAULT_LT1_LT2_RATIO = LT1_OF_2K / LT2_OF_2K
export const LT1_LT2_RATIO_RANGE = [0.8, 0.92] as const
/** Legacy HR percentages of max HR (rowingHrZones): LT1Hr = UT2 top, LT2Hr = UT1 top. */
export const LT1_HR_PCT = ROWING_BANDS[1].hrPct / 100 // 0.75
export const LT2_HR_PCT = ROWING_BANDS[2].hrPct / 100 // 0.80
export const STALE_AFTER_DAYS = 42

export const THREE_ZONE_NAMES = ['Z1 · below LT1', 'Z2 · LT1–LT2', 'Z3 · LT2+'] as const
const THREE_ZONE_RATES = ['≤20', '20–24', '24+']

const DAY_MS = 86_400_000
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x))
const lt1SplitOffsetFromLt2 = LT1_2K_OFFSET_SEC - LT2_2K_OFFSET_SEC // LT1 split = LT2 split + 5 s

export function lt1WattsFrom2kSplit(twoKSplitSec: number): number {
  return splitToWatts(twoKSplitSec + LT1_2K_OFFSET_SEC)!
}
export function lt2WattsFrom2kSplit(twoKSplitSec: number): number {
  return splitToWatts(twoKSplitSec + LT2_2K_OFFSET_SEC)!
}

export interface CombinedTarget {
  value: number
  sigmaPct: number
  shares: Array<{ evidence: ThresholdEvidence; weight: number }>
}

/**
 * Per target: inverse-variance mean with recency, w = exp(−age·ln2/halfLife)/σ².
 * Manual/lab evidence is not decayed for its first 180 days. Combined σ = 1/sqrt(Σ w)
 * (= 1/sqrt(Σ 1/σ_eff²) with σ_eff = σ/sqrt(recency)), but at least the weighted SD of the values.
 */
export function combineEvidence(
  evidence: ThresholdEvidence[],
  now: Date,
  { halfLifeDays = 60 }: { halfLifeDays?: number } = {}
): Partial<Record<ThresholdTarget, CombinedTarget>> {
  const out: Partial<Record<ThresholdTarget, CombinedTarget>> = {}
  const byTarget = new Map<ThresholdTarget, Array<{ evidence: ThresholdEvidence; w: number }>>()
  for (const e of evidence) {
    if (!(e.value > 0) || !(e.sigmaPct > 0)) continue
    let age = Math.max(0, (now.getTime() - new Date(e.date).getTime()) / DAY_MS)
    if (e.kind === 'manual' || e.kind === 'lab') age = Math.max(0, age - 180)
    const w = Math.exp((-age * Math.LN2) / halfLifeDays) / e.sigmaPct ** 2
    if (!byTarget.has(e.target)) byTarget.set(e.target, [])
    byTarget.get(e.target)!.push({ evidence: e, w })
  }
  for (const [target, items] of byTarget) {
    const total = items.reduce((s, i) => s + i.w, 0)
    if (!(total > 0)) continue
    const value = items.reduce((s, i) => s + i.w * i.evidence.value, 0) / total
    // Conflicting evidence: σ is at least the weighted spread of the values (in % of the mean).
    const spreadPct =
      (Math.sqrt(items.reduce((s, i) => s + i.w * (i.evidence.value - value) ** 2, 0) / total) /
        value) *
      100
    out[target] = {
      value,
      sigmaPct: Math.max(1 / Math.sqrt(total), spreadPct),
      shares: items.map((i) => ({ evidence: i.evidence, weight: i.w / total }))
    }
  }
  return out
}

export function resolveThresholds(
  evidence: ThresholdEvidence[],
  now: Date,
  opts: { halfLifeDays?: number; staleAfterDays?: number } = {}
): RowingThresholds {
  const c = combineEvidence(evidence, now, opts)
  let lt1 = c.lt1?.value ?? null
  let lt2 = c.lt2?.value ?? null
  let lt1Sigma = c.lt1?.sigmaPct ?? Infinity
  let lt2Sigma = c.lt2?.sigmaPct ?? Infinity

  // One power threshold missing: derive it from the other (LT1 split = LT2 split + 5 s), less sure.
  if (lt1 == null && lt2 != null) {
    lt1 = splitToWatts(wattsToSplit(lt2)! + lt1SplitOffsetFromLt2)!
    lt1Sigma = lt2Sigma + 3
  } else if (lt2 == null && lt1 != null) {
    lt2 = splitToWatts(wattsToSplit(lt1)! - lt1SplitOffsetFromLt2)!
    lt2Sigma = lt1Sigma + 3
  }
  // Physiology: LT1/LT2 within [0.80, 0.92]; move the less certain one.
  if (lt1 != null && lt2 != null) {
    const [lo, hi] = LT1_LT2_RATIO_RANGE
    const ratio = lt1 / lt2
    if (ratio < lo || ratio > hi) {
      const r = clamp(ratio, lo, hi)
      if (lt1Sigma >= lt2Sigma) lt1 = lt2 * r
      else lt2 = lt1 / r
    }
  }

  // HR: measured where available, else legacy % of max HR (estimated).
  let maxHr = c.maxHr?.value ?? null
  let lt1Hr = c.lt1Hr?.value ?? null
  let lt2Hr = c.lt2Hr?.value ?? null
  // Estimated = only max HR known (legacy %); one measured HR threshold derives the other.
  const hrMeasured = lt1Hr != null || lt2Hr != null
  if (lt1Hr == null && lt2Hr != null) lt1Hr = (lt2Hr * LT1_HR_PCT) / LT2_HR_PCT
  if (lt2Hr == null && lt1Hr != null) lt2Hr = (lt1Hr * LT2_HR_PCT) / LT1_HR_PCT
  if (lt1Hr == null && maxHr != null) {
    lt1Hr = maxHr * LT1_HR_PCT
    lt2Hr = maxHr * LT2_HR_PCT
  }
  // LT2 HR above ~93% of max HR (typical 88–92%) means max HR is too low (submaximal sessions only):
  // flag it and halve HR confidence; above 95% also cap.
  const hrCapped = maxHr != null && lt2Hr != null && lt2Hr > 0.93 * maxHr
  if (hrCapped) lt2Hr = Math.min(lt2Hr!, 0.95 * maxHr!)
  if (lt1Hr != null && lt2Hr != null) lt1Hr = Math.min(lt1Hr, lt2Hr - 1)
  if (maxHr != null && lt2Hr != null && maxHr <= lt2Hr) maxHr = lt2Hr + 1

  const powerConf = lt2 != null ? clamp(1 - lt2Sigma / 10, 0, 1) : 0
  const hrSigma = c.lt2Hr?.sigmaPct ?? c.lt1Hr?.sigmaPct
  const hrConf =
    (hrMeasured && hrSigma != null ? clamp(1 - hrSigma / 10, 0, 1) : maxHr ? 0.3 : 0) *
    (hrCapped ? 0.5 : 1)
  const confidence = lt2 != null ? 0.75 * powerConf + 0.25 * hrConf : hrConf

  const fresh = evidence.filter((e) => ['performance', 'test', 'manual', 'lab'].includes(e.kind))
  const newest = fresh.length ? Math.max(...fresh.map((e) => new Date(e.date).getTime())) : null
  const ageDays = newest != null ? Math.floor((now.getTime() - newest) / DAY_MS) : null
  const staleAfter = opts.staleAfterDays ?? STALE_AFTER_DAYS
  let staleReason: string | undefined
  if (ageDays == null) staleReason = 'No test or hard effort recorded yet.'
  else if (ageDays > staleAfter)
    staleReason = `Newest test or hard effort is ${ageDays} days old; a new 2k or hard piece would update the thresholds.`
  else if (confidence < 0.4)
    staleReason = `Low confidence (${Math.round(confidence * 100)}%); a 2k test or a few steady rows with heart rate would firm it up.`
  if (hrCapped) {
    const note = `Max HR (${Math.round(maxHr!)} bpm) is probably underestimated – log a max effort; LT2 HR is close to it (capped at 95%).`
    staleReason = staleReason ? `${staleReason} ${note}` : note
  }

  const sources = (Object.values(c) as CombinedTarget[]).flatMap((t) =>
    t.shares.map((s) => ({ ...s.evidence, weight: s.weight }))
  )
  return {
    lt1Watts: lt1,
    lt2Watts: lt2,
    lt1Hr,
    lt2Hr,
    maxHr,
    confidence,
    hrConfidence: hrConf,
    hrEstimated: !hrMeasured && lt1Hr != null,
    sources,
    computedAt: now.toISOString(),
    stale: staleReason != null,
    ...(staleReason ? { staleReason } : {})
  }
}

/** Integer bands tiling [0, top] (same as rowing.ts `tile`). */
function tile(uppers: number[], top: number, names: readonly string[]): RowingZone[] {
  let min = 0
  return names.map((name, i) => {
    const max = Math.max(i < uppers.length ? uppers[i]! : top, min + 1) // bands ≥ 2 wide
    const zone = { name, min, max }
    min = max + 1
    return zone
  })
}

/** The 6 ROWING_BANDS from LT1/LT2 (power) and LT1Hr/LT2Hr/max HR. */
export function rowingSixZonesFromThresholds(th: RowingThresholds): {
  powerZones: RowingZone[] | null
  hrZones: RowingZone[] | null
} {
  const names = ROWING_BANDS.map((b) => b.name)
  let powerZones: RowingZone[] | null = null
  if (th.lt1Watts && th.lt2Watts) {
    // Band tops as split offsets from LT1 (Recovery, UT2) and LT2 (UT1, AT, TR), from ROWING_BANDS.
    const s1 = wattsToSplit(th.lt1Watts)!
    const s2 = wattsToSplit(th.lt2Watts)!
    const tops = [
      s1 + ROWING_BANDS[0].fast - LT1_2K_OFFSET_SEC,
      s1,
      s2,
      s2 + ROWING_BANDS[3].fast - LT2_2K_OFFSET_SEC,
      s2 + ROWING_BANDS[4].fast - LT2_2K_OFFSET_SEC
    ]
    powerZones = tile(
      tops.map((s, i) => Math.round(splitToWatts(s)!) - (i === 0 ? 1 : 0)),
      2000,
      names
    )
  }

  let hrZones: RowingZone[] | null = null
  if (th.hrEstimated && th.maxHr) {
    hrZones = rowingHrZones(th.maxHr)
  } else if (th.lt1Hr && th.lt2Hr) {
    const maxHr = th.maxHr ?? th.lt2Hr / LT2_HR_PCT
    const span = maxHr - th.lt2Hr
    // With the legacy defaults this is 65/75/80/85/95 % of max HR.
    const tops = [
      (th.lt1Hr * ROWING_BANDS[0].hrPct) / ROWING_BANDS[1].hrPct,
      th.lt1Hr,
      th.lt2Hr,
      th.lt2Hr + span * 0.25,
      th.lt2Hr + span * 0.75
    ]
    hrZones = tile(tops.map(Math.round), Math.round(maxHr), names)
  }
  return { powerZones, hrZones }
}

/** Index of the three-zone view (0..2) for a ROWING_BANDS index (0..5). */
export function sixToThreeIndex(i: number): 0 | 1 | 2 {
  return i <= 1 ? 0 : i === 2 ? 1 : 2
}

/** Time in zone, 6 bands → 3 zones. */
export function mergeSixToThree(times: number[]): number[] {
  const out = [0, 0, 0]
  times.forEach((t, i) => (out[sixToThreeIndex(i)]! += t || 0))
  return out
}

function mergeZones(six: RowingZone[] | null): RowingZone[] | null {
  if (!six) return null
  return THREE_ZONE_NAMES.map((name, k) => {
    const parts = six.filter((_, i) => sixToThreeIndex(i) === k)
    return { name, min: parts[0]!.min, max: parts[parts.length - 1]!.max }
  })
}

/** Three-zone view: Z1 = Recovery+UT2 (below LT1), Z2 = UT1, Z3 = AT+TR+AN (LT2+). */
export function rowingThreeZonesFromThresholds(th: RowingThresholds): {
  powerZones: RowingZone[] | null
  hrZones: RowingZone[] | null
} {
  const six = rowingSixZonesFromThresholds(th)
  return { powerZones: mergeZones(six.powerZones), hrZones: mergeZones(six.hrZones) }
}

export interface PerformancePoint {
  meters?: number
  seconds?: number
  watts?: number
  splitSec?: number
  date: string
  label: string
  workoutId?: string
}

/**
 * 2k-equivalent per performance via Paul's law, sigma growing with distance from 2k
 * (2k 2%, 1k–6k 4%, 500 m / ≥10k / 30-min / 60-min 7%). Points without enough data are dropped.
 *
 * We deliberately do NOT use critical power × factor for LT2: in rowing CP sits ~30% above MLSS
 * (Termedia NIRS/MLSS study), so cycling CP≈MLSS factors don't transfer. Performance evidence
 * goes via the 2k-equivalent and thresholdEvidenceFrom2k instead.
 */
export function twoKEquivalentWatts(
  points: PerformancePoint[]
): Array<
  PerformancePoint & { meters: number; twoKSplitSec: number; twoKWatts: number; sigmaPct: number }
> {
  return points.flatMap((p) => {
    let split = p.splitSec ?? wattsToSplit(p.watts) ?? null
    let meters = p.meters ?? null
    if (split == null && meters && p.seconds) split = (p.seconds / meters) * 500
    if (meters == null && split && p.seconds) meters = (p.seconds / split) * 500
    if (!split || !meters || split <= 0 || meters <= 0) return []
    const twoKSplitSec = predict2kSplit(split, meters)
    const d = Math.abs(Math.log2(meters / 2000))
    const sigmaPct = d <= 0.15 ? 2 : d <= 1.75 ? 4 : 7
    return [{ ...p, meters, twoKSplitSec, twoKWatts: splitToWatts(twoKSplitSec)!, sigmaPct }]
  })
}

/** LT1 + LT2 evidence from a 2k(-equivalent) split. */
export function thresholdEvidenceFrom2k(
  twoKSplitSec: number,
  base: Omit<ThresholdEvidence, 'target' | 'value'>
): ThresholdEvidence[] {
  return [
    { ...base, target: 'lt1', value: lt1WattsFrom2kSplit(twoKSplitSec) },
    { ...base, target: 'lt2', value: lt2WattsFrom2kSplit(twoKSplitSec) }
  ]
}

/** Append a history entry (newest last), keeping the last 30. */
export function pushThresholdHistory(
  config: StoredRowingThresholdConfig,
  th: RowingThresholds,
  reason: string
): StoredRowingThresholdConfig {
  const entry = {
    at: th.computedAt,
    lt1Watts: th.lt1Watts,
    lt2Watts: th.lt2Watts,
    lt1Hr: th.lt1Hr,
    lt2Hr: th.lt2Hr,
    maxHr: th.maxHr,
    reason
  }
  return { ...config, history: [...(config.history ?? []), entry].slice(-30) }
}

function sourceSummary(th: RowingThresholds, targets: ThresholdTarget[]): string {
  const labels = th.sources
    .filter((s) => targets.includes(s.target) && (s.weight ?? 0) >= 0.1)
    .sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0))
    .map((s) => `${s.label} ${s.date.slice(0, 10)}`)
  return [...new Set(labels)].join(', ')
}

function thresholdLine(
  name: string,
  watts: number | null,
  hr: number | null,
  th: RowingThresholds,
  targets: ThresholdTarget[]
): string | null {
  if (watts == null && hr == null) return null
  const parts = [
    watts != null && `${formatSplit(wattsToSplit(watts))} · ${Math.round(watts)} W`,
    hr != null && `HR ${Math.round(hr)} bpm${th.hrEstimated ? ' (estimated from max HR)' : ''}`
  ].filter(Boolean)
  const from = sourceSummary(th, targets)
  return `${name}: ${parts.join(' · ')} (confidence ${Math.round(th.confidence * 100)}%${from ? `, from: ${from}` : ''})`
}

/** Plain-English threshold + zone lines for AI prompts. */
export function thresholdLines(th: RowingThresholds, model: RowingZoneModel): string[] {
  const lines = [
    thresholdLine('LT1 (aerobic threshold)', th.lt1Watts, th.lt1Hr, th, ['lt1', 'lt1Hr']),
    thresholdLine('LT2 (anaerobic threshold)', th.lt2Watts, th.lt2Hr, th, ['lt2', 'lt2Hr']),
    th.maxHr != null ? `Max HR: ${Math.round(th.maxHr)} bpm` : null,
    th.stale && th.staleReason ? `Note: ${th.staleReason}` : null
  ].filter((l): l is string => !!l)

  if (model === 'six') {
    const z = rowingSixZonesFromThresholds(th)
    return [...lines, ...formatRowingZoneLines(z.powerZones, z.hrZones)]
  }
  const z = rowingThreeZonesFromThresholds(th)
  const s = (w: number) => formatSplit(wattsToSplit(w), false)
  const zoneLines = THREE_ZONE_NAMES.map((name, i) => {
    const p = z.powerZones?.[i]
    const h = z.hrZones?.[i]
    const parts: string[] = []
    if (p) {
      if (i === 0) parts.push(`slower than ${s(p.max + 1)} /500m`, `under ${p.max + 1} W`)
      else if (i === 2) parts.push(`faster than ${s(p.min - 1)} /500m`, `over ${p.min - 1} W`)
      else parts.push(`${s(p.max)}–${s(p.min)} /500m`, `${p.min}–${p.max} W`)
    }
    parts.push(`${THREE_ZONE_RATES[i]} spm`)
    if (h)
      parts.push(
        i === 0
          ? `HR under ${h.max + 1} bpm`
          : i === 2
            ? `HR ${h.min}+ bpm`
            : `HR ${h.min}–${h.max} bpm`
      )
    return `${name}: ${parts.join(' · ')}`
  })
  return [...lines, ...zoneLines]
}
