/**
 * Pure rowing stream analysis + threshold evidence for adaptive LT1/LT2 (no DB access).
 *
 * Concept2 streams are per stroke (~2–3 s apart) and rests are time gaps without samples, so
 * everything runs on a 1-second grid: a sample is held until the next one if that is ≤ 5 s away,
 * longer gaps count as zero power / no HR. Otherwise a 3×20′ would look like a 60-min best.
 */
import { formatDurationClock, formatSplit, splitToWatts } from '../../shared/rowing'
import {
  resolveThresholds,
  thresholdEvidenceFrom2k,
  twoKEquivalentWatts,
  type PerformancePoint,
  type StoredRowingThresholdConfig,
  type ThresholdEvidence
} from '../../shared/rowing-thresholds'

type Num = number | null | undefined
export interface RowingStreamInput {
  time: number[]
  watts?: Num[]
  heartrate?: Num[]
  cadence?: Num[]
  distance?: Num[]
}
export interface CleanRowingStream {
  time: number[]
  watts?: (number | null)[]
  heartrate?: (number | null)[]
  cadence?: (number | null)[]
  distance?: (number | null)[]
}

export interface RowingSessionAnalysis {
  best: Record<number, number | null>
  /**
   * Highest-HR 20/60-min window. `watts` = window mean (rests count as 0, comparable to `best`),
   * `workWatts` = mean over the seconds with power > 0 (Concept2 logs rests as 0 W strokes or gaps).
   */
  bestHr20: HrWindow | null
  bestHr60: HrWindow | null
  steadyWindows: Array<{ watts: number; hr: number }>
  decoupling: { watts: number; pct: number; minutes: number } | null
  peakHr: number | null
}

export type HrWindow = { hr: number; watts: number; workWatts: number }

export const BEST_DURATIONS = [60, 180, 240, 300, 420, 600, 1200, 1800, 3600]
const MAX_HOLD_SEC = 5
const STEADY_SEC = 240
const WARMUP_SKIP_SEC = 90
const MIN_DECOUPLING_MIN = 40
const DAY_MS = 86_400_000
const BLOCK_MS = 42 * DAY_MS
const YEAR_MS = 365 * DAY_MS
/** Mean-max durations (s) used as timed-piece performances. */
const MEAN_MAX_PERF_SEC = [1200, 1800, 3600]
/**
 * A performance counts only if its 2k-equivalent watts are ≥ this share of the reference: 0.88
 * (≈ 4% split) up to 1k–6k, 0.97 (≈ 1%) for longer pieces. Paul's law puts a maximal 60 min at
 * 2k + 15 s, inside UT2 (+14..+21), so a long easy row extrapolates to a near-max 2k.
 */
const nearMaxShare = (meters: number) => (Math.abs(Math.log2(meters / 2000)) <= 1.75 ? 0.88 : 0.97)

const num = (v: Num): number | null => (v != null && Number.isFinite(v) ? v : null)
const inRange = (v: Num, lo: number, hi: number) => {
  const n = num(v)
  return n != null && n >= lo && n <= hi ? n : null
}
const round1 = (x: number) => Math.round(x * 10) / 10

export function cleanRowingStream(s: RowingStreamInput): CleanRowingStream {
  const out: CleanRowingStream = { time: s.time }
  if (s.watts) out.watts = s.watts.map((v) => inRange(v, 0, 2000))
  if (s.cadence) out.cadence = s.cadence.map(num)
  if (s.distance) out.distance = s.distance.map(num)
  if (!s.heartrate) return out

  const hr = s.heartrate.map((v) => inRange(v, 35, 230))
  // Cadence lock: the strap/watch reports stroke rate (or 2×) as HR for over a minute.
  const cad = out.cadence
  if (cad) {
    const locked = (i: number) => {
      const h = hr[i]
      const c = cad[i]
      return h != null && c != null && c > 0 && (Math.abs(h - c) <= 3 || Math.abs(h - 2 * c) <= 3)
    }
    for (let i = 0; i < hr.length;) {
      if (!locked(i)) {
        i++
        continue
      }
      let j = i
      while (j + 1 < hr.length && locked(j + 1)) j++
      if (s.time[j]! - s.time[i]! > 60) for (let k = i; k <= j; k++) hr[k] = null
      i = j + 1
    }
  }
  // Jumps > 20 bpm/s against the last accepted sample.
  let prev = -1
  for (let i = 0; i < hr.length; i++) {
    if (hr[i] == null) continue
    if (prev >= 0) {
      const dt = Math.max(1, s.time[i]! - s.time[prev]!)
      if (Math.abs(hr[i]! - hr[prev]!) / dt > 20) {
        hr[i] = null
        continue
      }
    }
    prev = i
  }
  out.heartrate = hr
  return out
}

