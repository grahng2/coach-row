import { describe, it, expect, vi, beforeEach } from 'vitest'
import { profileExtrasTools } from '../../../../../server/utils/ai-tools/profile-extras'
import { prisma } from '../../../../../server/utils/db'
import { dispatchTask } from '../../../../../server/utils/task-dispatcher'
import { checkQuota } from '../../../../../server/utils/quotas/engine'
import { attachStreamsToWorkouts } from '../../../../../server/utils/repositories/workoutStreamRepository'

vi.mock('../../../../../server/utils/db', () => ({
  prisma: {
    sportSettings: { findFirst: vi.fn(), delete: vi.fn() },
    goal: { count: vi.fn() },
    workout: { findMany: vi.fn() }
  }
}))
vi.mock('../../../../../server/utils/task-dispatcher', () => ({
  dispatchTask: vi.fn(async () => ({ id: 'run1' }))
}))
vi.mock('../../../../../server/utils/task-run-events', () => ({
  publishTaskRunStartedEvent: vi.fn()
}))
vi.mock('../../../../../server/utils/quotas/engine', () => ({ checkQuota: vi.fn() }))
vi.mock('../../../../../server/utils/repositories/workoutStreamRepository', () => ({
  attachStreamsToWorkouts: vi.fn()
}))
vi.mock('../../../../../server/utils/repositories/activityRecommendationRepository', () => ({
  activityRecommendationRepository: {
    createProcessingPlaceholder: vi.fn(async () => ({ id: 'rec1' }))
  }
}))
vi.mock('../../../../../server/utils/date', async (orig) => ({
  ...(await orig<any>()),
  getUserTimezone: vi.fn(async () => 'UTC')
}))

const opts = { toolCallId: '1', messages: [] } as any
const tools = profileExtrasTools('u1', 'UTC', {} as any)
const exec = (name: keyof typeof tools, args: any) => (tools[name] as any).execute(args, opts)

beforeEach(() => vi.clearAllMocks())

describe('profileExtrasTools', () => {
  it('delete_sport_settings refuses the Default profile', async () => {
    vi.mocked(prisma.sportSettings.findFirst).mockResolvedValue({
      id: 's1',
      name: 'Default',
      isDefault: true
    } as any)
    const res = await exec('delete_sport_settings', { sport_settings_id: 's1' })
    expect(res.error).toMatch(/default/i)
    expect(prisma.sportSettings.delete).not.toHaveBeenCalled()
  })

  it('delete_sport_settings deletes only the user profile', async () => {
    vi.mocked(prisma.sportSettings.findFirst).mockResolvedValue({
      id: 's2',
      name: 'Run',
      isDefault: false
    } as any)
    const res = await exec('delete_sport_settings', { sport_settings_id: 's2' })
    expect(prisma.sportSettings.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 's2', userId: 'u1' } })
    )
    expect(prisma.sportSettings.delete).toHaveBeenCalledWith({ where: { id: 's2' } })
    expect(res).toEqual({ success: true, deleted: { id: 's2', name: 'Run' } })
  })

  it('detect_sport_settings returns a detected FTP without saving', async () => {
    vi.mocked(prisma.sportSettings.findFirst).mockResolvedValue({
      id: 's1',
      name: 'Bike',
      types: ['Ride'],
      ftp: 200,
      lthr: null,
      maxHr: null,
      thresholdPace: null,
      zoneConfiguration: null
    } as any)
    vi.mocked(prisma.workout.findMany).mockResolvedValue([])
    const time = Array.from({ length: 1300 }, (_, i) => i)
    vi.mocked(attachStreamsToWorkouts).mockResolvedValue([
      {
        id: 'w1',
        title: 'Ride',
        date: new Date(),
        type: 'Ride',
        durationSec: 1300,
        maxHr: null,
        streams: { time, watts: time.map(() => 300) }
      }
    ] as any)
    const res = await exec('detect_sport_settings', { sport_settings_id: 's1' })
    expect(res.lookbackDays).toBe(56)
    expect(res.detections.ftp).toMatchObject({ detected: true, oldValue: 200, newValue: 285 })
    expect(prisma.sportSettings.delete).not.toHaveBeenCalled()
  })

  it('review_goals errors without active goals; suggest_goals starts the task', async () => {
    vi.mocked(prisma.goal.count).mockResolvedValue(0)
    expect((await exec('review_goals', {})).error).toMatch(/No active goals/)
    expect(dispatchTask).not.toHaveBeenCalled()

    const res = await exec('suggest_goals', {})
    expect(res).toMatchObject({ success: true, jobId: 'run1' })
    expect(dispatchTask).toHaveBeenCalledWith('suggest-goals', { userId: 'u1' }, expect.anything())
  })

  it('refresh_recommendation passes feedback and surfaces quota errors', async () => {
    const res = await exec('refresh_recommendation', { user_feedback: 'tired' })
    expect(res).toMatchObject({ success: true, recommendationId: 'rec1' })
    expect(dispatchTask).toHaveBeenCalledWith(
      'recommend-today-activity',
      expect.objectContaining({ userId: 'u1', recommendationId: 'rec1', userFeedback: 'tired' }),
      expect.anything()
    )

    vi.mocked(checkQuota).mockRejectedValueOnce({ statusCode: 429, message: 'Limit reached' })
    expect((await exec('refresh_recommendation', {})).error).toBe('Limit reached')

    await exec('refresh_recommendation', { scope: 'profile' })
    expect(dispatchTask).toHaveBeenLastCalledWith(
      'generate-recommendations',
      { userId: 'u1' },
      expect.anything()
    )
  })
})
