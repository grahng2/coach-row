import { describe, it, expect, vi, beforeEach } from 'vitest'
import { planLifecycleTools } from '../../../../../server/utils/ai-tools/plan-lifecycle'
import { prisma } from '../../../../../server/utils/db'
import { trainingPlanRepository } from '../../../../../server/utils/repositories/trainingPlanRepository'
import { dispatchTask } from '../../../../../server/utils/task-dispatcher'
import {
  createPlannedWorkoutForUser,
  deletePlannedWorkoutForUser
} from '../../../../../server/utils/planned-workout-service'

vi.mock('../../../../../server/utils/db', () => ({
  prisma: {
    trainingPlan: { findMany: vi.fn(), findFirst: vi.fn() },
    plannedWorkout: { updateMany: vi.fn(), deleteMany: vi.fn(), findMany: vi.fn() }
  }
}))
vi.mock('../../../../../server/utils/repositories/trainingPlanRepository', () => ({
  trainingPlanRepository: {
    getById: vi.fn(),
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    archiveAllExcept: vi.fn(),
    cleanupWorkouts: vi.fn()
  }
}))
vi.mock('../../../../../server/utils/repositories/sportSettingsRepository', () => ({
  sportSettingsRepository: { getForActivityType: vi.fn(async () => ({})) }
}))
vi.mock('../../../../../server/utils/canonical-planned-workout-write', () => ({
  buildTemplateStructureWriteData: vi.fn(() => ({ data: {} }))
}))
vi.mock('../../../../../server/utils/task-dispatcher', () => ({ dispatchTask: vi.fn() }))
vi.mock('../../../../../server/utils/planned-workout-service', () => ({
  createPlannedWorkoutForUser: vi.fn(),
  deletePlannedWorkoutForUser: vi.fn()
}))
vi.mock('../../../../../server/utils/date', () => ({
  getUserTimezone: vi.fn(async () => 'UTC'),
  getUserLocalDate: vi.fn(() => new Date('2026-12-07T00:00:00Z'))
}))

const opts = { toolCallId: '1', messages: [] } as any
const repo = vi.mocked(trainingPlanRepository)

