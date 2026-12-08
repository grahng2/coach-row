/**
 * Normalized HR (NHR): the constant HR that would give the same Banister TRIMP
 * as the session. Each sample's HR reserve fraction h is weighted with
 * w(h) = h·e^(k·h) (k = 1.92 male, 1.67 female); NHR solves w(h*) = mean w.
 * Because w is convex, NHR ≥ average HR (Jensen), ≈ average for steady efforts,
 * and rests/warm-up don't drag it down the way they drag down average HR.
 * HR max = max(valid opts.maxHr, highest 5-sample sustained peak), so one artifact spike can't set it.
 * h is not clamped to [0,1] (only to [-0.45, 1.5], where w is convex and increasing for k ∈ {1.67,1.92}),
 * so samples above max or below rest are weighted consistently and the Jensen bound holds.
 * Needs ≥ 300 s of valid HR time (dt capped at clamp(3 × median dt, 5, 30) s); no coverage ratio, since interval streams
 * (Concept2) often have no samples during rests.
 * Does not deconvolve HR lag or remove cardiac drift.
 * Refs: https://raw.githubusercontent.com/GoldenCheetah/GoldenCheetah/master/src/Metrics/TRIMPPoints.cpp
 *       https://www.trainerroad.com/forum/t/why-no-normalized-hr/82563
 */
export function calculateNormalizedHr(
  heartrate: Array<number | null | undefined>,
  time: Array<number | null | undefined> | null | undefined,
  opts: { maxHr?: number | null; restingHr?: number | null; sex?: string | null } = {}
): number | null {
  const n = heartrate?.length ?? 0
  if (!n) return null
  const useTime = !!time && time.length === n
  // Raw step dt (non-finite → 1 s), capped at clamp(3 × median positive dt, 5, 30) s:
  // smart-recording streams (~20 s/sample) keep their time, rest gaps (≥ 60 s) stay capped.
  const raw: number[] = []
  for (let i = 0; i < n; i++) {
    const d = !useTime ? 1 : i < n - 1 ? Number(time![i + 1]) - Number(time![i]) : (raw[i - 1] ?? 1)
    raw.push(Number.isFinite(d) ? Math.max(0, d) : 1)
  }
  const pos = raw.filter((d) => d > 0).sort((a, b) => a - b)
  const cap = Math.min(30, Math.max(5, 3 * (pos[Math.floor(pos.length / 2)] ?? 1)))
  const dts = raw.map((d) => Math.min(cap, d))

  const valid: { hr: number; dt: number }[] = []
  let validTime = 0
  for (let i = 0; i < n; i++) {
    const hr = heartrate[i]
    if (typeof hr !== 'number' || !Number.isFinite(hr) || hr < 35 || hr > 230) continue
    valid.push({ hr, dt: dts[i]! })
    validTime += dts[i]!
  }
  if (validTime < 300) return null

  const rest =
    opts.restingHr != null && opts.restingHr >= 30 && opts.restingHr <= 100 ? opts.restingHr : 60
  // Sustained peak: highest min HR over 5 consecutive valid samples (ignores single spikes).
  let peak = 0
  for (let i = 0; i + 5 <= valid.length; i++) {
    peak = Math.max(peak, Math.min(...valid.slice(i, i + 5).map((v) => v.hr)))
  }
  const maxHr = Math.max(
    opts.maxHr != null && opts.maxHr >= 100 && opts.maxHr <= 230 ? opts.maxHr : 0,
    peak
  )
  if (maxHr <= rest + 20) return null

  const k = /^f/i.test(opts.sex ?? '') ? 1.67 : 1.92
  const w = (h: number) => h * Math.exp(k * h)
  let wSum = 0
  for (const s of valid)
    wSum += w(Math.min(1.5, Math.max(-0.45, (s.hr - rest) / (maxHr - rest)))) * s.dt
  const target = wSum / validTime
  let lo = -0.45
  let hi = 1.5
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2
    if (w(mid) < target) lo = mid
    else hi = mid
  }
  return Math.round(rest + ((lo + hi) / 2) * (maxHr - rest))
}
