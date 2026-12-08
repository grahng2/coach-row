import { describe, it, expect, vi, beforeEach } from 'vitest'
import { workoutOpsTools } from '../../../../../server/utils/ai-tools/workout-ops'
import { prisma } from '../../../../../server/utils/db'
import { dispatchTask } from '../../../../../server/utils/task-dispatcher'
import { workoutRepository } from '../../../../../server/utils/repositories/workoutRepository'
import { resolveSyncAllBlock } from '../../../../../server/utils/integration-sync-guard'
import { assertQuotaAllowed } from '../../../../../server/utils/quotas/http'

vi.mock('../../../../../server/utils/db', () => {
  const workout = { findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() }
  return {
    prisma: { workout, $transaction: vi.fn(async (fn: any) => fn({ workout })) }
  }
})
vi.mock('../../../../../server/utils/task-dispatcher', () => ({ dispatchTask: vi.fn() }))
vi.mock('../../../../../server/utils/task-run-events', () => ({
  publishTaskRunStartedEvent: vi.fn()
}))
vi.mock('../../../../../server/utils/repositories/workoutRepository', () => ({
  workoutRepository: { getById: vi.fn(), updateStatus: vi.fn() }
}))
vi.mock('../../../../../server/utils/quotas/http', () => ({ assertQuotaAllowed: vi.fn() }))
vi.mock('../../../../../server/utils/integration-sync-guard', async (orig) => ({
  ...(await orig<any>()),
  resolveSyncAllBlock: vi.fn()
}))
vi.mock('../../../../../server/utils/date', async (orig) => ({
  ...(await orig<any>()),
  getUserTimezone: vi.fn(async () => 'UTC')
}))

const opts = { toolCallId: '1', messages: [] } as any
const tools = workoutOpsTools('u1', 'UTC', { aiRequireToolApproval: false } as any)
const exec = (name: keyof typeof tools, args: any = {}) => (tools[name] as any).execute(args, opts)

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(dispatchTask).mockResolvedValue({ id: 'run1' } as any)
})

describe('workoutOpsTools', () => {
  it('analyze_workout checks quota, sets PENDING and dispatches', async () => {
    vi.mocked(workoutRepository.getById).mockResolvedValue({ aiAnalysisStatus: 'DONE' } as any)
    const r = await exec('analyze_workout', { workout_id: 'w1' })
    expect(assertQuotaAllowed).toHaveBeenCalledWith('u1', 'workout_analysis')
    expect(workoutRepository.updateStatus).toHaveBeenCalledWith('w1', 'PENDING')
    expect(dispatchTask).toHaveBeenCalledWith(
      'analyze-workout',
      { workoutId: 'w1' },
      expect.objectContaining({ concurrencyKey: 'u1' })
    )
    expect(r).toMatchObject({ status: 'PENDING', jobId: 'run1' })
  })

  it('analyze_workout returns an error for an unknown workout or exhausted quota', async () => {
    vi.mocked(workoutRepository.getById).mockResolvedValue(null as any)
    expect(await exec('analyze_workout', { workout_id: 'x' })).toEqual({
      error: 'Workout not found'
    })
    vi.mocked(assertQuotaAllowed).mockRejectedValueOnce(
      Object.assign(new Error('Quota exceeded.'), { statusCode: 429 })
    )
    expect(await exec('analyze_workout', { workout_id: 'x' })).toEqual({
      error: 'Quota exceeded.'
    })
    expect(dispatchTask).not.toHaveBeenCalled()
  })

  it('analyze_workout_adherence requires a planned-workout link', async () => {
    vi.mocked(prisma.workout.findFirst).mockResolvedValueOnce({
      id: 'w1',
      plannedWorkoutId: null
    } as any)
    expect(await exec('analyze_workout_adherence', { workout_id: 'w1' })).toEqual({
      error: 'Workout is not linked to a plan'
    })
    vi.mocked(prisma.workout.findFirst).mockResolvedValueOnce({
      id: 'w1',
      plannedWorkoutId: 'p1'
    } as any)
    const r = await exec('analyze_workout_adherence', { workout_id: 'w1' })
    expect(dispatchTask).toHaveBeenCalledWith(
      'analyze-plan-adherence',
      { workoutId: 'w1', plannedWorkoutId: 'p1' },
      expect.anything()
    )
    expect(r).toMatchObject({ success: true, status: 'PENDING' })
  })

  it('set_primary_workout swaps primary and duplicate', async () => {
    vi.mocked(prisma.workout.findFirst)
      .mockResolvedValueOnce({
        id: 'dup',
        isDuplicate: true,
        duplicateOf: 'prim',
        plannedWorkoutId: null
      } as any)
      .mockResolvedValueOnce({ id: 'prim', plannedWorkoutId: 'p1' } as any)
    const r = await exec('set_primary_workout', { workout_id: 'dup' })
    expect(r).toEqual({ success: true, previousPrimaryId: 'prim' })
    expect(prisma.workout.update).toHaveBeenCalledWith({
      where: { id: 'dup' },
      data: { isDuplicate: false, duplicateOf: null, plannedWorkoutId: 'p1' }
    })
    expect(prisma.workout.update).toHaveBeenCalledWith({
      where: { id: 'prim' },
      data: { isDuplicate: true, duplicateOf: 'dup' }
    })
  })

  it('set_primary_workout rejects a non-duplicate', async () => {
    vi.mocked(prisma.workout.findFirst).mockResolvedValueOnce({ isDuplicate: false } as any)
    expect(await exec('set_primary_workout', { workout_id: 'w1' })).toEqual({
      error: 'This workout is not a duplicate and cannot be promoted'
    })
  })

  it('deduplicate_workouts dispatches the live dedupe task', async () => {
    expect(await exec('deduplicate_workouts')).toEqual({ success: true, taskId: 'run1' })
    expect(dispatchTask).toHaveBeenCalledWith(
      'deduplicate-workouts',
      { userId: 'u1', dryRun: undefined, targetBestWorkoutIds: undefined },
      expect.objectContaining({ idempotencyKey: 'deduplicate-workouts:manual:u1:live:all' })
    )
  })

  it('sync_now starts ingest-all, or reports a running sync', async () => {
    vi.mocked(resolveSyncAllBlock).mockResolvedValueOnce({ blocked: false } as any)
    const r = await exec('sync_now')
    expect(r).toMatchObject({ status: 'started', job_id: 'run1' })
    expect(dispatchTask).toHaveBeenCalledWith(
      'ingest-all',
      expect.objectContaining({ userId: 'u1', manualSync: true }),
      expect.anything()
    )

    vi.mocked(dispatchTask).mockClear()
    vi.mocked(resolveSyncAllBlock).mockResolvedValueOnce({
      blocked: true,
      provider: 'all',
      reason: 'ingest-all'
    } as any)
    const r2 = await exec('sync_now')
    expect(r2).toMatchObject({ status: 'already_running' })
    expect(dispatchTask).not.toHaveBeenCalled()
  })
})
