import { beforeEach, describe, expect, it, vi } from 'vitest'

import { requireAuth } from '../../../../../server/utils/auth-guard'
import { getEffectiveUserId } from '../../../../../server/utils/coaching'
import { getUserLocalDate, getUserTimezone } from '../../../../../server/utils/date'

const { workoutRepositoryMock, prismaMock } = vi.hoisted(() => ({
  workoutRepositoryMock: {
    getForUser: vi.fn()
  },
  prismaMock: {
    plannedWorkout: {
      findMany: vi.fn()
    }
  }
}))

vi.stubGlobal('defineEventHandler', (fn: any) => fn)
vi.stubGlobal('defineRouteMeta', () => {})
vi.stubGlobal('getQuery', (event: any) => event.query || {})
vi.stubGlobal('getHeader', (event: any, name: string) => event.headers?.[name])
vi.stubGlobal('getCookie', (event: any, name: string) => event.cookies?.[name])
vi.stubGlobal('createError', (err: any) => {
  const error = new Error(err.message)
  ;(error as any).statusCode = err.statusCode
  return error
})

vi.mock('../../../../../server/utils/auth-guard', () => ({
  requireAuth: vi.fn()
}))

vi.mock('../../../../../server/utils/coaching', () => ({
  getEffectiveUserId: vi.fn()
}))

vi.mock('../../../../../server/utils/date', async () => {
  const actual = await vi.importActual<typeof import('../../../../../server/utils/date')>(
    '../../../../../server/utils/date'
  )

  return {
    ...actual,
    getUserTimezone: vi.fn(),
    getUserLocalDate: vi.fn()
  }
})

vi.mock('../../../../../server/utils/repositories/workoutRepository', () => ({
  workoutRepository: workoutRepositoryMock
}))

vi.mock('../../../../../server/utils/db', () => ({
  prisma: prismaMock
}))

const getHandler = async () => {
  const mod = await import('../../../../../server/api/stats/monthly-comparison.get')
  return mod.default
}

describe('GET /api/stats/monthly-comparison', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(requireAuth).mockResolvedValue({ id: 'user-1' } as any)
    vi.mocked(getEffectiveUserId).mockResolvedValue('user-1')
    vi.mocked(getUserTimezone).mockResolvedValue('America/New_York')
    vi.mocked(getUserLocalDate).mockReturnValue(new Date('2026-04-08T00:00:00Z'))
    vi.mocked(workoutRepositoryMock.getForUser).mockResolvedValue([] as any)
    vi.mocked(prismaMock.plannedWorkout.findMany).mockResolvedValue([] as any)
  })

  it('uses adjacent local months for labels and completed workout query bounds', async () => {
    const handler = await getHandler()

    const result = await handler({ query: { sport: 'all' } } as any)

    expect(result.currentMonth.name).toBe('April')
    expect(result.lastMonth.name).toBe('March')

    expect(workoutRepositoryMock.getForUser).toHaveBeenNthCalledWith(
      1,
      'user-1',
      expect.objectContaining({
        startDate: new Date('2026-04-01T04:00:00.000Z'),
        endDate: new Date('2026-05-01T03:59:59.999Z')
      })
    )

    expect(workoutRepositoryMock.getForUser).toHaveBeenNthCalledWith(
      2,
      'user-1',
      expect.objectContaining({
        startDate: new Date('2026-03-01T05:00:00.000Z'),
        endDate: new Date('2026-04-01T03:59:59.999Z')
      })
    )

    expect(prismaMock.plannedWorkout.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          date: {
            gte: new Date('2026-04-01T00:00:00.000Z'),
            lte: new Date('2026-04-30T00:00:00.000Z')
          }
        })
      })
    )
  })

  it('summarizes rowing month-to-date with a distance-weighted split', async () => {
    const { summarizeRowing } =
      await import('../../../../../server/api/stats/monthly-comparison.get')
    const tz = 'UTC'
    const result = summarizeRowing(
      [
        // 2000 m in 480 s (2:00) and 6000 m in 1350 s (1:52.5) -> 8000 m in 1830 s = 1:54.4
        {
          date: new Date('2026-04-02T10:00:00Z'),
          type: 'Rowing',
          durationSec: 480,
          distanceMeters: 2000
        },
        {
          date: new Date('2026-04-05T10:00:00Z'),
          type: 'VirtualRowing',
          durationSec: 1350,
          distanceMeters: 6000
        },
        // no time: counts metres and session, not split
        {
          date: new Date('2026-04-06T10:00:00Z'),
          type: 'Rowing',
          durationSec: null,
          distanceMeters: 1000
        },
        // not rowing / after limit day: ignored
        {
          date: new Date('2026-04-03T10:00:00Z'),
          type: 'Ride',
          durationSec: 3600,
          distanceMeters: 30000
        },
        {
          date: new Date('2026-04-20T10:00:00Z'),
          type: 'Rowing',
          durationSec: 600,
          distanceMeters: 2500
        }
      ],
      tz,
      8
    )
    expect(result.meters).toBe(9000)
    expect(result.sessions).toBe(3)
    expect(result.splitSec).toBeCloseTo((1830 / 8000) * 500, 5)
  })

  it('uses moving time from averageSpeed for the rowing split', async () => {
    const { summarizeRowing } =
      await import('../../../../../server/api/stats/monthly-comparison.get')
    const result = summarizeRowing(
      [
        // 3x2000m intervals: 1800 s elapsed incl. rests, 4 m/s moving -> 1500 s -> 2:05.0
        {
          date: new Date('2026-04-02T10:00:00Z'),
          type: 'Rowing',
          durationSec: 1800,
          distanceMeters: 6000,
          averageSpeed: 4
        },
        // no averageSpeed: falls back to durationSec
        {
          date: new Date('2026-04-03T10:00:00Z'),
          type: 'Rowing',
          durationSec: 480,
          distanceMeters: 2000,
          averageSpeed: 0
        }
      ],
      'UTC',
      8
    )
    expect(result.splitSec).toBeCloseTo(((1500 + 480) / 8000) * 500, 5)
  })

  it('returns rowing summaries for both months', async () => {
    vi.mocked(workoutRepositoryMock.getForUser)
      .mockResolvedValueOnce([
        {
          date: new Date('2026-04-03T15:00:00Z'),
          type: 'Rowing',
          durationSec: 470,
          distanceMeters: 2000
        }
      ] as any)
      .mockResolvedValueOnce([
        {
          date: new Date('2026-03-03T15:00:00Z'),
          type: 'Rowing',
          durationSec: 480,
          distanceMeters: 2000
        },
        {
          date: new Date('2026-03-25T15:00:00Z'),
          type: 'Rowing',
          durationSec: 480,
          distanceMeters: 2000
        }
      ] as any)
    const handler = await getHandler()
    const result = await handler({ query: { sport: 'all' } } as any)
    expect(result.rowing.current).toEqual({ meters: 2000, sessions: 1, splitSec: 117.5 })
    // Only last month's days 1..8 count
    expect(result.rowing.last).toEqual({ meters: 2000, sessions: 1, splitSec: 120 })
  })
})
