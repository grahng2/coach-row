import { beforeEach, describe, expect, it, vi } from 'vitest'

import { prisma } from '../../../../server/utils/db'
import {
  linkWorkoutToPlanned,
  unlinkWorkoutFromPlanned
} from '../../../../server/utils/workout-link'

const tx = {
  workout: { update: vi.fn(), count: vi.fn() },
  plannedWorkout: { update: vi.fn() }
}

vi.mock('../../../../server/utils/db', () => ({
  prisma: {
    workout: { findFirst: vi.fn() },
    plannedWorkout: { findFirst: vi.fn() },
    $transaction: vi.fn(async (fn: any) => fn(tx))
  }
}))
vi.mock('../../../../server/utils/date', () => ({
  formatDateUTC: (d: Date) => d.toISOString().slice(0, 10),
  formatUserDate: (d: Date) => d.toISOString().slice(0, 10),
  getUserTimezone: vi.fn(async () => 'UTC')
}))
vi.mock('../../../../server/utils/nutrition/feature', () => ({
  isNutritionTrackingEnabled: vi.fn(async () => false)
}))
vi.mock('../../../../server/utils/services/metabolicService', () => ({
  metabolicService: { calculateFuelingPlanForDate: vi.fn() }
}))

const day = new Date('2026-12-07T08:00:00Z')

describe('workout-link', () => {
  beforeEach(() => vi.clearAllMocks())

  it('rejects different days without writing', async () => {
    vi.mocked(prisma.workout.findFirst).mockResolvedValue({ id: 'w', date: day } as any)
    vi.mocked(prisma.plannedWorkout.findFirst).mockResolvedValue({
      id: 'p',
      date: new Date('2026-12-08T00:00:00Z')
    } as any)
    await expect(linkWorkoutToPlanned('u', 'w', 'p')).rejects.toMatchObject({ statusCode: 400 })
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('relinks: completes the new planned workout and resets the old one', async () => {
    vi.mocked(prisma.workout.findFirst).mockResolvedValue({
      id: 'w',
      date: day,
      plannedWorkoutId: 'old'
    } as any)
    vi.mocked(prisma.plannedWorkout.findFirst).mockResolvedValue({
      id: 'p',
      date: new Date('2026-12-07T00:00:00Z')
    } as any)
    tx.workout.count.mockResolvedValue(0)

    const res = await linkWorkoutToPlanned('u', 'w', 'p')

    expect(res.previousPlannedWorkoutId).toBe('old')
    expect(tx.workout.update).toHaveBeenCalledWith({
      where: { id: 'w' },
      data: { plannedWorkoutId: 'p' }
    })
    expect(tx.plannedWorkout.update).toHaveBeenCalledWith({
      where: { id: 'p' },
      data: { completed: true, completionStatus: 'COMPLETED' }
    })
    expect(tx.plannedWorkout.update).toHaveBeenCalledWith({
      where: { id: 'old' },
      data: { completed: false, completionStatus: 'PENDING' }
    })
  })

  it('unlink keeps the planned workout completed when another workout is linked', async () => {
    vi.mocked(prisma.workout.findFirst).mockResolvedValue({
      id: 'w',
      date: day,
      plannedWorkoutId: 'p'
    } as any)
    tx.workout.count.mockResolvedValue(1)

    const res = await unlinkWorkoutFromPlanned('u', 'w')

    expect(res.plannedWorkoutId).toBe('p')
    expect(tx.workout.update).toHaveBeenCalledWith({
      where: { id: 'w' },
      data: { plannedWorkoutId: null }
    })
    expect(tx.plannedWorkout.update).not.toHaveBeenCalled()
  })
})
