import { beforeEach, describe, expect, it, vi } from 'vitest'

import { rowingTestService } from '../../../../server/utils/services/rowingTestService'

const db = vi.hoisted(() => ({
  metricHistory: { create: vi.fn(), count: vi.fn(), findFirst: vi.fn(), deleteMany: vi.fn() },
  sportSettings: { findMany: vi.fn(), update: vi.fn() }
}))
vi.mock('../../../../server/utils/db', () => ({ prisma: db }))
vi.mock('../../../../server/utils/services/rowingGoalService', () => ({
  refreshRowingGoalProgress: vi.fn().mockResolvedValue(0)
}))
const autoUpdate = vi.hoisted(() => vi.fn().mockResolvedValue({ changed: false }))
vi.mock('../../../../server/utils/services/rowingThresholdService', () => ({
  autoUpdateRowingThresholds: autoUpdate
}))

describe('rowingTestService.create', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.metricHistory.create.mockResolvedValue({ id: 't1' })
    db.sportSettings.findMany.mockResolvedValue([
      { id: 'row', types: ['Rowing'], zoneConfiguration: { paceDisplayUnit: 'PER_KM' } },
      { id: 'ride', types: ['Ride'], zoneConfiguration: null }
    ])
  })

  it('makes the newest 2k the rowing profiles’ 2k reference', async () => {
    db.metricHistory.count.mockResolvedValue(0)
    const result = await rowingTestService.create('u1', {
      type: 'ROWING_TEST_2K',
      value: 420,
      date: new Date('2026-11-20'),
      strokeRate: 32,
      notes: ' felt strong ',
      workoutId: 'w1'
    })

    expect(db.metricHistory.create.mock.calls[0]![0].data.notes).toBe('r32 · felt strong')
    expect(db.metricHistory.create.mock.calls[0]![0].data.workoutId).toBe('w1')
    expect(result.updatedProfiles).toBe(1)
    expect(db.sportSettings.update).toHaveBeenCalledTimes(1)
    const { where, data } = db.sportSettings.update.mock.calls[0]![0]
    expect(where).toEqual({ id: 'row' })
    expect(data.zoneConfiguration).toEqual({
      paceDisplayUnit: 'PER_KM',
      rowing2kSec: 420,
      rowing2kSetAt: expect.any(String)
    })
    expect(data.powerZones[1]).toEqual({ name: 'UT2', min: 175, max: 208 }) // 1:45.0 2k split (302 W)
    expect(autoUpdate).toHaveBeenCalledWith('u1', 'Rowing test logged', {
      force: true,
      ungated: true
    })
  })

  it('leaves power zones to the threshold service on profiles with adaptive thresholds', async () => {
    db.metricHistory.count.mockResolvedValue(0)
    db.sportSettings.findMany.mockResolvedValue([
      {
        id: 'row',
        types: ['Rowing'],
        zoneConfiguration: { rowingThresholds: { current: { lt2Watts: 250 } } }
      }
    ])
    await rowingTestService.create('u1', { type: 'ROWING_TEST_2K', value: 420, date: new Date() })
    const { data } = db.sportSettings.update.mock.calls[0]![0]
    expect(data.powerZones).toBeUndefined()
    expect(data.zoneConfiguration.rowing2kSec).toBe(420)
  })

  it('leaves profiles alone for an older 2k or other tests', async () => {
    db.metricHistory.count.mockResolvedValue(1)
    await rowingTestService.create('u1', {
      type: 'ROWING_TEST_2K',
      value: 430,
      date: new Date('2026-01-01')
    })
    await rowingTestService.create('u1', { type: 'ROWING_TEST_6K', value: 1380, date: new Date() })
    expect(db.sportSettings.update).not.toHaveBeenCalled()
  })
})

describe('rowingTestService.remove', () => {
  const rowing = (zoneConfiguration: any) => ({ id: 'row', types: ['Rowing'], zoneConfiguration })
  beforeEach(() => {
    vi.clearAllMocks()
    db.metricHistory.deleteMany.mockResolvedValue({ count: 1 })
  })

  it('rolls the 2k reference back to the newest remaining 2k test, ungated', async () => {
    const date = new Date('2026-10-01')
    db.metricHistory.findFirst
      .mockResolvedValueOnce({ type: 'ROWING_TEST_2K', value: 360 })
      .mockResolvedValueOnce({ value: 400, date })
    db.sportSettings.findMany.mockResolvedValue([
      rowing({
        rowing2kSec: 360,
        rowing2kSetAt: '2026-12-01T00:00:00.000Z',
        rowingThresholds: { current: {} }
      })
    ])
    expect(await rowingTestService.remove('u1', 't1')).toBe(true)
    const { data } = db.sportSettings.update.mock.calls[0]![0]
    expect(data.zoneConfiguration).toMatchObject({
      rowing2kSec: 400,
      rowing2kSetAt: date.toISOString()
    })
    expect(data.powerZones).toBeUndefined()
    expect(autoUpdate).toHaveBeenCalledWith('u1', 'Rowing test deleted', {
      force: true,
      ungated: true
    })
  })

  it('drops the 2k reference when no 2k test is left; leaves a different 2k alone', async () => {
    db.metricHistory.findFirst
      .mockResolvedValueOnce({ type: 'ROWING_TEST_2K', value: 360 })
      .mockResolvedValueOnce(null)
    db.sportSettings.findMany.mockResolvedValue([
      rowing({ rowing2kSec: 360.2, rowing2kSetAt: 'x', paceDisplayUnit: 'PER_500M' })
    ])
    await rowingTestService.remove('u1', 't1')
    expect(db.sportSettings.update.mock.calls[0]![0].data.zoneConfiguration).toEqual({
      paceDisplayUnit: 'PER_500M'
    })

    vi.clearAllMocks()
    db.metricHistory.findFirst
      .mockResolvedValueOnce({ type: 'ROWING_TEST_2K', value: 360 })
      .mockResolvedValueOnce(null)
    db.sportSettings.findMany.mockResolvedValue([rowing({ rowing2kSec: 390 })])
    await rowingTestService.remove('u1', 't1')
    expect(db.sportSettings.update).not.toHaveBeenCalled()
    expect(autoUpdate).toHaveBeenCalledWith('u1', 'Rowing test deleted', {
      force: true,
      ungated: false
    })
  })

  it('returns false for an unknown/foreign test without touching anything', async () => {
    db.metricHistory.findFirst.mockResolvedValueOnce(null)
    expect(await rowingTestService.remove('u1', 'nope')).toBe(false)
    expect(db.metricHistory.deleteMany).not.toHaveBeenCalled()
    expect(autoUpdate).not.toHaveBeenCalled()
  })
})
