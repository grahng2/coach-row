import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  estimateRowingZones,
  saveRowingZones
} from '../../../../server/utils/services/rowingZoneEstimateService'

const db = vi.hoisted(() => ({
  workout: { findMany: vi.fn() },
  metricHistory: { findMany: vi.fn() },
  workoutStreamV2: { findMany: vi.fn() },
  sportSettings: { findMany: vi.fn(), update: vi.fn() },
  user: { findUnique: vi.fn() }
}))
vi.mock('../../../../server/utils/db', () => ({ prisma: db }))
vi.mock('../../../../server/utils/repositories/sportSettingsRepository', () => ({
  sportSettingsRepository: { createRowingProfile: vi.fn() }
}))

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000)
// Constant-speed stream: `meters` over `sec` seconds, 1 s samples.
const stream = (workoutId: string, meters: number, sec: number) => ({
  workoutId,
  time: Array.from({ length: sec + 1 }, (_, i) => i),
  distance: Array.from({ length: sec + 1 }, (_, i) => (meters * i) / sec)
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
  db.sportSettings.findMany.mockImplementation(({ orderBy }: any) =>
    orderBy ? [...profiles].sort((a, b) => a.createdAt - b.createdAt) : profiles
  )
})

describe('estimateRowingZones', () => {
  it('counts an older fast row only in longer windows', async () => {
    workouts = [
      {
        id: 'old',
        title: 'Old 2k',
        type: 'Rowing',
        date: daysAgo(60),
        durationSec: 400,
        distanceMeters: 2000,
        maxHr: 185
      },
      {
        id: 'new',
        title: 'Steady',
        type: 'Rowing',
        date: daysAgo(5),
        durationSec: 1800,
        distanceMeters: 7000,
        maxHr: 160
      },
      {
        id: 'ride',
        title: 'Ride',
        type: 'Ride',
        date: daysAgo(5),
        durationSec: 600,
        distanceMeters: 9000,
        maxHr: 199
      }
    ]
    const short = await estimateRowingZones('u1', '6w')
    expect(short.sessions).toBe(1)
    expect(short.twoK!.workoutId).toBe('new')
    expect(short.maxHr!.bpm).toBe(160)

    const long = await estimateRowingZones('u1', '6m')
    expect(long.sessions).toBe(2)
    expect(long.firstSessionDate).toBe(daysAgo(60).toISOString().slice(0, 10))
    expect(long.twoK).toMatchObject({ workoutId: 'old', sec: 400, splitSec: 100 })
    expect(long.powerZones).toHaveLength(6)
    expect(long.maxHr!.bpm).toBe(185)
  })

  it('picks the fastest Paul’s-law prediction across tests and stream segments', async () => {
    // 6k test at 1:45 → 2k ≈ 1:37.1; stream 2k at 1:40.
    tests = [{ type: 'ROWING_TEST_6K', value: 1260, date: daysAgo(3), workoutId: null }]
    workouts = [
      {
        id: 'w',
        title: 'Pieces',
        type: 'Rowing',
        date: daysAgo(2),
        durationSec: 400,
        distanceMeters: 2000,
        maxHr: null
      }
    ]
    streams = [stream('w', 2000, 400)]
    const est = await estimateRowingZones('u1', '6w')
    expect(est.twoK!.basis).toMatch(/6k test.*Paul/)
    expect(est.twoK!.splitSec).toBeCloseTo(105 - 5 * Math.log2(3), 1)
    expect(est.maxHr).toBeNull()
    expect(est.hrZones).toBeNull()
  })

  it('ignores absurd splits and max HR outliers', async () => {
    workouts = [
      {
        id: 'a',
        title: 'Glitch',
        type: 'Rowing',
        date: daysAgo(1),
        durationSec: 100,
        distanceMeters: 2000,
        maxHr: 250
      },
      {
        id: 'b',
        title: 'Real',
        type: 'Rowing',
        date: daysAgo(1),
        durationSec: 440,
        distanceMeters: 2000,
        maxHr: 90
      },
      {
        id: 'c',
        title: 'Easy',
        type: 'Rowing',
        date: daysAgo(1),
        durationSec: 3000,
        distanceMeters: 10000,
        maxHr: 172
      }
    ]
    const est = await estimateRowingZones('u1', '6w')
    expect(est.twoK!.workoutId).toBe('b')
    expect(est.maxHr).toMatchObject({ bpm: 172, workoutId: 'c' })
  })

  const row = (id: string, durationSec: number, distanceMeters: number, extra: any = {}) => ({
    id,
    title: id,
    type: 'Rowing',
    date: daysAgo(1),
    durationSec,
    distanceMeters,
    maxHr: null,
    ...extra
  })

  it('skips the whole-workout split for interval sessions', async () => {
    workouts = [
      row('steady', 1800, 7000),
      // Work time only: 4x1000m at 1:30 would predict a far too fast 2k.
      row('c2', 720, 4000, {
        rawJson: {
          concept2: { workout_type: 'FixedDistanceInterval', workout: { intervals: [{}] } }
        }
      }),
      row('manual', 720, 4000, {
        rawJson: { intervals: [{ type: 'WORK' }, { type: 'RECOVERY' }, { type: 'WORK' }] }
      }),
      row('icu', 720, 4000, { rawJson: { intervals: [{ type: 'WORK' }, { is_rest: true }] } })
    ]
    const est = await estimateRowingZones('u1', '6w')
    expect(est.twoK!.workoutId).toBe('steady')
  })

  it('excludes on-water rows from the erg 2k but keeps their max HR', async () => {
    workouts = [
      row('erg', 2000, 7000),
      row('c2water', 400, 2000, { rawJson: { concept2: { type: 'water' } }, maxHr: 190 }),
      row('gps', 400, 2000)
    ]
    streams = [{ ...stream('gps', 2000, 400), lat: Array(401).fill(59.3) }]
    const est = await estimateRowingZones('u1', '6w')
    expect(est.twoK!.workoutId).toBe('erg')
    expect(est.maxHr!.bpm).toBe(190)
  })
})