interface Grid {
  len: number
  watts: Float64Array // 0 in gaps / missing
  hr: (number | null)[] // null in gaps / missing
  gap: Uint8Array // 1 = inside a gap > 5 s
}

/** 1-second grid from t0; sample-and-hold ≤ 5 s, longer gaps are zero power / no HR. */
function toGrid(time: number[], watts?: (number | null)[], hr?: (number | null)[]): Grid {
  const t0 = time[0] ?? 0
  const len = time.length ? Math.max(0, Math.round(time[time.length - 1]! - t0) + 1) : 0
  const g: Grid = {
    len,
    watts: new Float64Array(len),
    hr: new Array(len).fill(null),
    gap: new Uint8Array(len)
  }
  let lastW: number | null = null
  for (let i = 0; i < time.length; i++) {
    const start = Math.round(time[i]! - t0)
    const next = i + 1 < time.length ? Math.round(time[i + 1]! - t0) : start + 1
    const dt = next - start
    if (dt <= 0) continue
    const end = Math.min(next, len)
    if (dt > MAX_HOLD_SEC) {
      for (let k = start; k < end; k++) g.gap[k] = 1
      lastW = null
      continue
    }
    // A dropped spike holds the previous stroke's power.
    const w = watts?.[i] ?? lastW ?? 0
    if (watts?.[i] != null) lastW = watts[i]!
    const h = hr?.[i] ?? null
    for (let k = start; k < end; k++) {
      g.watts[k] = w
      g.hr[k] = h
    }
  }
  return g
}

function prefix(values: ArrayLike<number>): Float64Array {
  const p = new Float64Array(values.length + 1)
  for (let i = 0; i < values.length; i++) p[i + 1] = p[i]! + values[i]!
  return p
}

function meanMaxFromGrid(watts: Float64Array, durations: number[]): Record<number, number | null> {
  const p = prefix(watts)
  const out: Record<number, number | null> = {}
  for (const d of durations) {
    if (d <= 0 || watts.length < d) {
      out[d] = null
      continue
    }
    let best = 0
    for (let s = 0; s + d <= watts.length; s++) best = Math.max(best, p[s + d]! - p[s]!)
    out[d] = best / d
  }
  return out
}

/** Time-weighted best average power per duration (s); gaps > 5 s count as zero power, > 2000 W dropped. */
export function gapAwareMeanMax(
  time: number[],
  watts: Num[],
  durations: number[]
): Record<number, number | null> {
  return meanMaxFromGrid(
    toGrid(
      time,
      watts.map((w) => inRange(w, 0, 2000))
    ).watts,
    durations
  )
}

