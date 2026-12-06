import { beforeEach, describe, expect, it, vi } from 'vitest'

import { rowingTestService } from '../../../../server/utils/services/rowingTestService'

const db = vi.hoisted(() => ({
  metricHistory: { create: vi.fn(), count: vi.fn() },
  sportSettings: { findMany: vi.fn(), update: vi.fn() }
}))
vi.mock('../../../../server/utils/db', () => ({ prisma: db }))
vi.mock('../../../../server/utils/services/rowingGoalService', () => ({
  refreshRowingGoalProgress: vi.fn().mockResolvedValue(0)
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
    expect(data.zoneConfiguration).toEqual({ paceDisplayUnit: 'PER_KM', rowing2kSec: 420 })
    expect(data.powerZones[1]).toEqual({ name: 'UT2', min: 175, max: 208 }) // 1:45.0 2k split (302 W)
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
