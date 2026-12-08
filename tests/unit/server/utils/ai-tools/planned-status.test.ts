import { beforeEach, describe, expect, it, vi } from 'vitest'
import { plannedStatusTools } from '../../../../../server/utils/ai-tools/planned-status'
import { prisma } from '../../../../../server/utils/db'
import { plannedWorkoutRepository } from '../../../../../server/utils/repositories/plannedWorkoutRepository'
import { enqueuePlannedWorkoutStructureGeneration } from '../../../../../server/utils/planned-workout-structure-trigger'
import { deletePlannedWorkoutForUser } from '../../../../../server/utils/planned-workout-service'
import { publishActivityEvent } from '../../../../../server/utils/activity-realtime'

vi.mock('../../../../../server/utils/db', () => ({
  prisma: {
    workout: { findFirst: vi.fn() },
    plannedWorkout: { findFirst: vi.fn(), update: vi.fn(), deleteMany: vi.fn() }
  }
}))
vi.mock('../../../../../server/utils/repositories/plannedWorkoutRepository', () => ({
  plannedWorkoutRepository: { getById: vi.fn(), update: vi.fn(), list: vi.fn() }
}))
vi.mock('../../../../../server/utils/repositories/workoutRepository', () => ({
  workoutRepository: { getById: vi.fn(), update: vi.fn() }
}))
vi.mock('../../../../../server/utils/activity-realtime', () => ({
  publishActivityEvent: vi.fn()
}))
vi.mock('../../../../../server/utils/nutrition/feature', () => ({
  isNutritionTrackingEnabled: vi.fn(async () => false)
}))
vi.mock('../../../../../server/utils/services/metabolicService', () => ({
  metabolicService: { calculateFuelingPlanForDate: vi.fn() }
}))
vi.mock('../../../../../server/utils/planned-workout-structure-trigger', () => ({
  enqueuePlannedWorkoutStructureGeneration: vi.fn()
}))
vi.mock('../../../../../server/utils/planned-workout-service', () => ({
  deletePlannedWorkoutForUser: vi.fn()
}))
vi.mock('../../../../../server/utils/canonical-planned-workout-write', () => ({
  writeCanonicalPlannedWorkoutStructure: vi.fn()
}))

const opts = { toolCallId: '1', messages: [] } as any
const pw = (id: string, date: string, completionStatus = 'PENDING') => ({
  id,
  date: new Date(`${date}T00:00:00Z`),
  title: id,
  type: 'Rowing',
  completed: completionStatus === 'COMPLETED',
  completionStatus
})

