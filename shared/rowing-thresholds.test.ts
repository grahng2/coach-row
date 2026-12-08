import { describe, expect, it } from 'vitest'
import { rowingHrZones, rowingPowerZonesFromSplit, splitToWatts, wattsToSplit } from './rowing'
import {
  LT1_OF_2K,
  LT2_OF_2K,
  THREE_ZONE_NAMES,
  combineEvidence,
  mergeSixToThree,
  pushThresholdHistory,
  resolveThresholds,
  rowingSixZonesFromThresholds,
  rowingThreeZonesFromThresholds,
  sixToThreeIndex,
  thresholdEvidenceFrom2k,
  thresholdLines,
  twoKEquivalentWatts,
  type ThresholdEvidence
} from './rowing-thresholds'

const now = new Date('2026-12-07T12:00:00Z')
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString()
const ev = (p: Partial<ThresholdEvidence> & Pick<ThresholdEvidence, 'target' | 'value'>) =>
  ({ kind: 'test', sigmaPct: 2, date: daysAgo(5), label: '2k test', ...p }) as ThresholdEvidence
const twoK = (split: number, days = 5) =>
  thresholdEvidenceFrom2k(split, {
    kind: 'test',
    sigmaPct: 2,
    date: daysAgo(days),
    label: '2k test'
  })

