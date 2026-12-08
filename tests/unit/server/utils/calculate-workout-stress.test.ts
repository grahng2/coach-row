import { beforeEach, describe, expect, it, vi } from 'vitest'
import { prisma } from '../../../../server/utils/db'
import {
  calculateWorkoutStress,
  recalculateStressAfterDate,
  updateNormalizedHr
} from '../../../../server/utils/calculate-workout-stress'
import { calculateATL, calculateCTL } from '../../../../server/utils/training-stress'
import { getPowerThresholdForWorkout, normalizeTSS } from '../../../../server/utils/normalize-tss'
import { workoutStreamRepository } from '../../../../server/utils/repositories/workoutStreamRepository'
import { sportSettingsRepository } from '../../../../server/utils/repositories/sportSettingsRepository'
import { calculateNormalizedHr } from '../../../../server/utils/hr-metrics'

vi.mock('../../../../server/utils/db', () => ({
  prisma: {
    workout: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn()
    },
    user: {
      findUnique: vi.fn()
    }
  }
}))

vi.mock('../../../../server/utils/repositories/sportSettingsRepository', () => ({
  sportSettingsRepository: {
    getForActivityType: vi.fn()
  }
}))

vi.mock('../../../../server/utils/hr-metrics', () => ({
  calculateNormalizedHr: vi.fn()
}))

vi.mock('../../../../server/utils/repositories/workoutStreamRepository', () => ({
  workoutStreamRepository: {
    findByWorkoutId: vi.fn()
  }
}))

vi.mock('../../../../server/utils/normalize-tss', () => ({
  normalizeTSS: vi.fn(),
  getPowerThresholdForWorkout: vi.fn()
}))