describe('saveRowingZones', () => {
  it('prefers the system rowing profile, else the oldest rowing profile', async () => {
    const p = (id: string, createdAt: number, externalId: string | null = null) => ({
      id,
      createdAt,
      externalId,
      types: ['Rowing'],
      zoneConfiguration: {}
    })
    profiles = [p('newer', 3), p('system', 2, 'rowing_u1'), p('oldest', 1)]
    await saveRowingZones('u1', { twoKSec: 420 })
    expect(db.sportSettings.update.mock.calls[0]![0].where).toEqual({ id: 'system' })

    profiles = [p('newer', 3), p('oldest', 1), { ...p('ride', 0), types: ['Ride'] }]
    await saveRowingZones('u1', { twoKSec: 420 })
    expect(db.sportSettings.update.mock.calls[1]![0].where).toEqual({ id: 'oldest' })
  })

  it('with adaptive thresholds: no zone writes (auto-update rebuilds them), keeps the lab date', async () => {
    profiles = [
      {
        id: 'row',
        externalId: 'rowing_u1',
        types: ['Rowing'],
        zoneConfiguration: {
          rowingThresholds: {
            model: 'six',
            current: { lt2Watts: 250 },
            manual: { lt2Watts: 250, date: '2026-10-01' }
          }
        }
      }
    ]
    await saveRowingZones('u1', { twoKSec: 400, maxHr: 192, entered: true })
    const { data } = db.sportSettings.update.mock.calls[0]![0]
    expect(data).not.toHaveProperty('powerZones')
    expect(data).not.toHaveProperty('hrZones')
    expect(data.maxHr).toBe(192)
    expect(data.zoneConfiguration.rowing2kSec).toBe(400)
    expect(data.zoneConfiguration.rowingThresholds.manual).toEqual({
      lt2Watts: 250,
      maxHr: 192,
      date: '2026-10-01'
    })
  })

  it('entered: stamps rowing2kSetAt and pins max HR, keeping other manual values', async () => {
    profiles = [
      {
        id: 'row',
        externalId: 'rowing_u1',
        types: ['Rowing'],
        zoneConfiguration: {
          paceDisplayUnit: 'PER_500M',
          rowingThresholds: {
            model: 'three',
            current: null,
            manual: { lt1Watts: 200, date: '2026-11-01' }
          }
        }
      }
    ]
    await saveRowingZones('u1', { twoKSec: 400, maxHr: 192, entered: true })
    const { data } = db.sportSettings.update.mock.calls[0]![0]
    expect(data.maxHr).toBe(192)
    expect(data.zoneConfiguration.rowing2kSec).toBe(400)
    expect(typeof data.zoneConfiguration.rowing2kSetAt).toBe('string')
    expect(data.zoneConfiguration.rowingThresholds).toEqual({
      model: 'three',
      current: null,
      manual: { lt1Watts: 200, maxHr: 192, date: '2026-11-01' } // lab date kept
    })
  })

  it('not entered (estimate): no rowing2kSetAt, no pin', async () => {
    profiles = [{ id: 'row', externalId: 'rowing_u1', types: ['Rowing'], zoneConfiguration: {} }]
    await saveRowingZones('u1', { twoKSec: 400, maxHr: 192 })
    const { data } = db.sportSettings.update.mock.calls[0]![0]
    expect(data.zoneConfiguration).toEqual({ rowing2kSec: 400 })
  })
})
