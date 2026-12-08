import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  applyRowingThresholds,
  autoUpdateRowingThresholds,
  estimateRowingThresholds
} from '../../../../server/utils/services/rowingThresholdService'
import { buildThresholdEvidence } from '../../../../server/utils/rowing-stream-analysis'
import {
  lt1WattsFrom2kSplit,
  lt2WattsFrom2kSplit,
  rowingSixZonesFromThresholds
} from '../../../../shared/rowing-thresholds'
import { rowingHrZones, rowingPowerZonesFromSplit } from '../../../../shared/rowing'

const db = vi.hoisted(() => ({
  workout: { findMany: vi.fn() },
  metricHistory: { findMany: vi.fn() },
  workoutStreamV2: { findMany: vi.fn() },
  sportSettings: { findMany: vi.fn(), update: vi.fn() },
  user: { findUnique: vi.fn() }
}))
vi.mock('../../../../server/utils/db', () => ({ prisma: db }))
// Real evidence builder by default; HR-gate tests inject evidence with mockImplementationOnce.
vi.mock('../../../../server/utils/rowing-stream-analysis', async (orig) => {
  const m: any = await orig()
  return { ...m, buildThresholdEvidence: vi.fn(m.buildThresholdEvidence) }
})
vi.mock('../../../../server/utils/repositories/sportSettingsRepository', () => ({
  sportSettingsRepository: { createRowingProfile: vi.fn() }
}))

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000)
const test2k = (splitSec: number, ageDays: number) => ({
  type: 'ROWING_TEST_2K',
  value: splitSec * 4,
  date: daysAgo(ageDays),
  workoutId: null
})
const rowingProfile = (zoneConfiguration: any = {}, extra: any = {}) => ({
  id: 'row',
  userId: 'u1',
  externalId: 'rowing_u1',
  types: ['Rowing'],
  createdAt: 1,
  zoneConfiguration,
  powerZones: null,
  hrZones: null,
  maxHr: null,
  ...extra
})

let workouts: any[]
let tests: any[]
let streams: any[]
let profiles: any[]

beforeEach(() => {
  vi.clearAllMocks()
  workouts = []
  tests = []
  streams = []
  profiles = []
  db.workout.findMany.mockImplementation(({ where }: any) =>
    where.id
      ? workouts.filter((w) => where.id.in.includes(w.id))
      : workouts.filter((w) => !where.date || w.date >= where.date.gte)
  )
  db.metricHistory.findMany.mockImplementation(({ where }: any) =>
    tests.filter((t) => !where.date || t.date >= where.date.gte)
  )
  db.workoutStreamV2.findMany.mockImplementation(({ where }: any) =>
    streams.filter((s) => where.workoutId.in.includes(s.workoutId))
  )
  db.sportSettings.findMany.mockImplementation(() => profiles)
})

const savedData = () => db.sportSettings.update.mock.calls.at(-1)![0].data