export function analyzeRowingSession(
  stream: RowingStreamInput,
  _opts: { lt2WattsGuess?: number | null } = {}
): RowingSessionAnalysis {
  const s = cleanRowingStream(stream)
  const g = toGrid(s.time, s.watts, s.heartrate)
  const best = meanMaxFromGrid(g.watts, BEST_DURATIONS)
  const pW = prefix(g.watts)
  const pW2 = prefix(g.watts.map((w) => w * w))
  const pHr = prefix(g.hr.map((h) => h ?? 0))
  const pHrN = prefix(g.hr.map((h) => (h == null ? 0 : 1)))
  const pGap = prefix(g.gap)
  const pWork = prefix(g.watts.map((w) => (w > 0 ? 1 : 0)))
  const sum = (p: Float64Array, a: number, b: number) => p[b]! - p[a]!

  const bestHrWindow = (d: number) => {
    let out: HrWindow | null = null
    for (let a = 0; a + d <= g.len; a++) {
      const n = sum(pHrN, a, a + d)
      if (n < 0.9 * d) continue
      const hr = sum(pHr, a, a + d) / n
      if (out && hr <= out.hr) continue
      const work = sum(pWork, a, a + d)
      out = { hr, watts: sum(pW, a, a + d) / d, workWatts: work > 0 ? sum(pW, a, a + d) / work : 0 }
    }
    return out && { hr: round1(out.hr), watts: round1(out.watts), workWatts: round1(out.workWatts) }
  }

  // Seconds since session start or the end of the last gap.
  const sinceGap = new Int32Array(g.len)
  for (let i = 0, c = 0; i < g.len; i++) {
    c = g.gap[i] ? 0 : c + 1
    sinceGap[i] = g.gap[i] ? 0 : c - 1
  }
  const windows: Array<{ start: number; watts: number; hr: number }> = []
  for (let a = 0; a + STEADY_SEC <= g.len;) {
    const b = a + STEADY_SEC
    const n = sum(pHrN, a, b)
    const mean = sum(pW, a, b) / STEADY_SEC
    const cv =
      mean > 0 ? Math.sqrt(Math.max(0, sum(pW2, a, b) / STEADY_SEC - mean * mean)) / mean : Infinity
    if (
      sum(pGap, a, b) === 0 &&
      sinceGap[a]! >= WARMUP_SKIP_SEC &&
      n >= 0.9 * STEADY_SEC &&
      cv <= 0.08
    ) {
      windows.push({ start: a, watts: mean, hr: sum(pHr, a, b) / n })
      a = b
    } else a += 5
  }

  // Longest run of back-to-back steady windows within ±10% of the run's first window.
  let run: typeof windows = []
  let longest: typeof windows = []
  for (const w of windows) {
    const last = run[run.length - 1]
    if (last && w.start === last.start + STEADY_SEC && Math.abs(w.watts / run[0]!.watts - 1) <= 0.1)
      run.push(w)
    else run = [w]
    if (run.length > longest.length) longest = run
  }
  let decoupling: RowingSessionAnalysis['decoupling'] = null
  const minutes = (longest.length * STEADY_SEC) / 60
  if (minutes >= MIN_DECOUPLING_MIN) {
    const a = longest[0]!.start
    const b = a + longest.length * STEADY_SEC
    const m = Math.floor((a + b) / 2)
    const ef = (x: number, y: number) =>
      sum(pW, x, y) / (y - x) / (sum(pHr, x, y) / sum(pHrN, x, y))
    const ef1 = ef(a, m)
    decoupling = {
      watts: round1(sum(pW, a, b) / (b - a)),
      pct: round1(((ef1 - ef(m, b)) / ef1) * 100),
      minutes
    }
  }

  let peakHr: number | null = null
  for (let a = 0; a + 5 <= g.len; a++) {
    let lo = Infinity
    for (let k = a; k < a + 5 && lo > 0; k++) lo = g.hr[k] == null ? 0 : Math.min(lo, g.hr[k]!)
    if (lo > 0 && (peakHr == null || lo > peakHr)) peakHr = lo
  }

  return {
    best,
    bestHr20: bestHrWindow(1200),
    bestHr60: bestHrWindow(3600),
    steadyWindows: windows.map((w) => ({ watts: round1(w.watts), hr: round1(w.hr) })),
    decoupling,
    peakHr
  }
}

/** Least squares HR = a + b·W. Needs ≥ 8 windows, a ≥ 30 W spread and a positive slope. */
export function fitHrPower(
  windows: Array<{ watts: number; hr: number }>
): { a: number; b: number; r2: number; n: number; minWatts: number; maxWatts: number } | null {
  const n = windows.length
  if (n < 8) return null
  const xs = windows.map((w) => w.watts)
  if (Math.max(...xs) - Math.min(...xs) < 30) return null
  const mx = xs.reduce((s, x) => s + x, 0) / n
  const my = windows.reduce((s, w) => s + w.hr, 0) / n
  let sxy = 0
  let sxx = 0
  let syy = 0
  for (const w of windows) {
    sxy += (w.watts - mx) * (w.hr - my)
    sxx += (w.watts - mx) ** 2
    syy += (w.hr - my) ** 2
  }
  const b = sxy / sxx
  if (!(b > 0)) return null
  const r2 = syy > 0 ? (sxy * sxy) / (sxx * syy) : 1
  return { a: my - b * mx, b, r2, n, minWatts: Math.min(...xs), maxWatts: Math.max(...xs) }
}

export interface ThresholdEvidenceInput {
  now: Date
  tests: PerformancePoint[]
  performances: PerformancePoint[]
  /** onWater: skip the session's mean-max power as performance evidence. */
  sessions: Array<{
    date: string
    workoutId: string
    analysis: RowingSessionAnalysis
    onWater?: boolean
  }>
  /** Summary max HR per workout; ignored for workouts whose session has a stream peakHr. */
  maxHrCandidates: Array<{ date: string; workoutId: string; bpm: number }>
  stored2kSec?: number | null
  /** ISO time the stored 2k was entered explicitly (chat/test); makes it 'test' evidence. */
  stored2kSetAt?: string | null
  manual?: StoredRowingThresholdConfig['manual']
}

