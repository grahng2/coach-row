import { describe, it, expect, vi, beforeEach } from 'vitest'
import { goalTools, parseGoalValue } from '../../../../../server/utils/ai-tools/goals'
import { prisma } from '../../../../../server/utils/db'
import {
  computeRowingGoalValue,
  refreshRowingGoalProgress
} from '../../../../../server/utils/services/rowingGoalService'

vi.mock('../../../../../server/utils/db', () => ({
  prisma: {
    goal: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn()
    },
    event: { findMany: vi.fn() }
  }
}))
vi.mock('../../../../../server/utils/services/rowingGoalService', () => ({
  computeRowingGoalValue: vi.fn(),
  refreshRowingGoalProgress: vi.fn()
}))
vi.mock('../../../../../server/utils/date', async (orig) => ({
  ...(await orig<any>()),
  getUserTimezone: vi.fn(async () => 'UTC')
}))

const opts = { toolCallId: '1', messages: [] } as any
const goal = {
  id: 'g1',
  title: 'Sub-7 2k',
  type: 'PERFORMANCE',
  status: 'ACTIVE',
  priority: 'HIGH',
  description: null,
  metric: 'ROWING_TEST_2K',
  targetValue: 415,
  startValue: 430,
  currentValue: 422.5,
  targetDate: new Date('2027-03-01T00:00:00Z'),
  events: []
}

describe('goal chat tools', () => {
  const tools = goalTools('user-1', 'UTC', { aiRequireToolApproval: true } as any)
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(refreshRowingGoalProgress).mockResolvedValue(0)
  })

  it('parses rowing times and plain numbers', () => {
    expect(parseGoalValue('ROWING_TEST_2K', '6:55.0')).toBe(415)
    expect(parseGoalValue('ROWING_TEST_2K', 415)).toBe(415)
    expect(parseGoalValue('weight_kg', '72,5')).toBe(72.5)
    expect(parseGoalValue('ROWING_TEST_2K', 'soon')).toBeNaN()
    expect(parseGoalValue('ROWING_TEST_2K', undefined)).toBeUndefined()
  })

  it('get_goals refreshes rowing progress and formats split + progress', async () => {
    vi.mocked(prisma.goal.findMany).mockResolvedValue([goal] as any)
    const res: any = await tools.get_goals.execute!({ status: 'ACTIVE' }, opts)
    expect(refreshRowingGoalProgress).toHaveBeenCalledWith('user-1')
    expect(prisma.goal.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user-1', status: 'ACTIVE' } })
    )
    expect(res.goals[0]).toMatchObject({
      target: expect.stringMatching(/^6:55\.0 \(1:43\.8 \/500m · \d+ W\)$/),
      progress_pct: 50,
      target_date: '2027-03-01'
    })
  })

  it('create_goal parses "m:ss.t" and seeds start/current from rowing data', async () => {
    vi.mocked(computeRowingGoalValue).mockResolvedValue(430)
    vi.mocked(prisma.goal.create).mockResolvedValue({ id: 'g1' } as any)
    vi.mocked(prisma.goal.findFirst).mockResolvedValue(goal as any)
    const res: any = await tools.create_goal.execute!(
      {
        type: 'PERFORMANCE',
        title: 'Sub-7 2k',
        metric: 'ROWING_TEST_2K',
        target_value: '6:55.0',
        target_date: '2027-03-01'
      },
      opts
    )
    const data = vi.mocked(prisma.goal.create).mock.calls[0]![0].data as any
    expect(data).toMatchObject({
      userId: 'user-1',
      targetValue: 415,
      startValue: 430,
      currentValue: 430,
      priority: 'MEDIUM'
    })
    expect(res.success).toBe(true)
  })

  it('create_goal rejects EVENT goals without events and unparseable values', async () => {
    const r1: any = await tools.create_goal.execute!({ type: 'EVENT', title: 'Race' }, opts)
    expect(r1.error).toMatch(/at least one event/)
    const r2: any = await tools.create_goal.execute!(
      { type: 'PERFORMANCE', title: 'x', metric: 'ROWING_TEST_2K', target_value: 'fast' },
      opts
    )
    expect(r2.error).toMatch(/Could not parse target_value/)
    expect(prisma.goal.create).not.toHaveBeenCalled()
  })

  it('create_goal refuses to link events the user does not own', async () => {
    vi.mocked(prisma.event.findMany).mockResolvedValue([] as any)
    const res: any = await tools.create_goal.execute!(
      { type: 'EVENT', title: 'Race', event_ids: ['other'] },
      opts
    )
    expect(res.error).toMatch(/Not authorized/)
    expect(prisma.goal.create).not.toHaveBeenCalled()
  })

  it('update_goal checks ownership and parses the target against the stored metric', async () => {
    vi.mocked(prisma.goal.findFirst).mockResolvedValueOnce(null)
    const miss: any = await tools.update_goal.execute!({ goal_id: 'x', title: 'y' }, opts)
    expect(miss.error).toBe('Goal not found')

    vi.mocked(prisma.goal.findFirst)
      .mockResolvedValueOnce({ metric: 'ROWING_TEST_2K' } as any)
      .mockResolvedValueOnce(goal as any)
    vi.mocked(prisma.goal.findUnique).mockResolvedValue({ ...goal, userId: 'user-1' } as any)
    vi.mocked(prisma.goal.update).mockResolvedValue(goal as any)
    const res: any = await tools.update_goal.execute!(
      { goal_id: 'g1', target_value: '6:50.0', status: 'ACTIVE' },
      opts
    )
    expect(res.success).toBe(true)
    const data = vi.mocked(prisma.goal.update).mock.calls[0]![0].data as any
    expect(data.targetValue).toBe(410)
    expect(data.status).toBe('ACTIVE')
    expect(data.userId).toBeUndefined()
  })

  it("delete_goal won't delete another user's goal", async () => {
    vi.mocked(prisma.goal.findUnique).mockResolvedValue({ userId: 'someone-else' } as any)
    const res: any = await tools.delete_goal.execute!({ goal_id: 'g1' }, opts)
    expect(res.error).toBe('Goal not found')
    expect(prisma.goal.delete).not.toHaveBeenCalled()

    vi.mocked(prisma.goal.findUnique).mockResolvedValue({ userId: 'user-1' } as any)
    expect(await tools.delete_goal.execute!({ goal_id: 'g1' }, opts)).toEqual({
      success: true,
      deleted_goal_id: 'g1'
    })
  })

  it('writes need approval when the user setting requires it', async () => {
    const open = goalTools('user-1', 'UTC', { aiRequireToolApproval: false } as any)
    const fn = (t: any) => t.needsApproval({}, opts)
    expect(await fn(tools.create_goal)).toBe(true)
    expect(await fn(open.update_goal)).toBe(false)
  })
})