describe('rowing thresholds', () => {
  it('reference ratios at 2k 6:28', () => {
    expect(LT1_OF_2K).toBeCloseTo(0.667, 3)
    expect(LT2_OF_2K).toBeCloseTo(0.766, 3)
  })

  it('regression: 2k 6:28 + max HR 197 reproduces the current tables', () => {
    const th = resolveThresholds(
      [...twoK(97), ev({ kind: 'max_hr', target: 'maxHr', value: 197, label: 'max HR' })],
      now
    )
    expect(th.hrEstimated).toBe(true)
    const z = rowingSixZonesFromThresholds(th)
    expect(z.powerZones).toEqual(rowingPowerZonesFromSplit(97))
    expect(z.hrZones).toEqual(rowingHrZones(197))
  })

  it('reproduces 2k defaults for other 2k times and HR edges from measured legacy LTs', () => {
    for (const split of [88, 105, 120]) {
      const z = rowingSixZonesFromThresholds(resolveThresholds(twoK(split), now))
      expect(z.powerZones).toEqual(rowingPowerZonesFromSplit(split))
    }
    const th = resolveThresholds(
      [
        ev({ target: 'lt1Hr', value: 150 }),
        ev({ target: 'lt2Hr', value: 160 }),
        ev({ target: 'maxHr', value: 200 })
      ],
      now
    )
    expect(th.hrEstimated).toBe(false)
    expect(rowingSixZonesFromThresholds(th).hrZones).toEqual(rowingHrZones(200))
  })

  it('three-zone boundaries equal LT1/LT2', () => {
    const th = resolveThresholds(
      [
        ev({ target: 'lt1', value: 230 }),
        ev({ target: 'lt2', value: 275 }),
        ev({ target: 'lt1Hr', value: 145 }),
        ev({ target: 'lt2Hr', value: 165 }),
        ev({ target: 'maxHr', value: 195 })
      ],
      now
    )
    const z = rowingThreeZonesFromThresholds(th)
    expect(z.powerZones!.map((x) => x.name)).toEqual([...THREE_ZONE_NAMES])
    expect(z.powerZones).toEqual([
      { name: THREE_ZONE_NAMES[0], min: 0, max: 230 },
      { name: THREE_ZONE_NAMES[1], min: 231, max: 275 },
      { name: THREE_ZONE_NAMES[2], min: 276, max: 2000 }
    ])
    expect(z.hrZones![0]!.max).toBe(145)
    expect(z.hrZones![1]).toMatchObject({ min: 146, max: 165 })
    expect(z.hrZones![2]).toMatchObject({ min: 166, max: 195 })
  })

  it('maps six bands to three for time in zone', () => {
    expect([0, 1, 2, 3, 4, 5].map(sixToThreeIndex)).toEqual([0, 0, 1, 2, 2, 2])
    expect(mergeSixToThree([10, 20, 30, 40, 50, 60])).toEqual([30, 30, 150])
  })

  it('combineEvidence weights recent and low-sigma evidence more', () => {
    const recent = combineEvidence(
      [
        ev({ target: 'lt2', value: 300, date: daysAgo(0) }),
        ev({ target: 'lt2', value: 260, date: daysAgo(120) })
      ],
      now
    ).lt2!
    expect(recent.value).toBeGreaterThan(290)
    expect(recent.shares[0]!.weight).toBeCloseTo(0.8, 2) // 1 vs 0.25 recency
    const precise = combineEvidence(
      [
        ev({ target: 'lt2', value: 300, sigmaPct: 2 }),
        ev({ target: 'lt2', value: 260, sigmaPct: 6 })
      ],
      now
    ).lt2!
    expect(precise.value).toBeCloseTo(296, 0)
    // 300 vs 260 disagree: σ is the weighted spread (~4%), not 1/sqrt(Σw) (< 2%).
    expect(precise.sigmaPct).toBeGreaterThan(3.5)
    const agree = combineEvidence(
      [
        ev({ target: 'lt2', value: 300, sigmaPct: 2 }),
        ev({ target: 'lt2', value: 301, sigmaPct: 6 })
      ],
      now
    ).lt2!
    expect(agree.sigmaPct).toBeLessThan(2)
    // manual is not decayed for 180 days
    const manual = combineEvidence(
      [
        ev({ kind: 'manual', target: 'lt2', value: 300, date: daysAgo(150) }),
        ev({ target: 'lt2', value: 260, date: daysAgo(150) })
      ],
      now
    ).lt2!
    expect(manual.value).toBeGreaterThan(290)
  })

  it('clamps the LT1/LT2 ratio and derives a missing LT1', () => {
    const clamped = resolveThresholds(
      [ev({ target: 'lt1', value: 290, sigmaPct: 6 }), ev({ target: 'lt2', value: 300 })],
      now
    )
    expect(clamped.lt2Watts).toBe(300)
    expect(clamped.lt1Watts! / clamped.lt2Watts!).toBeCloseTo(0.92, 5)

    const derived = resolveThresholds([ev({ target: 'lt2', value: splitToWatts(106)! })], now)
    expect(wattsToSplit(derived.lt1Watts!)).toBeCloseTo(111, 5)
    expect(derived.sources.every((s) => s.target === 'lt2')).toBe(true)
  })

  it('keeps HR thresholds ordered below max HR', () => {
    const th = resolveThresholds(
      [
        ev({ target: 'lt1Hr', value: 190 }),
        ev({ target: 'lt2Hr', value: 192 }),
        ev({ target: 'maxHr', value: 195 })
      ],
      now
    )
    expect(th.lt2Hr).toBeCloseTo(185.25)
    expect(th.lt1Hr!).toBeLessThan(th.lt2Hr!)
  })

  it('flags a fired 95%-of-max-HR cap: halves HR confidence and asks for a max effort', () => {
    const hr = [ev({ kind: 'hr_power', target: 'lt2Hr', value: 182, sigmaPct: 3 })]
    const ok = resolveThresholds(
      [...twoK(97), ...hr, ev({ kind: 'max_hr', target: 'maxHr', value: 200, sigmaPct: 2 })],
      now
    )
    expect(ok.hrConfidence).toBeCloseTo(0.7, 1)
    expect(ok.staleReason).toBeUndefined()
    const capped = resolveThresholds(
      [...twoK(97), ...hr, ev({ kind: 'max_hr', target: 'maxHr', value: 189, sigmaPct: 6 })],
      now
    )
    expect(capped.lt2Hr).toBeCloseTo(179.55)
    expect(capped.hrConfidence).toBeCloseTo(ok.hrConfidence! / 2, 5)
    expect(capped.confidence).toBeLessThan(ok.confidence)
    expect(capped.stale).toBe(true)
    expect(capped.staleReason).toMatch(
      /Max HR \(189 bpm\) is probably underestimated – log a max effort/
    )
  })

  it('flags LT2 HR > 93% of max HR without capping it (max HR likely underestimated)', () => {
    const hr = [ev({ kind: 'hr_power', target: 'lt2Hr', value: 178, sigmaPct: 3 })]
    const ok = resolveThresholds(
      [...twoK(97), ...hr, ev({ kind: 'max_hr', target: 'maxHr', value: 200, sigmaPct: 2 })],
      now
    )
    const high = resolveThresholds(
      [...twoK(97), ...hr, ev({ kind: 'max_hr', target: 'maxHr', value: 189, sigmaPct: 6 })],
      now
    )
    expect(high.lt2Hr).toBeCloseTo(178)
    expect(high.hrConfidence).toBeCloseTo(ok.hrConfidence! / 2, 5)
    expect(high.hrConfidence!).toBeLessThan(0.5)
    expect(high.staleReason).toMatch(/Max HR \(189 bpm\) is probably underestimated/)
    for (const z of rowingSixZonesFromThresholds(high).hrZones!)
      expect(z.max - z.min).toBeGreaterThanOrEqual(1)
  })

  it('marks old or uncertain thresholds stale', () => {
    expect(resolveThresholds(twoK(97, 5), now).stale).toBe(false)
    const old = resolveThresholds(twoK(97, 60), now)
    expect(old.stale).toBe(true)
    expect(old.staleReason).toMatch(/60 days old/)
    const weak = resolveThresholds(
      [ev({ kind: 'hr_power', target: 'lt1', value: 230, sigmaPct: 9 })],
      now
    )
    expect(weak.stale).toBe(true)
    expect(weak.staleReason).toMatch(/No test/)
    const lowConf = resolveThresholds(
      [ev({ kind: 'performance', target: 'lt2', value: 280, sigmaPct: 9 })],
      now
    )
    expect(lowConf.staleReason).toMatch(/Low confidence/)
  })

  it('disagreeing evidence lowers confidence', () => {
    const agree = resolveThresholds([...twoK(97), ...twoK(97.2)], now)
    const conflict = resolveThresholds([...twoK(97), ...twoK(103)], now)
    expect(conflict.confidence).toBeLessThan(agree.confidence - 0.2)
  })

  it("Paul's-law athlete (2k 6:28): 1k/5k/6k/30-min/60-min agree within ±1.5 s", () => {
    const splitAt = (m: number) => 97 + 5 * Math.log2(m / 2000)
    // timed pieces: find metres covered (fixed point of m = t/split(m)*500)
    const metersIn = (sec: number) => {
      let m = 8000
      for (let i = 0; i < 50; i++) m = (sec / splitAt(m)) * 500
      return m
    }
    const pts = twoKEquivalentWatts([
      { meters: 1000, seconds: (1000 / 500) * splitAt(1000), date: daysAgo(3), label: '1k' },
      { meters: 5000, splitSec: splitAt(5000), date: daysAgo(3), label: '5k' },
      { meters: 6000, watts: splitToWatts(splitAt(6000))!, date: daysAgo(3), label: '6k' },
      { seconds: 1800, splitSec: splitAt(metersIn(1800)), date: daysAgo(3), label: '30 min' },
      { seconds: 3600, splitSec: splitAt(metersIn(3600)), date: daysAgo(3), label: '60 min' },
      { meters: 2000, splitSec: 97, date: daysAgo(3), label: '2k' }
    ])
    expect(pts).toHaveLength(6)
    for (const p of pts) expect(Math.abs(p.twoKSplitSec - 97)).toBeLessThanOrEqual(1.5)
    expect(pts.map((p) => p.sigmaPct)).toEqual([4, 4, 4, 7, 7, 2])
  })

  it('formats prompt lines and caps history', () => {
    const th = resolveThresholds(
      [...twoK(97), ev({ kind: 'max_hr', target: 'maxHr', value: 197, label: 'max HR' })],
      now
    )
    const six = thresholdLines(th, 'six')
    expect(six[0]).toMatch(/^LT1 \(aerobic threshold\): 1:51\.0 \/500m · 256 W · HR 148 bpm/)
    expect(six[0]).toMatch(/from: 2k test 2026-12-02/)
    expect(six).toContain('UT2: 1:51.0–1:58.0 /500m · 213–256 W · 18–20 spm · HR 129–148 bpm')
    const three = thresholdLines(th, 'three')
    expect(three.at(-3)).toBe(
      'Z1 · below LT1: slower than 1:50.8 /500m · under 257 W · ≤20 spm · HR under 149 bpm'
    )
    expect(three.at(-1)).toMatch(
      /^Z3 · LT2\+: faster than 1:46\.0 \/500m · over 294 W · 24\+ spm · HR 159\+ bpm$/
    )

    let cfg = { model: 'three' as const, current: th }
    for (let i = 0; i < 35; i++) cfg = pushThresholdHistory(cfg, th, `r${i}`) as typeof cfg
    expect((cfg as any).history).toHaveLength(30)
    expect((cfg as any).history.at(-1).reason).toBe('r34')
  })
})