describe('plan lifecycle chat tools', () => {
  const tools = planLifecycleTools('user-1', 'UTC', { aiRequireToolApproval: true } as any)
  beforeEach(() => vi.clearAllMocks())

  it('lists plans with week counts', async () => {
    vi.mocked(prisma.trainingPlan.findMany).mockResolvedValue([
      {
        id: 'p1',
        name: 'Spring',
        status: 'DRAFT',
        isTemplate: false,
        startDate: new Date('2027-01-04T00:00:00Z'),
        targetDate: null,
        goal: { title: 'Sub-7' },
        blocks: [{ durationWeeks: 4 }, { durationWeeks: 3 }]
      }
    ] as any)
    const res: any = await tools.list_training_plans.execute!({ status: 'DRAFT' }, opts)
    expect(prisma.trainingPlan.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user-1', status: 'DRAFT', isTemplate: false } })
    )
    expect(res.plans[0]).toMatchObject({
      id: 'p1',
      start_date: '2027-01-04',
      goal: 'Sub-7',
      weeks: 7
    })
  })

  it('mutating tools follow the approval setting', async () => {
    expect(await (tools.delete_training_plan as any).needsApproval()).toBe(true)
  })

  it('activates a draft: archives others, scopes anchors, dispatches one task per block', async () => {
    repo.getById.mockResolvedValue({
      id: 'p1',
      status: 'DRAFT',
      isTemplate: false,
      blocks: [{ id: 'b1' }, { id: 'b2' }]
    } as any)
    repo.list.mockResolvedValue([{ id: 'old', isTemplate: false }] as any)
    const res: any = await tools.activate_training_plan.execute!(
      { plan_id: 'p1', start_date: '2027-01-04' },
      opts
    )
    expect(res).toEqual({ success: true, planId: 'p1' })
    expect(repo.getById).toHaveBeenCalledWith('p1', 'user-1', expect.anything())
    expect(repo.cleanupWorkouts).toHaveBeenCalledWith(
      'user-1',
      'old',
      new Date('2027-01-04T00:00:00Z')
    )
    expect(repo.archiveAllExcept).toHaveBeenCalledWith('user-1', 'p1')
    expect(repo.update).toHaveBeenCalledWith('p1', 'user-1', {
      status: 'ACTIVE',
      startDate: new Date('2027-01-04T00:00:00Z')
    })
    expect(dispatchTask).toHaveBeenCalledTimes(2)
  })

  it("returns an error for another user's plan", async () => {
    repo.getById.mockResolvedValue(null)
    expect(await tools.activate_training_plan.execute!({ plan_id: 'x' }, opts)).toEqual({
      error: 'Plan not found'
    })
    expect(await tools.abandon_training_plan.execute!({ plan_id: 'x' }, opts)).toEqual({
      error: 'Plan not found'
    })
  })

  it('rejects an invalid start date', async () => {
    repo.getById.mockResolvedValue({
      id: 'p1',
      status: 'DRAFT',
      isTemplate: false,
      blocks: []
    } as any)
    const res: any = await tools.activate_training_plan.execute!(
      { plan_id: 'p1', start_date: 'soon' },
      opts
    )
    expect(res.error).toBe('Invalid start date.')
    expect(repo.archiveAllExcept).not.toHaveBeenCalled()
  })

  it('abandons a plan from local today', async () => {
    repo.getById.mockResolvedValue({ id: 'p1' } as any)
    repo.cleanupWorkouts.mockResolvedValue({ count: 5 } as any)
    const res: any = await tools.abandon_training_plan.execute!({ plan_id: 'p1' }, opts)
    expect(repo.update).toHaveBeenCalledWith('p1', 'user-1', { status: 'ABANDONED' })
    expect(repo.cleanupWorkouts).toHaveBeenCalledWith(
      'user-1',
      'p1',
      new Date('2026-12-07T00:00:00Z')
    )
    expect(res.deletedWorkouts).toBe(5)
  })

  it('refuses to delete an active plan, deletes a draft', async () => {
    repo.getById.mockResolvedValue({ id: 'p1', status: 'ACTIVE', isTemplate: false } as any)
    const res: any = await tools.delete_training_plan.execute!({ plan_id: 'p1' }, opts)
    expect(res.error).toMatch(/Only drafts or templates/)
    expect(repo.delete).not.toHaveBeenCalled()

    repo.getById.mockResolvedValue({ id: 'p1', status: 'DRAFT', isTemplate: false } as any)
    expect(await tools.delete_training_plan.execute!({ plan_id: 'p1' }, opts)).toEqual({
      success: true
    })
    expect(repo.delete).toHaveBeenCalledWith('p1', 'user-1')
  })

  it('applies an owned template onto the calendar', async () => {
    vi.mocked(prisma.trainingPlan.findFirst).mockResolvedValue({
      blocks: [
        {
          order: 0,
          durationWeeks: 1,
          weeks: [{ weekNumber: 1, workouts: [{ dayIndex: 2, title: 'UT2' }] }]
        },
        {
          order: 1,
          durationWeeks: 1,
          weeks: [{ weekNumber: 1, workouts: [{ dayIndex: 0, title: 'AT' }] }]
        }
      ]
    } as any)
    vi.mocked(prisma.plannedWorkout.findMany).mockResolvedValue([{ id: 'w1' }] as any)
    const res: any = await tools.apply_library_plan.execute!(
      { plan_id: 't1', start_date: '2027-01-04', replace_future_workouts: true },
      opts
    )
    expect(prisma.trainingPlan.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 't1', userId: 'user-1', isTemplate: true } })
    )
    expect(deletePlannedWorkoutForUser).toHaveBeenCalledWith('user-1', 'w1')
    const dates = vi.mocked(createPlannedWorkoutForUser).mock.calls.map((c: any) => c[1].date)
    expect(dates).toEqual(['2027-01-06T00:00:00.000Z', '2027-01-11T00:00:00.000Z'])
    expect(res).toMatchObject({ success: true, createdCount: 2, deletedCount: 1 })
  })

  it('apply_library_plan errors when the template is not the user’s', async () => {
    vi.mocked(prisma.trainingPlan.findFirst).mockResolvedValue(null)
    expect(
      await tools.apply_library_plan.execute!({ plan_id: 't1', start_date: '2027-01-04' }, opts)
    ).toEqual({ error: 'Template not found.' })
  })
})