describe('estimateRowingThresholds', () => {
  it('turns a 2k test into LT1/LT2 and both zone views', async () => {
    tests = [test2k(97, 10)]
    const est = await estimateRowingThresholds('u1')
    expect(est.window).toBe('6m')
    expect(est.thresholds.lt2Watts).toBeCloseTo(lt2WattsFrom2kSplit(97), 3)
    expect(est.thresholds.lt1Watts).toBeCloseTo(lt1WattsFrom2kSplit(97), 3)
    expect(est.thresholds.sources.some((s) => s.label === '2k test 6:28.0')).toBe(true)
    expect(est.six.powerZones).toHaveLength(6)
    expect(est.three.powerZones).toHaveLength(3)
    expect(est.current).toMatchObject({
      profileId: null,
      model: 'six',
      thresholds: null,
      history: []
    })
  })

  it('uses fastest stream segments as performances and analyzes the session', async () => {
    const sec = 400 // 2k at 1:40.0
    workouts = [
      {
        id: 'w',
        title: 'Row',
        type: 'Rowing',
        date: daysAgo(5),
        durationSec: sec,
        distanceMeters: 2000,
        maxHr: null
      }
    ]
    const time = Array.from({ length: sec + 1 }, (_, i) => i)
    streams = [
      {
        workoutId: 'w',
        time,
        distance: time.map((t) => (2000 * t) / sec),
        watts: time.map(() => 350),
        heartrate: [],
        cadence: [],
        lat: []
      }
    ]
    const est = await estimateRowingThresholds('u1')
    expect(est.sessionsAnalyzed).toBe(1)
    const src = est.thresholds.sources.find((s) => s.target === 'lt2')!
    expect(src).toMatchObject({ kind: 'performance', label: 'Fastest 2k in “Row”', workoutId: 'w' })
    expect(est.thresholds.lt2Watts).toBeCloseTo(lt2WattsFrom2kSplit(100), 3)
  })

  it('pins manual values', async () => {
    tests = [test2k(97, 10)]
    profiles = [
      rowingProfile({
        rowingThresholds: {
          model: 'three',
          current: null,
          manual: { lt2Watts: 300, date: '2026-11-01' }
        }
      })
    ]
    const est = await estimateRowingThresholds('u1')
    expect(est.thresholds.lt2Watts).toBe(300)
    expect(est.current.model).toBe('three')
  })

  it('shows zones saved by the old 2k/max-HR flow as current, without writing', async () => {
    profiles = [rowingProfile({ rowing2kSec: 388 }, { maxHr: 197 })]
    const est = await estimateRowingThresholds('u1')
    const cur = est.current.thresholds!
    expect(cur.lt2Watts).toBeCloseTo(lt2WattsFrom2kSplit(97), 3)
    expect(cur.maxHr).toBe(197)
    expect(cur.stale).toBe(true)
    expect(cur.staleReason).toBe(
      'Based on your saved 2k and max HR only – update from data to personalise.'
    )
    const six = rowingSixZonesFromThresholds(cur)
    expect(six.powerZones).toEqual(rowingPowerZonesFromSplit(97))
    expect(six.hrZones).toEqual(rowingHrZones(197))
    expect(db.sportSettings.update).not.toHaveBeenCalled()

    profiles = [rowingProfile()]
    expect((await estimateRowingThresholds('u1')).current.thresholds).toBeNull()
  })

  it('splits the last 28 days into the three zones from the saved six', async () => {
    tests = [test2k(97, 10)]
    workouts = [
      {
        id: 'w',
        title: 'Row',
        type: 'Rowing',
        date: daysAgo(3),
        durationSec: 1260,
        distanceMeters: 0,
        maxHr: null
      }
    ]
    // 2 s strokes: 600 s at 150 W (Z1), a 60 s rest gap, 600 s at 300 W (Z3).
    const time = [
      ...Array.from({ length: 301 }, (_, i) => i * 2),
      ...Array.from({ length: 301 }, (_, i) => 660 + i * 2)
    ]
    const watts = time.map((t) => (t < 660 ? 150 : 300))
    streams = [{ workoutId: 'w', time, watts, heartrate: [], cadence: [], distance: [], lat: [] }]
    const est = await estimateRowingThresholds('u1')
    expect(est.distribution.basis).toBe('power')
    expect(est.distribution.seconds[0]).toBe(600)
    expect(est.distribution.seconds[2]).toBe(600) // the 60 s rest is a gap, not Z1
    expect(est.distribution.seconds[1]).toBe(0)
    expect(est.distribution.sessions).toEqual([0, 0, 1])
  })
})

describe('applyRowingThresholds', () => {
  it('saves thresholds, six zones and the 2k; refuses without data', async () => {
    await expect(applyRowingThresholds('u1', {}, 'test')).rejects.toMatchObject({ statusCode: 422 })
    expect(db.sportSettings.update).not.toHaveBeenCalled()

    tests = [test2k(97, 10)]
    profiles = [rowingProfile({ paceDisplayUnit: 'PER_500M' })]
    await applyRowingThresholds('u1', {}, 'Updated from Performance page')
    expect(savedData().zoneConfiguration).toMatchObject({
      paceDisplayUnit: 'PER_500M',
      rowing2kSec: 388
    })

    profiles = [rowingProfile({ paceDisplayUnit: 'PER_500M' })]
    await applyRowingThresholds('u1', { model: 'three', manual: { maxHr: 197 } }, 'Updated by you')
    const data = savedData()
    expect(data.powerZones).toHaveLength(6)
    expect(data.maxHr).toBe(197)
    expect(data.lthr).toBeUndefined() // LT2 HR only estimated from max HR
    expect(data.zoneConfiguration).not.toHaveProperty('rowing2kSec') // never from a lab save
    const cfg = data.zoneConfiguration.rowingThresholds
    expect(cfg.model).toBe('three')
    expect(cfg.manual.maxHr).toBe(197)
    expect(cfg.history.at(-1).reason).toBe('Updated by you')
    expect(cfg.current.lt2Hr).toBeCloseTo(197 * 0.8, 5) // estimated HR follows the pinned max HR
  })
})