describe('calculate-workout-stress', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('uses Intervals raw CTL/ATL as the source of truth for single-workout updates', async () => {
    vi.mocked(prisma.workout.findUnique).mockResolvedValue({
      id: 'w-1',
      date: new Date('2026-03-22T16:00:00.000Z'),
      tss: 51,
      trimp: null,
      ctl: null,
      atl: null,
      source: 'intervals',
      rawJson: {
        icu_ctl: 56.63973,
        icu_atl: 56.731964
      }
    } as any)
    vi.mocked(prisma.workout.update).mockResolvedValue({ id: 'w-1' } as any)

    const result = await calculateWorkoutStress('w-1', 'user-1')

    expect(result).toEqual({
      ctl: 56.63973,
      atl: 56.731964
    })
    expect(prisma.workout.update).toHaveBeenCalledWith({
      where: { id: 'w-1' },
      data: {
        ctl: 56.63973,
        atl: 56.731964
      }
    })
  })

  it('preserves Intervals raw CTL/ATL during bulk recalculation after dedupe', async () => {
    vi.mocked(prisma.workout.findFirst).mockResolvedValue({
      date: new Date('2026-03-07T10:00:00.000Z'),
      ctl: 40,
      atl: 50,
      source: 'strava',
      rawJson: null
    } as any)
    vi.mocked(prisma.workout.findMany).mockResolvedValue([
      {
        id: 'intervals-workout',
        date: new Date('2026-03-08T10:00:00.000Z'),
        source: 'intervals',
        rawJson: { icu_ctl: 55, icu_atl: 65 },
        ctl: 12,
        atl: 14,
        tss: 20,
        trimp: null
      },
      {
        id: 'strava-workout',
        date: new Date('2026-03-09T10:00:00.000Z'),
        source: 'strava',
        rawJson: null,
        ctl: null,
        atl: null,
        tss: 30,
        trimp: null
      }
    ] as any)
    vi.mocked(prisma.workout.update).mockResolvedValue({} as any)

    const updatedCount = await recalculateStressAfterDate(
      'user-1',
      new Date('2026-03-08T15:00:00.000Z')
    )

    expect(updatedCount).toBe(2)
    // Snaps to the start of the UTC day
    expect(vi.mocked(prisma.workout.findMany).mock.calls[0]![0]!.where!.date).toEqual({
      gte: new Date('2026-03-08T00:00:00.000Z')
    })
    expect(prisma.workout.update).toHaveBeenNthCalledWith(1, {
      where: { id: 'intervals-workout' },
      data: { ctl: 55, atl: 65 }
    })
    expect(prisma.workout.update).toHaveBeenNthCalledWith(2, {
      where: { id: 'strava-workout' },
      data: { ctl: calculateCTL(55, 30), atl: calculateATL(65, 30) }
    })
  })

  it('decays across rest days and sums workouts on the same day', async () => {
    vi.mocked(prisma.workout.findFirst).mockResolvedValue({
      date: new Date('2026-10-07T15:00:00.000Z'),
      ctl: 15,
      atl: 88,
      source: 'garmin',
      rawJson: null
    } as any)
    vi.mocked(prisma.workout.findMany).mockResolvedValue([
      { id: 'a', date: new Date('2026-10-25T08:00:00.000Z'), tss: 20, source: 'manual' },
      { id: 'b', date: new Date('2026-10-25T18:00:00.000Z'), tss: 18, source: 'manual' }
    ] as any)
    vi.mocked(prisma.workout.update).mockResolvedValue({} as any)

    await recalculateStressAfterDate('user-1', new Date('2026-10-25T08:00:00.000Z'))

    // 17 rest days (10-08..10-24), then one step with 38 TSS; both workouts share it.
    const atl = calculateATL(88 * (6 / 7) ** 17, 38)
    const calls = vi.mocked(prisma.workout.update).mock.calls.map((c) => c[0].data as any)
    expect(calls).toHaveLength(2)
    expect(calls[0].atl).toBeCloseTo(atl, 6)
    expect(calls[1].atl).toBeCloseTo(atl, 6)
    expect(calls[0].atl).toBeLessThan(15) // was ~81 with one step per workout
  })

  it('does not compute power TSS for a run without a run power threshold', async () => {
    vi.mocked(prisma.workout.findUnique)
      .mockResolvedValueOnce({
        id: 'run-1',
        date: new Date('2026-12-05T17:28:00.000Z'),
        type: 'Run',
        durationSec: 1935,
        normalizedPower: 414,
        tss: null,
        trimp: null,
        ctl: null,
        atl: null,
        source: 'garmin',
        rawJson: null
      } as any)
      .mockResolvedValueOnce({ ctl: 1, atl: 2 } as any)
    vi.mocked(getPowerThresholdForWorkout).mockResolvedValue(null)
    vi.mocked(normalizeTSS).mockResolvedValue({ tss: 40, source: 'estimated' } as any)
    vi.mocked(prisma.workout.findFirst).mockResolvedValue(null)
    vi.mocked(prisma.workout.findMany).mockResolvedValue([])

    const result = await calculateWorkoutStress('run-1', 'user-1')

    expect(getPowerThresholdForWorkout).toHaveBeenCalledWith('user-1', 'Run')
    expect(workoutStreamRepository.findByWorkoutId).not.toHaveBeenCalled()
    expect(normalizeTSS).toHaveBeenCalledWith('run-1', 'user-1', false)
    expect(result).toEqual({ ctl: 1, atl: 2 })
  })

  it('overwrites stale stored ctl/atl of non-Intervals workouts', async () => {
    vi.mocked(prisma.workout.findUnique)
      .mockResolvedValueOnce({
        id: 'm-1',
        date: new Date('2026-10-25T00:00:00.000Z'),
        type: 'Rowing',
        tss: 38,
        trimp: null,
        ctl: 15.2,
        atl: 80.7,
        source: 'manual',
        rawJson: null
      } as any)
      .mockResolvedValueOnce({ ctl: 0.9, atl: 5.4 } as any)
    vi.mocked(prisma.workout.findFirst).mockResolvedValue(null)
    vi.mocked(prisma.workout.findMany).mockResolvedValue([
      {
        id: 'm-1',
        date: new Date('2026-10-25T00:00:00.000Z'),
        tss: 38,
        ctl: 15.2,
        atl: 80.7,
        source: 'manual',
        rawJson: null
      }
    ] as any)
    vi.mocked(prisma.workout.update).mockResolvedValue({} as any)

    await calculateWorkoutStress('m-1', 'user-1')

    expect(prisma.workout.update).toHaveBeenCalledWith({
      where: { id: 'm-1' },
      data: { ctl: calculateCTL(0, 38), atl: calculateATL(0, 38) }
    })
  })

  it('updateNormalizedHr writes normalizedHr with the sport profile max HR', async () => {
    vi.mocked(sportSettingsRepository.getForActivityType).mockResolvedValue({
      maxHr: 197,
      restingHr: null
    } as any)
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      maxHr: 190,
      restingHr: 50,
      sex: 'M'
    } as any)
    vi.mocked(calculateNormalizedHr).mockReturnValue(142)

    const result = await updateNormalizedHr('w-hr', 'user-1', 'Rowing', {
      heartrate: [120, 130, 140],
      time: [0, 1, 2]
    })

    expect(result).toBe(142)
    expect(sportSettingsRepository.getForActivityType).toHaveBeenCalledWith('user-1', 'Rowing')
    expect(calculateNormalizedHr).toHaveBeenCalledWith([120, 130, 140], [0, 1, 2], {
      maxHr: 197,
      restingHr: 50,
      sex: 'M'
    })
    expect(prisma.workout.update).toHaveBeenCalledWith({
      where: { id: 'w-hr' },
      data: { normalizedHr: 142 }
    })
  })

  it('updateNormalizedHr does nothing without an HR stream', async () => {
    const result = await updateNormalizedHr('w-nohr', 'user-1', 'Ride', { watts: [100] } as any)

    expect(result).toBeUndefined()
    expect(calculateNormalizedHr).not.toHaveBeenCalled()
    expect(prisma.workout.update).not.toHaveBeenCalled()
  })
})
