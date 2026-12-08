import { describe, expect, it } from 'vitest'
import {
  analyzeRowingSession,
  buildThresholdEvidence,
  cleanRowingStream,
  fitHrPower,
  gapAwareMeanMax,
  type RowingSessionAnalysis
} from '../../../../server/utils/rowing-stream-analysis'
import { lt2WattsFrom2kSplit, resolveThresholds } from '../../../../shared/rowing-thresholds'
import { splitToWatts } from '../../../../shared/rowing'

type Piece = { sec: number; watts: number; hr?: (t: number) => number; restAfter?: number }

/** Per-stroke stream (strokes 2/3 s apart), rests as time gaps without samples. */
function strokes(pieces: Piece[], cadence = 20) {
  const s = {
    time: [] as number[],
    watts: [] as number[],
    heartrate: [] as number[],
    cadence: [] as number[]
  }
  let t = 0
  for (const p of pieces) {
    const start = t
    let k = 0
    while (t - start < p.sec) {
      s.time.push(t)
      s.watts.push(p.watts)
      s.heartrate.push(p.hr ? p.hr(t - start) : 150)
      s.cadence.push(cadence)
      t += k++ % 2 ? 3 : 2
    }
    t += p.restAfter ?? 0
  }
  return s
}

const noData = {
  now: new Date('2026-12-07T12:00:00Z'),
  tests: [],
  performances: [],
  sessions: [],
  maxHrCandidates: []
}
const session = (date: string, workoutId: string, a: Partial<RowingSessionAnalysis>) => ({
  date,
  workoutId,
  analysis: {
    best: {},
    bestHr20: null,
    bestHr60: null,
    steadyWindows: [],
    decoupling: null,
    peakHr: null,
    ...a
  }
})

