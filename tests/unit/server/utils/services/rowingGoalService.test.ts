import { beforeEach, describe, expect, it, vi } from 'vitest'

import { refreshRowingGoalProgress } from '../../../../../server/utils/services/rowingGoalService'

const db = vi.hoisted(() => ({
  goal: { findMany: vi.fn(), update: vi.fn() },
  metricHistory: { aggregate: vi.fn() },
  workout: { findMany: vi.fn() },
  user: { findUnique: vi.fn() }
}))
vi.mock('../../../../../server/utils/db', () => ({ prisma: db }))

const created = new Date('2026-11-01T00:00:00Z')
const now = new Date('2026-12-04T12:00:00Z') // Friday
const goal = (
  id: string,
  metric: string,
  currentValue: number | null = null,
  startValue: number | null = null
) => ({
  id,
  metric,
  startValue,
  currentValue,
  createdAt: created
})
const agg = (min: number | null, max: number | null) => ({
  _min: { value: min },
  _max: { value: max }
})
const updates = () =>
  Object.fromEntries(db.goal.update.mock.calls.map(([a]) => [a.where.id, a.data.currentValue]))

describe('refreshRowingGoalProgress', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.user.findUnique.mockResolvedValue({ timezone: 'UTC' })
  })

  it('uses the best test since the goal was created (min time, max distance)', async () => {
    db.goal.findMany.mockResolvedValue([
      goal('g2k', 'ROWING_TEST_2K'),
      goal('g30', 'ROWING_TEST_30MIN')
    ])
    db.metricHistory.aggregate.mockImplementation(({ where }) =>
      where.type === 'ROWING_TEST_2K' ? agg(415, 430) : agg(7000, 7600)
    )
    expect(await refreshRowingGoalProgress('u1', now)).toBe(2)
    expect(updates()).toEqual({ g2k: 415, g30: 7600 })
    expect(db.metricHistory.aggregate.mock.calls[0]![0].where.date).toEqual({ gte: created })
  })

  it('falls back to the best ever test and skips unchanged values', async () => {
    db.goal.findMany.mockResolvedValue([goal('g', 'ROWING_TEST_2K', 420)])
    db.metricHistory.aggregate
      .mockResolvedValueOnce(agg(null, null)) // none since creation
      .mockResolvedValueOnce(agg(420, 440))
    expect(await refreshRowingGoalProgress('u1', now)).toBe(0)
    expect(db.metricHistory.aggregate.mock.calls[1]![0].where.date).toBeUndefined()
    expect(db.goal.update).not.toHaveBeenCalled()
  })

  it('never lets a slower test overwrite a faster start value (e.g. entered by hand)', async () => {
    db.goal.findMany.mockResolvedValue([
      goal('slow', 'ROWING_TEST_2K', 367.5, 367.5),
      goal('watts', 'ROWING_2K_WATTS', 451, 451) // 6:07.5 ≈ 451 W, 6:30 ≈ 378 W
    ])
    db.metricHistory.aggregate.mockResolvedValue(agg(390, 390)) // 6:30.0, slower than 6:07.5
    expect(await refreshRowingGoalProgress('u1', now)).toBe(0)
    expect(db.goal.update).not.toHaveBeenCalled()
  })

  it('a faster test still updates a goal with a start value', async () => {
    db.goal.findMany.mockResolvedValue([goal('fast', 'ROWING_TEST_2K', 367.5, 367.5)])
    db.metricHistory.aggregate.mockResolvedValue(agg(360, 390))
    await refreshRowingGoalProgress('u1', now)
    expect(updates()).toEqual({ fast: 360 })
  })

  it('derives 2k watts from the best 2k', async () => {
    db.goal.findMany.mockResolvedValue([goal('w', 'ROWING_2K_WATTS')])
    db.metricHistory.aggregate.mockResolvedValue(agg(420, 420)) // 1:45.0 /500m
    await refreshRowingGoalProgress('u1', now)
    expect(updates()).toEqual({ w: 302 })
  })

  it('sums rowing metres/sessions for the current week, month and since creation', async () => {
    db.goal.findMany.mockResolvedValue([
      goal('wk', 'ROWING_METERS_WEEK'),
      goal('mo', 'ROWING_METERS_MONTH'),
      goal('tot', 'ROWING_METERS_TOTAL'),
      goal('ses', 'ROWING_SESSIONS_WEEK')
    ])
    db.workout.findMany.mockResolvedValue([
      { type: 'Rowing', distanceMeters: 10000.4 },
      { type: 'Ride', distanceMeters: 40000 },
      { type: 'VirtualRow', distanceMeters: 5000 }
    ])
    await refreshRowingGoalProgress('u1', now)
    expect(updates()).toEqual({ wk: 15000, mo: 15000, tot: 15000, ses: 2 })
    const since = db.workout.findMany.mock.calls.map(([a]) => a.where.date.gte.toISOString())
    expect(since).toEqual([
      '2026-11-30T00:00:00.000Z', // ISO week starts Monday
      '2026-12-01T00:00:00.000Z',
      created.toISOString(),
      '2026-11-30T00:00:00.000Z'
    ])
  })

  it('uses the user timezone for period starts', async () => {
    db.user.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' })
    db.goal.findMany.mockResolvedValue([goal('mo', 'ROWING_METERS_MONTH')])
    db.workout.findMany.mockResolvedValue([])
    await refreshRowingGoalProgress('u1', now)
    expect(db.workout.findMany.mock.calls[0]![0].where.date.gte.toISOString()).toBe(
      '2026-11-30T23:00:00.000Z'
    )
  })

  it('does nothing without rowing goals', async () => {
    db.goal.findMany.mockResolvedValue([])
    expect(await refreshRowingGoalProgress('u1', now)).toBe(0)
    expect(db.user.findUnique).not.toHaveBeenCalled()
  })
})