describe('planned status chat tools', () => {
  const tools = plannedStatusTools('u1', 'Europe/Stockholm', {
    aiRequireToolApproval: true
  } as any)
  beforeEach(() => vi.clearAllMocks())

  it('skips an owned planned workout and 404s otherwise', async () => {
    vi.mocked(plannedWorkoutRepository.getById).mockResolvedValueOnce(pw('p1', '2026-12-08') as any)
    vi.mocked(plannedWorkoutRepository.update).mockResolvedValue(
      pw('p1', '2026-12-08', 'SKIPPED') as any
    )
    const ok: any = await tools.skip_planned_workout.execute!({ workout_id: 'p1' }, opts)
    expect(ok).toMatchObject({ success: true, planned_workout: { status: 'SKIPPED' } })
    expect(plannedWorkoutRepository.update).toHaveBeenCalledWith('p1', 'u1', {
      completed: false,
      completionStatus: 'SKIPPED'
    })

    vi.mocked(plannedWorkoutRepository.getById).mockResolvedValueOnce(null)
    const missing: any = await tools.skip_planned_workout.execute!({ workout_id: 'x' }, opts)
    expect(missing).toMatchObject({ success: false, error: 'Planned workout not found' })
  })

  it('reset refuses while a workout is linked', async () => {
    vi.mocked(plannedWorkoutRepository.getById).mockResolvedValue(
      pw('p1', '2026-12-08', 'COMPLETED') as any
    )
    vi.mocked(prisma.workout.findFirst).mockResolvedValueOnce({ id: 'w9' } as any)
    const r: any = await tools.reset_planned_workout_status.execute!({ workout_id: 'p1' }, opts)
    expect(r).toMatchObject({ success: false, linked_workout_id: 'w9' })
    expect(plannedWorkoutRepository.update).not.toHaveBeenCalled()

    vi.mocked(prisma.workout.findFirst).mockResolvedValueOnce(null)
    vi.mocked(plannedWorkoutRepository.update).mockResolvedValue(pw('p1', '2026-12-08') as any)
    const ok: any = await tools.reset_planned_workout_status.execute!({ workout_id: 'p1' }, opts)
    expect(ok.success).toBe(true)
    expect(plannedWorkoutRepository.update).toHaveBeenCalledWith('p1', 'u1', {
      completed: false,
      completionStatus: 'PENDING'
    })
  })

  it('bulk delete: UTC range, dry run skips completed, explicit ids include them', async () => {
    vi.mocked(plannedWorkoutRepository.list).mockResolvedValue([
      pw('a', '2026-12-14'),
      pw('b', '2026-12-15', 'COMPLETED'),
      pw('c', '2026-12-16', 'SKIPPED')
    ] as any)

    const dry: any = await tools.bulk_delete_planned_workouts.execute!(
      { start_date: '2026-12-14', end_date: '2026-12-20', dry_run: true },
      opts
    )
    expect(plannedWorkoutRepository.list).toHaveBeenCalledWith('u1', {
      startDate: new Date('2026-12-14T00:00:00Z'),
      endDate: new Date('2026-12-20T23:59:59.999Z')
    })
    expect(dry.matches.map((m: any) => m.id)).toEqual(['a', 'c'])
    expect(dry.matches[0].date).toBe('2026-12-14')
    expect(deletePlannedWorkoutForUser).not.toHaveBeenCalled()

    vi.mocked(deletePlannedWorkoutForUser).mockResolvedValue({ success: true } as any)
    const res: any = await tools.bulk_delete_planned_workouts.execute!(
      { start_date: '2026-12-14', end_date: '2026-12-20', ids: ['b', 'c', 'other-user'] },
      opts
    )
    // Each id goes through the shared delete (Intervals.icu copy + fueling), not deleteMany.
    expect(vi.mocked(deletePlannedWorkoutForUser).mock.calls).toEqual([
      ['u1', 'b'],
      ['u1', 'c']
    ])
    expect(prisma.plannedWorkout.deleteMany).not.toHaveBeenCalled()
    expect(publishActivityEvent).toHaveBeenCalledTimes(1)
    expect(res).toMatchObject({ success: true, deleted: 2 })
    expect(res.failed).toBeUndefined()
  })

  it('bulk delete reports per-id failures and keeps going', async () => {
    vi.mocked(plannedWorkoutRepository.list).mockResolvedValue([
      pw('a', '2026-12-14'),
      pw('c', '2026-12-16')
    ] as any)
    vi.mocked(deletePlannedWorkoutForUser)
      .mockRejectedValueOnce(new Error('Workout not found'))
      .mockResolvedValueOnce({ success: true } as any)
    const res: any = await tools.bulk_delete_planned_workouts.execute!(
      { start_date: '2026-12-14', end_date: '2026-12-20' },
      opts
    )
    expect(res).toMatchObject({
      success: false,
      deleted: 1,
      failed: [{ id: 'a', error: 'Workout not found' }]
    })
    expect(res.items.map((i: any) => i.id)).toEqual(['c'])
    expect(publishActivityEvent).toHaveBeenCalledTimes(1)
  })

  it('bulk delete refuses more than 60', async () => {
    vi.mocked(plannedWorkoutRepository.list).mockResolvedValue(
      Array.from({ length: 61 }, (_, i) => pw(`p${i}`, '2026-12-14')) as any
    )
    const res: any = await tools.bulk_delete_planned_workouts.execute!(
      { start_date: '2026-12-01', end_date: '2027-03-01' },
      opts
    )
    expect(res).toMatchObject({ success: false, count: 61 })
    expect(deletePlannedWorkoutForUser).not.toHaveBeenCalled()
  })

  it('dry runs need no approval, deletes do', async () => {
    const needs = tools.bulk_delete_planned_workouts.needsApproval as any
    expect(await needs({ dry_run: true })).toBe(false)
    expect(await needs({ dry_run: false })).toBe(true)
  })

  it('conflict: 409 without a conflict, regenerate enqueues from chat', async () => {
    vi.mocked(prisma.plannedWorkout.findFirst).mockResolvedValue({
      ...pw('p1', '2026-12-08'),
      syncConflict: false
    } as any)
    const keep: any = await tools.resolve_planned_workout_conflict.execute!(
      { workout_id: 'p1', resolution: 'keep_local' },
      opts
    )
    expect(keep).toMatchObject({ success: false, error: 'Workout has no pending remote conflict' })

    vi.mocked(enqueuePlannedWorkoutStructureGeneration).mockResolvedValue({
      status: 'queued',
      runId: 'r'
    } as any)
    const regen: any = await tools.resolve_planned_workout_conflict.execute!(
      { workout_id: 'p1', resolution: 'regenerate' },
      opts
    )
    expect(regen).toMatchObject({ success: true, generation: 'queued' })
    expect(enqueuePlannedWorkoutStructureGeneration).toHaveBeenCalledWith({
      userId: 'u1',
      plannedWorkoutId: 'p1',
      source: 'chat'
    })
  })
})