const blockOf = (date: string) => Math.floor(new Date(date).getTime() / BLOCK_MS)

/** Highest-value item per 6-week calendar block ("best effort": submaximal days don't drag down). */
function bestPerBlock<T>(items: T[], date: (t: T) => string, value: (t: T) => number): T[] {
  const best = new Map<number, T>()
  for (const it of items) {
    const k = blockOf(date(it))
    const cur = best.get(k)
    if (!cur || value(it) > value(cur)) best.set(k, it)
  }
  return [...best.values()]
}

export function buildThresholdEvidence(input: ThresholdEvidenceInput): ThresholdEvidence[] {
  const { now, sessions, manual } = input
  const ev: ThresholdEvidence[] = []

  // Power: tests + near-maximal performances via 2k-equivalent, fastest per 6-week block.
  const tests = twoKEquivalentWatts(input.tests).map((p) => ({ ...p, kind: 'test' as const }))
  const meanMax = sessions.flatMap((s) =>
    s.onWater
      ? []
      : MEAN_MAX_PERF_SEC.flatMap((d) => {
          const w = s.analysis.best[d]
          return w && w > 0
            ? [
                {
                  watts: w,
                  seconds: d,
                  date: s.date,
                  label: `Best ${d / 60} min ${Math.round(w)} W`,
                  workoutId: s.workoutId
                }
              ]
            : []
        })
  )
  const perfs = [
    ...twoKEquivalentWatts(input.performances).map((p) => ({
      ...p,
      kind: 'performance' as const,
      sigmaPct: p.sigmaPct + 1
    })),
    ...twoKEquivalentWatts(meanMax).map((p) => ({
      ...p,
      kind: 'performance' as const,
      sigmaPct: 6
    }))
  ]
  // Every erg row ≥ 2 km yields a "fastest 2k/5k" segment and every session a 30-min best, so
  // easy UT2 rows would pull LT2 down and keep the estimate looking fresh. Only near-maximal
  // performances count: 2k-equivalent watts ≥ nearMaxShare of the best reference of the
  // last year (tests, saved/entered 2k, performances). Faster than the reference = it IS the
  // reference (breakthrough). Without any recent reference all are kept (fastest per block wins).
  // ponytail: plain max over 365 days (+ the undated stored 2k), no detraining model; an old fast
  // 2k keeps setting the bar.
  const inLastYear = (p: { date: string }) => new Date(p.date).getTime() >= now.getTime() - YEAR_MS
  const refs = [...tests, ...perfs].filter(inLastYear).map((p) => p.twoKWatts)
  if (input.stored2kSec && input.stored2kSec > 0) refs.push(splitToWatts(input.stored2kSec / 4)!)
  const ref = refs.length ? Math.max(...refs) : null
  const nearMax = perfs.filter((p) => ref == null || p.twoKWatts >= nearMaxShare(p.meters) * ref)
  const points = [...tests, ...nearMax]
  // Tests and performances per block separately, so an extrapolated σ6 point can't displace a test.
  const byTwoK = <T extends { date: string; twoKWatts: number }>(xs: T[]) =>
    bestPerBlock(
      xs,
      (p) => p.date,
      (p) => p.twoKWatts
    )
  const blockTests = byTwoK(tests)
  for (const p of [...blockTests, ...byTwoK(nearMax)]) {
    ev.push(
      ...thresholdEvidenceFrom2k(p.twoKSplitSec, {
        kind: p.kind,
        sigmaPct: p.sigmaPct,
        date: p.date,
        label: p.label,
        ...(p.workoutId ? { workoutId: p.workoutId } : {})
      })
    )
  }
  // An explicitly entered 2k is its own evidence (outside the per-block best, so a slower typed
  // 2k isn't discarded by a faster data point in the same block), unless it is a logged 2k test.
  const entered2k =
    input.stored2kSetAt &&
    input.stored2kSec &&
    input.stored2kSec > 0 &&
    !blockTests.some(
      (t) =>
        Math.abs(t.meters - 2000) < 1 && Math.abs(t.twoKSplitSec * 4 - input.stored2kSec!) <= 0.5
    )
  if (entered2k) {
    const split = input.stored2kSec! / 4
    ev.push(
      ...thresholdEvidenceFrom2k(split, {
        kind: 'test',
        sigmaPct: 2,
        date: input.stored2kSetAt!,
        label: `2k entered ${formatDurationClock(input.stored2kSec!)}`
      })
    )
  } else if (!points.length && input.stored2kSec && input.stored2kSec > 0) {
    const split = input.stored2kSec / 4
    ev.push(
      ...thresholdEvidenceFrom2k(split, {
        kind: 'default_2k',
        sigmaPct: 6,
        date: now.toISOString(),
        label: `Saved 2k ${formatSplit(split)}`
      })
    )
  }

  if (manual) {
    const kind = /lab|lactate|laktat/i.test(manual.note ?? '') ? 'lab' : 'manual'
    const label = manual.note ? `Entered by you: ${manual.note}` : 'Entered by you'
    const targets = [
      ['lt1', manual.lt1Watts],
      ['lt2', manual.lt2Watts],
      ['lt1Hr', manual.lt1Hr],
      ['lt2Hr', manual.lt2Hr],
      ['maxHr', manual.maxHr]
    ] as const
    for (const [target, value] of targets)
      if (value && value > 0)
        ev.push({ kind, target, value, sigmaPct: 1.5, date: manual.date, label })
  }

  // Pass 1: provisional power thresholds.
  const provisional = resolveThresholds(ev, now)
  const lt1 = provisional.lt1Watts
  const lt2 = provisional.lt2Watts

  // Aerobic decoupling (weak evidence, LT1 only).
  if (lt1 != null) {
    for (const s of sessions) {
      const d = s.analysis.decoupling
      if (!d || d.minutes < MIN_DECOUPLING_MIN) continue
      const label = `Steady ${Math.round(d.minutes)}-min row, HR drift ${Math.round(d.pct)}%`
      if ((d.pct <= 5 && d.watts > lt1) || (d.pct >= 10 && d.watts < lt1))
        ev.push({
          kind: 'decoupling',
          target: 'lt1',
          value: d.watts,
          sigmaPct: 8,
          date: s.date,
          label,
          workoutId: s.workoutId
        })
    }
  }

  // LTHR from hard 60-min / 20-min HR blocks, highest per block. A block counts when it is
  // near-maximal for its duration (work power, rests excluded, ≥ 0.9/0.95 of the athlete's best
  // 60/20-min power of the last year) AND that work power is ≥ 0.8/0.85 of LT2. The old gate (rest-inclusive power ≥ 0.9/0.95·LT2) dropped every interval session
  // (a 5×10′/2′r averages ~0.9 of its work power) and all evidence vanished whenever LT2 rose.
  // The LT2 floor keeps an athlete who never rows hard from turning a moderate row into LTHR.
  if (lt2 != null) {
    const yearSessions = sessions.filter(
      (s) => new Date(s.date).getTime() >= now.getTime() - YEAR_MS
    )
    const ownBest = (d: number) => Math.max(0, ...yearSessions.map((s) => s.analysis.best[d] ?? 0))
    const best20 = ownBest(1200)
    const best60 = ownBest(3600)
    const hard = (h: HrWindow | null, best: number, share: number, floor: number): h is HrWindow =>
      !!h && best > 0 && h.workWatts >= share * best && h.workWatts >= floor * lt2
    const lthr = sessions.flatMap((s) => {
      const { bestHr60: h60, bestHr20: h20 } = s.analysis
      const out: ThresholdEvidence[] = []
      const base = {
        kind: 'lthr' as const,
        target: 'lt2Hr' as const,
        date: s.date,
        workoutId: s.workoutId
      }
      if (hard(h60, best60, 0.9, 0.8))
        out.push({
          ...base,
          value: h60.hr,
          sigmaPct: 4,
          label: `Hard 60 min at ${Math.round(h60.workWatts)} W, avg HR ${Math.round(h60.hr)}`
        })
      if (hard(h20, best20, 0.95, 0.85))
        out.push({
          ...base,
          value: 0.95 * h20.hr,
          sigmaPct: 5,
          label: `Hard 20 min at ${Math.round(h20.workWatts)} W, avg HR ${Math.round(h20.hr)}`
        })
      return out
    })
    ev.push(
      ...bestPerBlock(
        lthr,
        (e) => e.date,
        (e) => e.value
      )
    )
  }

  // HR–power fit over the last 42 days of steady blocks. Only read inside the fitted watt range
  // (±5%): beyond it HR flattens towards max and a straight line overshoots.
  const since42 = now.getTime() - BLOCK_MS
  const recent = sessions.filter(
    (s) => new Date(s.date).getTime() >= since42 && s.analysis.steadyWindows.length
  )
  const fit = fitHrPower(recent.flatMap((s) => s.analysis.steadyWindows))
  if (fit && fit.r2 >= 0.6 && lt1 != null && lt2 != null) {
    const date = recent
      .map((s) => s.date)
      .sort()
      .at(-1)!
    const base = {
      kind: 'hr_power' as const,
      sigmaPct: fit.r2 >= 0.8 ? 3 : 5,
      date,
      label: `HR/power fit from ${fit.n} steady blocks (${Math.round(fit.minWatts)}–${Math.round(fit.maxWatts)} W)`
    }
    const inFit = (w: number) => w >= 0.95 * fit.minWatts && w <= 1.05 * fit.maxWatts
    if (inFit(lt1)) ev.push({ ...base, target: 'lt1Hr', value: fit.a + fit.b * lt1 })
    if (inFit(lt2)) ev.push({ ...base, target: 'lt2Hr', value: fit.a + fit.b * lt2 })
  }

  // Max HR, last 365 days. Stream peaks (5-s sustained, cleaned) are preferred; a summary maxHr
  // only counts for workouts without an HR stream. Copies of one session (Strava + Garmin: same
  // day, ±1 bpm) count once so they can't confirm each other.
  type Peak = { date: string; workoutId: string; bpm: number; stream: boolean }
  const streamPeaks: Peak[] = sessions
    .filter((s) => s.analysis.peakHr != null)
    .map((s) => ({ date: s.date, workoutId: s.workoutId, bpm: s.analysis.peakHr!, stream: true }))
  const streamIds = new Set(streamPeaks.map((p) => p.workoutId))
  const sinceYear = now.getTime() - YEAR_MS
  // A peak below measured LTHR + 5 is submaximal, not max HR (resolveThresholds would otherwise
  // cap LT2 HR at 95% of it).
  const measuredLt2Hr = resolveThresholds(
    ev.filter((e) => e.target === 'lt2Hr'),
    now
  ).lt2Hr
  const byWorkout = new Map<string, Peak>()
  for (const c of [
    ...streamPeaks,
    ...input.maxHrCandidates
      .filter((c) => !streamIds.has(c.workoutId))
      .map((c) => ({ ...c, stream: false }))
  ]) {
    if (c.bpm < 100 || c.bpm > 230 || new Date(c.date).getTime() < sinceYear) continue
    if (measuredLt2Hr != null && c.bpm < measuredLt2Hr + 5) continue
    const cur = byWorkout.get(c.workoutId)
    if (!cur || c.bpm > cur.bpm) byWorkout.set(c.workoutId, c)
  }
  const sameSession = (a: Peak, b: Peak) =>
    a.date.slice(0, 10) === b.date.slice(0, 10) && Math.abs(a.bpm - b.bpm) <= 1
  const deduped: Peak[] = []
  for (const c of [...byWorkout.values()].sort(
    (a, b) => b.bpm - a.bpm || Number(b.stream) - Number(a.stream)
  ))
    if (!deduped.some((k) => sameSession(k, c))) deduped.push(c)
  // Highest value confirmed (±3 bpm) by another session.
  const confirmedOf = (list: Peak[]) =>
    list.find((c) => list.some((o) => o.workoutId !== c.workoutId && Math.abs(o.bpm - c.bpm) <= 3))
  // With stream data, a summary value may not exceed the highest stream peak by more than 3%, and
  // only a stream peak > 5 bpm above the confirmed value beats it (an easy-day pair 154/153 must
  // not beat a real 189, a summary spike must not beat a confirmed value either).
  // ponytail: summary-only users keep the old rule (any single peak > confirmed + 5 wins).
  const streamTop = deduped.find((c) => c.stream)?.bpm
  const sortedPeaks =
    streamTop == null ? deduped : deduped.filter((c) => c.stream || c.bpm <= 1.03 * streamTop)
  const confirmed = confirmedOf(sortedPeaks)
  const single = sortedPeaks[0]
  const singleMayWin = single?.stream || streamTop == null
  const useConfirmed = confirmed && !(singleMayWin && single!.bpm > confirmed.bpm + 5)
  const top = useConfirmed ? confirmed : single
  if (top)
    ev.push({
      kind: 'max_hr',
      target: 'maxHr',
      value: top.bpm,
      sigmaPct: useConfirmed ? 2 : 6,
      date: top.date,
      label: useConfirmed
        ? `Max HR ${top.bpm} bpm, seen in 2+ sessions`
        : `Max HR ${top.bpm} bpm, single session`,
      workoutId: top.workoutId
    })
  return ev
}