describe('applyRowingThresholds 2k / manual rules', () => {
  it('writes a data 2k only if faster, or a test newer than the entered 2k', async () => {
    tests = [test2k(100, 10)]
    profiles = [rowingProfile({ rowing2kSec: 390 })]
    await applyRowingThresholds('u1', {}, 'Update')
    expect(savedData().zoneConfiguration.rowing2kSec).toBe(390) // slower data 2k not written

    profiles = [rowingProfile({ rowing2kSec: 410 })]
    await applyRowingThresholds('u1', {}, 'Update')
    expect(savedData().zoneConfiguration.rowing2kSec).toBe(400)

    // Entered 2k 20 days ago, slower test 10 days ago → the newer test replaces it.
    profiles = [rowingProfile({ rowing2kSec: 390, rowing2kSetAt: daysAgo(20).toISOString() })]
    await applyRowingThresholds('u1', {}, 'Update')
    expect(savedData().zoneConfiguration.rowing2kSec).toBe(400)
    expect(savedData().zoneConfiguration).not.toHaveProperty('rowing2kSetAt')
  })

  it('never writes the 2k from a mean-max extrapolation or a >6 km row', async () => {
    // 20+ min at 300 W without a distance stream → only "Best N min" mean-max evidence.
    const time = Array.from({ length: 1801 }, (_, i) => i)
    workouts = [
      {
        id: 'w',
        title: 'Row',
        type: 'Rowing',
        date: daysAgo(3),
        durationSec: 1800,
        distanceMeters: 0,
        maxHr: null
      }
    ]
    streams = [
      {
        workoutId: 'w',
        time,
        watts: time.map(() => 300),
        heartrate: [],
        cadence: [],
        distance: [],
        lat: []
      }
    ]
    profiles = [rowingProfile()]
    const est = await applyRowingThresholds('u1', {}, 'Update')
    expect(est.thresholds.sources.some((s) => s.label.startsWith('Best '))).toBe(true)
    expect(savedData().zoneConfiguration).not.toHaveProperty('rowing2kSec')

    // A whole 10 km row (no stream) is evidence, but not a stored 2k.
    workouts = [
      {
        id: 'x',
        title: '10k',
        type: 'Rowing',
        date: daysAgo(3),
        durationSec: 2400,
        distanceMeters: 10000,
        maxHr: null
      }
    ]
    streams = []
    profiles = [rowingProfile()]
    await applyRowingThresholds('u1', {}, 'Update')
    expect(savedData().zoneConfiguration.rowingThresholds.current.lt2Watts).toBeGreaterThan(0)
    expect(savedData().zoneConfiguration).not.toHaveProperty('rowing2kSec')
  })

  it('manual: null clears lab values even without data, and returns an estimate', async () => {
    profiles = [
      rowingProfile({
        rowingThresholds: {
          model: 'six',
          current: { lt2Watts: 250 },
          manual: { lt2Watts: 250, date: '2026-10-01' }
        }
      })
    ]
    const est = await applyRowingThresholds('u1', { window: '12m', manual: null }, 'clear')
    expect(db.sportSettings.update).toHaveBeenCalledTimes(1)
    expect(savedData().zoneConfiguration.rowingThresholds).toEqual({
      model: 'six',
      current: { lt2Watts: 250 }
    })
    expect(est.window).toBe('12m')
  })

  it('keeps the lab date when LT values are unchanged; new LT values without a date → today', async () => {
    tests = [test2k(97, 10)]
    const manual = { lt2Watts: 250, maxHr: 190, date: '2026-10-01' }
    profiles = [rowingProfile({ rowingThresholds: { model: 'six', current: null, manual } })]
    await applyRowingThresholds('u1', { manual: { lt2Watts: 250, maxHr: 195 } }, 'Lab')
    expect(savedData().zoneConfiguration.rowingThresholds.manual).toEqual({
      lt2Watts: 250,
      maxHr: 195,
      date: '2026-10-01'
    })

    await applyRowingThresholds('u1', { manual: { lt2Watts: 260 } }, 'Lab')
    expect(savedData().zoneConfiguration.rowingThresholds.manual.date).toBe(
      new Date().toISOString().slice(0, 10)
    )
  })

  it('loads the evidence once', async () => {
    workouts = [
      {
        id: 'w',
        title: 'Row',
        type: 'Rowing',
        date: daysAgo(3),
        durationSec: 600,
        distanceMeters: 0,
        maxHr: 185
      }
    ]
    tests = [test2k(97, 10)]
    profiles = [rowingProfile()]
    await applyRowingThresholds('u1', {}, 'Update')
    expect(db.workoutStreamV2.findMany).toHaveBeenCalledTimes(1)
    expect(db.metricHistory.findMany).toHaveBeenCalledTimes(1)
  })
})