describe('rowing stream analysis', () => {
  it('3×20′/2′r per-stroke session does not give a 60-min best at work power', () => {
    const s = strokes([
      { sec: 1200, watts: 250, restAfter: 120 },
      { sec: 1200, watts: 250, restAfter: 120 },
      { sec: 1200, watts: 250 }
    ])
    const best = gapAwareMeanMax(s.time, s.watts, [1200, 3600])
    expect(best[1200]).toBeGreaterThan(245)
    expect(best[3600]!).toBeLessThan(240)
    expect(analyzeRowingSession(s).best[3600]!).toBeLessThan(240)
  })

  it('drops power spikes and out-of-range HR', () => {
    const s = strokes([{ sec: 300, watts: 200 }])
    s.watts[10] = 25000
    s.heartrate[20] = 250
    const c = cleanRowingStream(s)
    expect(c.watts![10]).toBeNull()
    expect(c.heartrate![20]).toBeNull()
    expect(gapAwareMeanMax(s.time, s.watts, [60])[60]!).toBeLessThan(201)
  })

  it('nulls HR on cadence lock > 60 s', () => {
    const s = strokes([{ sec: 300, watts: 200, hr: (t) => (t >= 100 && t < 200 ? 40 : 150) }])
    const c = cleanRowingStream(s)
    const locked = s.time.map((t, i) => (t >= 100 && t < 200 ? c.heartrate![i] : 0))
    expect(locked.every((h) => h === null || h === 0)).toBe(true)
    expect(c.heartrate![0]).toBe(150)
  })

  it('computes decoupling on a long steady row with HR drift', () => {
    const s = strokes([{ sec: 3600, watts: 200, hr: (t) => 130 + (10 * t) / 3600 }])
    const a = analyzeRowingSession(s)
    expect(a.decoupling).not.toBeNull()
    expect(a.decoupling!.minutes).toBeGreaterThanOrEqual(40)
    expect(a.decoupling!.pct).toBeGreaterThan(2)
    expect(a.decoupling!.pct).toBeLessThan(6)
    expect(a.peakHr).toBeGreaterThan(139)
  })

  it('fits a linear HR–power relation', () => {
    const w = Array.from({ length: 10 }, (_, i) => ({
      watts: 150 + i * 10,
      hr: 60 + 0.4 * (150 + i * 10)
    }))
    const fit = fitHrPower(w)!
    expect(fit.b).toBeCloseTo(0.4, 5)
    expect(fit.a).toBeCloseTo(60, 5)
    expect(fit.r2).toBeCloseTo(1, 5)
    expect(fitHrPower(w.slice(0, 7))).toBeNull()
  })

  it('builds evidence that resolves to LT2 from the 2k and LT2 HR from the HR–power fit', () => {
    const now = new Date('2026-12-07T12:00:00Z')
    // Blocks up to ~LT2 power (the fit is only read inside its range).
    const sessions = [190, 215, 240, 265, 290].map((watts, i) => ({
      date: `2026-11-${String(20 + i).padStart(2, '0')}`,
      workoutId: `w${i}`,
      analysis: analyzeRowingSession(strokes([{ sec: 3000, watts, hr: () => 60 + 0.4 * watts }]))
    }))
    const ev = buildThresholdEvidence({
      now,
      tests: [{ meters: 2000, seconds: 388, date: '2026-11-02', label: '2k test 6:28.0' }],
      performances: [],
      sessions,
      maxHrCandidates: [
        { date: '2026-10-01', workoutId: 'a', bpm: 194 },
        { date: '2026-10-15', workoutId: 'b', bpm: 195 }
      ]
    })
    const th = resolveThresholds(ev, now)
    const lt2 = splitToWatts(97 + 9)!
    expect(Math.abs(th.lt2Watts! / lt2 - 1)).toBeLessThan(0.03)
    expect(Math.abs(th.lt2Hr! - (60 + 0.4 * th.lt2Watts!))).toBeLessThan(3)
    expect(th.hrEstimated).toBe(false)
    expect(ev.some((e) => e.kind === 'max_hr' && e.value === 195)).toBe(true)
  })

  it('keeps the highest max HR when a confirmed pair sits below measured LTHR + 5', () => {
    const now = new Date('2026-12-07T12:00:00Z')
    const ev = buildThresholdEvidence({
      now,
      tests: [],
      performances: [],
      sessions: [],
      maxHrCandidates: [189, 177, 154, 153, 144].map((bpm, i) => ({
        date: '2026-12-0' + (i + 1),
        workoutId: `m${i}`,
        bpm
      })),
      manual: { lt2Hr: 165, date: '2026-12-01' }
    })
    const th = resolveThresholds(ev, now)
    expect(th.maxHr).toBe(189)
    // Without measured LTHR a confirmed pair still wins (unchanged behaviour).
    const noLthr = buildThresholdEvidence({
      now,
      tests: [],
      performances: [],
      sessions: [],
      maxHrCandidates: [
        { date: '2026-12-01', workoutId: 'a', bpm: 189 },
        { date: '2026-12-02', workoutId: 'b', bpm: 187 },
        { date: '2026-12-03', workoutId: 'c', bpm: 193 }
      ]
    })
    expect(noLthr.find((e) => e.kind === 'max_hr')?.value).toBe(189)
  })

  it('prefers a single peak > 5 bpm above a confirmed pair (no measured LTHR)', () => {
    const ev = buildThresholdEvidence({
      now: new Date('2026-12-07T12:00:00Z'),
      tests: [],
      performances: [],
      sessions: [],
      maxHrCandidates: [189, 154, 153].map((bpm, i) => ({
        date: '2026-12-0' + (i + 1),
        workoutId: `m${i}`,
        bpm
      }))
    })
    const max = ev.find((e) => e.kind === 'max_hr')!
    expect(max.value).toBe(189)
    expect(max.sigmaPct).toBe(6)
    expect(max.label).toMatch(/single session/)
    // Same with stream peaks.
    const streamEv = buildThresholdEvidence({
      ...noData,
      sessions: [189, 154, 153].map((bpm, i) =>
        session(`2026-12-0${i + 1}`, `s${i}`, { peakHr: bpm })
      )
    })
    expect(streamEv.find((e) => e.kind === 'max_hr')?.value).toBe(189)
  })

  it('ignores a summary max HR spike when stream peaks are ≈189', () => {
    const ev = buildThresholdEvidence({
      ...noData,
      sessions: [
        session('2026-12-01', 'a', { peakHr: 189 }),
        session('2026-12-03', 'b', { peakHr: 188 }),
        session('2026-12-05', 'c', { peakHr: 160 })
      ],
      // 'c' has a stream, so its summary 215 is ignored; 'd' (no stream) is > 3% above 189.
      maxHrCandidates: [
        { date: '2026-12-05', workoutId: 'c', bpm: 215 },
        { date: '2026-12-06', workoutId: 'd', bpm: 214 }
      ]
    })
    const max = ev.find((e) => e.kind === 'max_hr')!
    expect(max.value).toBe(189)
    expect(max.sigmaPct).toBe(2)
  })

  it('a duplicate copy of one session does not confirm its max HR', () => {
    const ev = buildThresholdEvidence({
      ...noData,
      sessions: [
        session('2026-12-01T08:00:00Z', 'strava', { peakHr: 192 }),
        session('2026-12-01T08:00:05Z', 'garmin', { peakHr: 191 })
      ]
    })
    const max = ev.find((e) => e.kind === 'max_hr')!
    expect(max.value).toBe(192)
    expect(max.label).toMatch(/single session/)
  })

  describe('near-maximal performances', () => {
    const now = noData.now
    const test628 = { meters: 2000, seconds: 388, date: '2026-09-20', label: '2k test 6:28.0' }
    const lt2Of = (ev: ReturnType<typeof buildThresholdEvidence>) =>
      resolveThresholds(ev, now).lt2Watts!
    const base = lt2Of(buildThresholdEvidence({ ...noData, tests: [test628] }))
    // A piece at 2k split + offset (s/500m).
    const piece = (meters: number, offset: number, date: string) => ({
      meters,
      seconds: (meters / 500) * (97 + offset),
      date,
      label: `${meters} m`
    })
    const flatBest = (offset: number) => {
      const w = splitToWatts(97 + offset)!
      return { 1200: w, 1800: w, 3600: w }
    }

    it('UT2-only blocks after a 6:28 test do not lower LT2 or keep it fresh', () => {
      const ut2 = [
        piece(2000, 16, '2026-10-20'),
        piece(6000, 17, '2026-10-21'),
        piece(10000, 16, '2026-11-10'),
        piece(15000, 18, '2026-11-25'),
        piece(5000, 16, '2026-12-05')
      ]
      // Long UT2 rows as session mean-max too (20/30/60 min at +16..+18).
      const sessions = [17, 18, 18].map((off, i) =>
        session(`2026-11-${20 + i}`, `u${i}`, { best: flatBest(off) })
      )
      const ev = buildThresholdEvidence({
        ...noData,
        tests: [test628],
        performances: ut2,
        sessions
      })
      expect(ev.some((e) => e.kind === 'performance')).toBe(false)
      expect(Math.abs(lt2Of(ev) / base - 1)).toBeLessThan(0.01)
      expect(resolveThresholds(ev, now).stale).toBe(true) // the test is 78 days old
    })

    it('a breakthrough performance raises LT2', () => {
      // 6k at 2k-equivalent ~1:35 (Paul's law: 6k ≈ 2k + 7.9 s).
      const ev = buildThresholdEvidence({
        ...noData,
        tests: [test628],
        performances: [piece(6000, 5.9, '2026-12-01')]
      })
      expect(ev.some((e) => e.kind === 'performance')).toBe(true)
      expect(lt2Of(ev)).toBeGreaterThan(base * 1.01)
    })

    it('a near-max 30-min mean-max counts, a UT2 one does not', () => {
      // Paul's law: 30 min max ≈ 2k + 10 s.
      const hard = session('2026-12-02', 'hard', { best: { 1800: splitToWatts(97 + 10.5)! } })
      const easy = session('2026-12-03', 'easy', { best: { 1800: splitToWatts(97 + 15)! } })
      const ev = buildThresholdEvidence({ ...noData, tests: [test628], sessions: [hard, easy] })
      const perf = ev.filter((e) => e.kind === 'performance')
      expect(perf.map((e) => e.workoutId)).toEqual(['hard', 'hard'])
      expect(perf[0]!.sigmaPct).toBe(6)
      expect(perf[0]!.label).toMatch(/Best 30 min/)
      expect(Math.abs(lt2Of(ev) / base - 1)).toBeLessThan(0.02)
      // On-water sessions don't count.
      const water = buildThresholdEvidence({
        ...noData,
        tests: [test628],
        sessions: [{ ...hard, onWater: true }]
      })
      expect(water.some((e) => e.kind === 'performance')).toBe(false)
    })

    it('does not double-count an entered 2k equal to a logged test', () => {
      const ev = buildThresholdEvidence({
        ...noData,
        tests: [test628],
        stored2kSec: 388.3,
        stored2kSetAt: '2026-09-20T10:00:00Z'
      })
      expect(ev.filter((e) => e.target === 'lt2' && e.kind === 'test')).toHaveLength(1)
      // A slower re-test in the same block is dropped per block, so the entered 2k still counts.
      const retest = { meters: 2000, seconds: 400, date: '2026-12-05', label: '2k test 6:40.0' }
      const ev2 = buildThresholdEvidence({
        ...noData,
        tests: [{ ...test628, date: '2026-12-04' }, retest],
        stored2kSec: 400,
        stored2kSetAt: '2026-12-05T10:00:00Z'
      })
      expect(ev2.some((e) => e.label === '2k entered 6:40.0')).toBe(true)
    })
  })

  it('adds an entered 2k as its own test evidence beside faster data in the same block', () => {
    const now = new Date('2026-12-07T12:00:00Z')
    const base = {
      now,
      tests: [
        { meters: 2000, seconds: 388, date: '2026-12-01T00:00:00Z', label: '2k test 6:28.0' }
      ],
      performances: [],
      sessions: [],
      maxHrCandidates: [],
      stored2kSec: 400
    }
    const ev = buildThresholdEvidence({ ...base, stored2kSetAt: '2026-12-06T00:00:00Z' })
    const entered = ev.filter((e) => e.label === '2k entered 6:40.0')
    expect(entered.map((e) => [e.kind, e.target, e.sigmaPct, e.date])).toEqual([
      ['test', 'lt1', 2, '2026-12-06T00:00:00Z'],
      ['test', 'lt2', 2, '2026-12-06T00:00:00Z']
    ])
    expect(ev.filter((e) => e.target === 'lt2' && e.kind === 'test')).toHaveLength(2)
    const lt2 = resolveThresholds(ev, now).lt2Watts!
    expect(lt2).toBeGreaterThan(lt2WattsFrom2kSplit(100))
    expect(lt2).toBeLessThan(lt2WattsFrom2kSplit(97))
    // Without rowing2kSetAt a saved 2k is ignored when tests exist (default_2k only as fallback).
    expect(buildThresholdEvidence(base).some((e) => /entered|Saved/.test(e.label))).toBe(false)
    const fallback = buildThresholdEvidence({ ...base, tests: [] })
    expect(fallback.filter((e) => e.kind === 'default_2k')).toHaveLength(2)
  })

  it('drops max HR when every peak is below measured LTHR + 5', () => {
    const now = new Date('2026-12-07T12:00:00Z')
    const ev = buildThresholdEvidence({
      now,
      tests: [],
      performances: [],
      sessions: [],
      maxHrCandidates: [{ date: '2026-12-01', workoutId: 'a', bpm: 160 }],
      manual: { lt2Hr: 165, date: '2026-12-01' }
    })
    expect(ev.some((e) => e.kind === 'max_hr')).toBe(false)
  })

  describe('HR threshold evidence (2026-12-07 fixes)', () => {
    const now = new Date('2026-12-07T12:00:00Z')
    // 2k 6:00 (split 90) → LT2 ≈ 338 W.
    const tests = [{ meters: 2000, seconds: 360, date: '2026-11-20', label: '2k test 6:00.0' }]
    const lt2 = lt2WattsFrom2kSplit(90)

    it('LTHR: a 5×10′ at LT2 counts despite 0 W rest strokes; a moderate 3×20′ does not', () => {
      // Concept2 logs rests as 0 W strokes, not gaps: 20-min window power is rest-diluted (~0.9×).
      const rest = { sec: 120, watts: 0, hr: () => 140 }
      const work = {
        sec: 600,
        watts: Math.round(0.98 * lt2),
        hr: (t: number) => 160 + Math.min(20, t / 20)
      }
      const fiveByTen = analyzeRowingSession(
        strokes([work, rest, work, rest, work, rest, work, rest, work])
      )
      expect(fiveByTen.bestHr20!.watts).toBeLessThan(0.95 * lt2) // the old gate rejected it
      expect(fiveByTen.bestHr20!.workWatts).toBeGreaterThan(0.95 * lt2)
      const easy = { sec: 1200, watts: Math.round(0.75 * lt2), hr: () => 160 }
      const threeByTwenty = analyzeRowingSession(strokes([easy, rest, easy, rest, easy]))
      const ev = buildThresholdEvidence({
        ...noData,
        tests,
        sessions: [
          { date: '2026-12-05', workoutId: 'hard', analysis: fiveByTen },
          { date: '2026-12-03', workoutId: 'easy', analysis: threeByTwenty }
        ]
      })
      const lthr = ev.filter((e) => e.kind === 'lthr')
      expect(lthr).toHaveLength(1)
      expect(lthr[0]).toMatchObject({ workoutId: 'hard' })
      expect(lthr[0]!.value).toBeCloseTo(0.95 * fiveByTen.bestHr20!.hr, 5)
      // A faster continuous 20 min (e.g. a streamed 5k test) doesn't lock the intervals out:
      // the own-best comparison uses work power too.
      const fast = analyzeRowingSession(
        strokes([{ sec: 1260, watts: Math.round(1.0 * lt2), hr: () => 150 }])
      )
      const withFast = buildThresholdEvidence({
        ...noData,
        tests,
        sessions: [
          { date: '2026-12-05', workoutId: 'hard', analysis: fiveByTen },
          { date: '2026-12-01', workoutId: 'fast', analysis: fast }
        ]
      })
      expect(withFast.some((e) => e.kind === 'lthr' && e.workoutId === 'hard')).toBe(true)
      // An athlete who never rows hard: the 3×20′ is near their own best but far below LT2.
      const only = buildThresholdEvidence({
        ...noData,
        tests,
        sessions: [{ date: '2026-12-03', workoutId: 'easy', analysis: threeByTwenty }]
      })
      expect(only.some((e) => e.kind === 'lthr')).toBe(false)
    })

    it('HR–power fit is only read inside its watt range (±5%) and names the range', () => {
      const fitSessions = (watts: number[]) => [
        session('2026-12-01', 's', {
          steadyWindows: watts.map((w) => ({ watts: w, hr: 60 + 0.4 * w }))
        })
      ]
      const lt1 = resolveThresholds(buildThresholdEvidence({ ...noData, tests }), now).lt1Watts!
      // Blocks up to 0.97·LT2: both thresholds readable.
      const inside = buildThresholdEvidence({
        ...noData,
        tests,
        sessions: fitSessions([0.8, 0.85, 0.88, 0.9, 0.92, 0.94, 0.96, 0.97].map((f) => f * lt2))
      })
      const fit = inside.filter((e) => e.kind === 'hr_power')
      expect(fit.map((e) => e.target)).toEqual(['lt1Hr', 'lt2Hr'])
      expect(fit[0]!.label).toMatch(/^HR\/power fit from 8 steady blocks \(\d+–\d+ W\)$/)
      // Blocks only up to 0.85·LT2 (> 5% below it): LT2 HR would be an extrapolation → dropped.
      const below = buildThresholdEvidence({
        ...noData,
        tests,
        sessions: fitSessions([0.7, 0.72, 0.74, 0.76, 0.78, 0.8, 0.83, 0.85].map((f) => f * lt2))
      })
      expect(lt1).toBeLessThan(0.85 * lt2 * 1.05)
      expect(below.filter((e) => e.kind === 'hr_power').map((e) => e.target)).toEqual(['lt1Hr'])
    })
  })
})