describe('autoUpdateRowingThresholds', () => {
  const current = (splitSec: number) => ({
    lt1Watts: lt1WattsFrom2kSplit(splitSec),
    lt2Watts: lt2WattsFrom2kSplit(splitSec),
    lt1Hr: null,
    lt2Hr: null,
    maxHr: null
  })
  const configWith = (splitSec: number, lastChangeDaysAgo: number, extra: any = {}) => ({
    rowingThresholds: {
      model: 'six',
      current: current(splitSec),
      history: [{ at: daysAgo(lastChangeDaysAgo).toISOString(), reason: 'old' }],
      ...extra
    }
  })

  it('does not write without rowing data', async () => {
    profiles = [rowingProfile()]
    expect(await autoUpdateRowingThresholds('u1', 'Concept2 sync')).toEqual({ changed: false })
    expect(db.sportSettings.update).not.toHaveBeenCalled()
  })

  it('applies an increase with a plain summary', async () => {
    tests = [test2k(97, 2)]
    profiles = [rowingProfile(configWith(100, 30))]
    const result = await autoUpdateRowingThresholds('u1', 'Concept2 sync')
    const up = Math.round(lt2WattsFrom2kSplit(97)) - Math.round(lt2WattsFrom2kSplit(100))
    expect(result.changed).toBe(true)
    expect(result.summary).toContain(
      `LT2 up ${up} W to ${Math.round(lt2WattsFrom2kSplit(97))} W (2k test 6:28.0)`
    )
    const data = savedData()
    expect(data.powerZones).toHaveLength(6)
    expect(data.zoneConfiguration.rowing2kSec).toBe(388)
    expect(data.zoneConfiguration.rowingThresholds.lastAutoAt).toBeDefined()
    expect(data.zoneConfiguration.rowingThresholds.history).toHaveLength(2)
  })

  it('caps a decrease at 1% per 7 days', async () => {
    tests = [test2k(100, 1)]
    // A confirmed max HR adds HR confidence so the overall confidence clears 0.6.
    workouts = [
      {
        id: 'a',
        title: 'A',
        type: 'Rowing',
        date: daysAgo(4),
        durationSec: 600,
        distanceMeters: 0,
        maxHr: 190
      },
      {
        id: 'b',
        title: 'B',
        type: 'Rowing',
        date: daysAgo(6),
        durationSec: 600,
        distanceMeters: 0,
        maxHr: 189
      }
    ]
    profiles = [rowingProfile({ ...configWith(95, 7), rowing2kSec: 380 })]
    const result = await autoUpdateRowingThresholds('u1', 'sync')
    expect(result.changed).toBe(true)
    const th = savedData().zoneConfiguration.rowingThresholds.current
    expect(th.lt2Watts).toBeCloseTo(lt2WattsFrom2kSplit(95) * 0.99, 0)
    expect(th.lt2Watts).toBeGreaterThan(lt2WattsFrom2kSplit(100))
    expect(th.maxHr).toBe(190)
    expect(savedData().zoneConfiguration.rowing2kSec).toBe(380) // auto never makes the 2k slower
  })

  it('caps the first decrease on a profile with only a saved 2k', async () => {
    tests = [test2k(100, 1)]
    workouts = [
      {
        id: 'a',
        title: 'A',
        type: 'Rowing',
        date: daysAgo(4),
        durationSec: 600,
        distanceMeters: 0,
        maxHr: 190
      },
      {
        id: 'b',
        title: 'B',
        type: 'Rowing',
        date: daysAgo(6),
        durationSec: 600,
        distanceMeters: 0,
        maxHr: 189
      }
    ]
    profiles = [rowingProfile({ rowing2kSec: 380 })]
    await autoUpdateRowingThresholds('u1', 'sync')
    const th = savedData().zoneConfiguration.rowingThresholds.current
    expect(th.lt2Watts).toBeGreaterThanOrEqual(lt2WattsFrom2kSplit(95) * 0.99 - 1e-9)
    expect(th.lt2Watts).toBeLessThan(lt2WattsFrom2kSplit(95))
  })

  it('ungated applies an explicit slower 2k in full (manual pins still win)', async () => {
    tests = [test2k(100, 1)]
    workouts = [
      {
        id: 'a',
        title: 'A',
        type: 'Rowing',
        date: daysAgo(4),
        durationSec: 600,
        distanceMeters: 0,
        maxHr: 190
      },
      {
        id: 'b',
        title: 'B',
        type: 'Rowing',
        date: daysAgo(6),
        durationSec: 600,
        distanceMeters: 0,
        maxHr: 189
      }
    ]
    const cfg: any = configWith(95, 1, { manual: { lt1Watts: 205, date: '2026-11-01' } })
    cfg.rowingThresholds.current.maxHr = 195
    profiles = [rowingProfile({ ...cfg, rowing2kSec: 380 })]
    await autoUpdateRowingThresholds('u1', 'Rowing test logged', { force: true, ungated: true })
    const th = savedData().zoneConfiguration.rowingThresholds.current
    // Gated, the decrease would be capped at ~1% of the 95-split LT2; ungated it lands on the new 2k.
    expect(th.lt2Watts).toBeCloseTo(lt2WattsFrom2kSplit(100), 0)
    expect(th.lt2Watts).toBeLessThan(lt2WattsFrom2kSplit(95) * 0.98)
    expect(th.lt1Watts).toBe(205)
    expect(th.maxHr).toBe(195) // max HR still only goes up
  })

  it("ungated: an entered slower 2k counts as a test, isn't replaced by older faster data", async () => {
    tests = [test2k(97, 10)]
    const setAt = daysAgo(0).toISOString()
    profiles = [rowingProfile({ ...configWith(97, 10), rowing2kSec: 400, rowing2kSetAt: setAt })]
    await autoUpdateRowingThresholds('u1', 'Chat: 2k/max HR set', { force: true, ungated: true })
    const cfg = savedData().zoneConfiguration
    const th = cfg.rowingThresholds.current
    expect(th.lt2Watts).toBeLessThan(lt2WattsFrom2kSplit(97) - 1)
    expect(th.lt2Watts).toBeGreaterThan(lt2WattsFrom2kSplit(100))
    expect(th.sources.some((s: any) => s.label === '2k entered 6:40.0' && s.kind === 'test')).toBe(
      true
    )
    expect(cfg.rowing2kSec).toBe(400)
    expect(cfg.rowing2kSetAt).toBe(setAt)
  })

  it('a newer faster test replaces an entered 2k and clears rowing2kSetAt', async () => {
    tests = [test2k(97, 1)]
    profiles = [
      rowingProfile({
        ...configWith(100, 30),
        rowing2kSec: 400,
        rowing2kSetAt: daysAgo(5).toISOString()
      })
    ]
    await autoUpdateRowingThresholds('u1', 'Rowing test logged', { force: true, ungated: true })
    const cfg = savedData().zoneConfiguration
    expect(cfg.rowing2kSec).toBe(388)
    expect(cfg).not.toHaveProperty('rowing2kSetAt')
  })

  it('keeps manual values', async () => {
    tests = [test2k(95, 2)]
    profiles = [
      rowingProfile(
        configWith(100, 30, { manual: { lt2Watts: 240, lt1Watts: 205, date: '2026-11-01' } })
      )
    ]
    await autoUpdateRowingThresholds('u1', 'sync')
    const th = savedData().zoneConfiguration.rowingThresholds.current
    expect(th.lt2Watts).toBe(240)
    expect(th.lt1Watts).toBe(205)
  })

  it('changed: false skips without loading; changed: true skips the throttle', async () => {
    tests = [test2k(95, 2)]
    const lastAutoAt = new Date(Date.now() - 60_000).toISOString()
    profiles = [rowingProfile(configWith(100, 30, { lastAutoAt }))]
    expect(await autoUpdateRowingThresholds('u1', 'sync', { changed: false })).toEqual({
      changed: false
    })
    expect(db.sportSettings.findMany).not.toHaveBeenCalled()
    expect((await autoUpdateRowingThresholds('u1', 'sync', { changed: true })).changed).toBe(true)
  })

  it('held targets keep their previous sources and cap confidence', async () => {
    tests = [test2k(100.3, 2)] // < 1.5 % below the stored 100 split: LT1/LT2 held
    workouts = [
      {
        id: 'a',
        title: 'A',
        type: 'Rowing',
        date: daysAgo(4),
        durationSec: 600,
        distanceMeters: 0,
        maxHr: 190
      }
    ]
    const old = {
      kind: 'test',
      target: 'lt2',
      value: 1,
      sigmaPct: 2,
      date: daysAgo(30).toISOString(),
      label: 'old 2k'
    }
    const cfg: any = configWith(100, 30)
    Object.assign(cfg.rowingThresholds.current, { sources: [old], confidence: 0.1 })
    profiles = [rowingProfile(cfg)]
    const result = await autoUpdateRowingThresholds('u1', 'sync')
    expect(result.summary).toContain('Max HR set to 190')
    const th = savedData().zoneConfiguration.rowingThresholds.current
    expect(th.lt2Watts).toBe(lt2WattsFrom2kSplit(100))
    expect(th.sources.filter((s: any) => s.target === 'lt2')).toEqual([old])
    expect(th.sources.some((s: any) => s.target === 'maxHr')).toBe(true)
    expect(th.confidence).toBe(0.1)
  })

  it('throttles within 10 minutes unless forced; no-change runs only stamp lastAutoAt', async () => {
    tests = [test2k(97, 2)]
    const lastAutoAt = new Date(Date.now() - 60_000).toISOString()
    profiles = [rowingProfile(configWith(97, 30, { lastAutoAt }))]
    expect(await autoUpdateRowingThresholds('u1', 'sync')).toEqual({ changed: false })
    expect(db.workout.findMany).not.toHaveBeenCalled()

    expect(await autoUpdateRowingThresholds('u1', 'test', { force: true })).toEqual({
      changed: false
    })
    const data = savedData()
    expect(Object.keys(data)).toEqual(['zoneConfiguration'])
    expect(data.zoneConfiguration.rowingThresholds.lastAutoAt).not.toBe(lastAutoAt)
    expect(data.zoneConfiguration.rowingThresholds.history).toHaveLength(1)
  })

  describe('HR threshold gate', () => {
    const hrEv = (lt2Hr: number, sigmaPct: number) => [
      ...['lt1', 'lt2'].map((target) => ({
        kind: 'test' as const,
        target: target as 'lt1' | 'lt2',
        value: (target === 'lt1' ? lt1WattsFrom2kSplit : lt2WattsFrom2kSplit)(95),
        sigmaPct: 2,
        date: daysAgo(2).toISOString(),
        label: '2k test'
      })),
      ...(['lt1Hr', 'lt2Hr'] as const).map((target) => ({
        kind: 'hr_power' as const,
        target,
        value: target === 'lt2Hr' ? lt2Hr : lt2Hr - 12,
        sigmaPct,
        date: daysAgo(2).toISOString(),
        label: 'HR/power fit'
      })),
      {
        kind: 'max_hr' as const,
        target: 'maxHr' as const,
        value: 200,
        sigmaPct: 2,
        date: daysAgo(2).toISOString(),
        label: 'Max HR 200'
      }
    ]
    const inject = (ev: any[]) => vi.mocked(buildThresholdEvidence).mockImplementationOnce(() => ev)
    const measured = (lt2Hr: number) => {
      const cfg: any = configWith(100, 30)
      Object.assign(cfg.rowingThresholds.current, {
        lt1Hr: lt2Hr - 12,
        lt2Hr,
        maxHr: 200,
        hrEstimated: false,
        hrConfidence: 0.7
      })
      return cfg
    }
    beforeEach(() => {
      tests = [test2k(95, 2)] // hasData + a power change, so every run writes
    })

    it('applies confident measured HR (σ3 → 0.7) on a ≥ 2 bpm change and writes lthr', async () => {
      inject(hrEv(175, 3))
      profiles = [rowingProfile(measured(165))]
      const res = await autoUpdateRowingThresholds('u1', 'sync')
      expect(res.summary).toContain('LT2 HR up 10 bpm to 175 bpm')
      expect(savedData().lthr).toBe(175)
      const cur = savedData().zoneConfiguration.rowingThresholds.current
      expect(cur.lt2Hr).toBeCloseTo(175, 5)
      expect(cur.hrEstimated).toBe(false)

      inject(hrEv(166, 3)) // < 2 bpm: held
      profiles = [rowingProfile(measured(165))]
      await autoUpdateRowingThresholds('u1', 'sync')
      expect(savedData().zoneConfiguration.rowingThresholds.current.lt2Hr).toBe(165)
    })

    it('holds previously measured HR when HR confidence < 0.5, also when ungated', async () => {
      for (const ungated of [false, true]) {
        inject(hrEv(185, 6)) // σ6 → HR confidence 0.4
        profiles = [rowingProfile(measured(165))]
        const res = await autoUpdateRowingThresholds('u1', 'Rowing test logged', {
          force: true,
          ungated
        })
        expect(res.summary).not.toContain('LT2 HR')
        const cur = savedData().zoneConfiguration.rowingThresholds.current
        expect(cur).toMatchObject({ lt2Hr: 165, lt1Hr: 153, hrEstimated: false, hrConfidence: 0.7 })
        expect(cur.sources.some((s: any) => s.target === 'lt2Hr')).toBe(false) // estimate's HR sources not kept
        expect(savedData().lthr).toBe(165)
      }
    })

    it('without measured HR before, an unconfident estimate falls back to max HR (no lthr)', async () => {
      inject(hrEv(185, 6))
      profiles = [rowingProfile({ rowing2kSec: 400 }, { maxHr: 200, hrZones: rowingHrZones(200) })]
      const res = await autoUpdateRowingThresholds('u1', 'sync')
      expect(res.summary).toContain('LT2 HR set to 160 bpm (from max HR)')
      const data = savedData()
      expect(data.hrZones).toEqual(rowingHrZones(200)) // saved default zones unchanged
      expect(data.lthr).toBeUndefined()
      const cur = data.zoneConfiguration.rowingThresholds.current
      expect(cur).toMatchObject({ hrEstimated: true, hrConfidence: 0.3 })
      expect(cur.sources.some((s: any) => s.target === 'lt1Hr' || s.target === 'lt2Hr')).toBe(false)
    })

    it('a pinned lab LT2 HR still writes lthr when data disagrees', async () => {
      // Lab 165 (σ1.5) vs fit 195 (σ3): the blend's spread pushes HR confidence under 0.5.
      inject([
        ...hrEv(195, 3),
        {
          kind: 'manual',
          target: 'lt2Hr',
          value: 165,
          sigmaPct: 1.5,
          date: daysAgo(2).toISOString(),
          label: 'Entered by you'
        }
      ])
      profiles = [
        rowingProfile(configWith(100, 30, { manual: { lt2Hr: 165, date: '2026-11-01' } }))
      ]
      await autoUpdateRowingThresholds('u1', 'sync')
      expect(savedData().lthr).toBe(165)
      expect(savedData().zoneConfiguration.rowingThresholds.current.lt2Hr).toBe(165)
    })

    it('an estimate with only max HR never replaces measured HR', async () => {
      inject(hrEv(175, 3).filter((e) => e.kind !== 'hr_power'))
      profiles = [rowingProfile(measured(165))]
      await autoUpdateRowingThresholds('u1', 'sync')
      expect(savedData().zoneConfiguration.rowingThresholds.current).toMatchObject({
        lt2Hr: 165,
        hrEstimated: false
      })
    })
  })
})
