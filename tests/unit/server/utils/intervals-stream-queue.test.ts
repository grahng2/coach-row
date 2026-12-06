import { beforeEach, describe, expect, it, vi } from 'vitest'
import { streamsQueue } from '../../../../server/utils/queue'
import {
  enqueueIntervalsStreamSync,
  intervalsStreamJobId
} from '../../../../server/utils/intervals-stream-queue'

const syncActivityStream = vi.fn().mockResolvedValue(null)
vi.mock('../../../../server/utils/services/intervalsService', () => ({
  IntervalsService: { syncActivityStream }
}))

let queueEnabled = true
vi.mock('../../../../server/utils/queue', () => ({
  isQueueEnabled: () => queueEnabled,
  streamsQueue: {
    getJob: vi.fn(),
    add: vi.fn()
  }
}))

describe('intervals stream queue', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    queueEnabled = true
  })

  it('runs the stream sync in-process when Redis is not configured', async () => {
    queueEnabled = false
    await enqueueIntervalsStreamSync({ userId: 'u', workoutId: 'w', activityId: 'i9' })
    await vi.waitFor(() => expect(syncActivityStream).toHaveBeenCalledWith('u', 'w', 'i9'))
    expect(streamsQueue.add).not.toHaveBeenCalled()
  })

  it('runs at most 2 in-process syncs and skips in-flight duplicates', async () => {
    queueEnabled = false
    const releases: Array<() => void> = []
    syncActivityStream.mockImplementation(
      () => new Promise((resolve) => releases.push(() => resolve(null)))
    )
    for (const id of ['a', 'a', 'b', 'c']) {
      await enqueueIntervalsStreamSync({ userId: 'u', workoutId: 'w', activityId: id })
    }
    await vi.waitFor(() => expect(syncActivityStream).toHaveBeenCalledTimes(2))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(syncActivityStream).toHaveBeenCalledTimes(2)

    releases.shift()!()
    await vi.waitFor(() => expect(syncActivityStream).toHaveBeenCalledTimes(3))
    expect(syncActivityStream.mock.calls.map((call) => call[2])).toEqual(['a', 'b', 'c'])
    releases.splice(0).forEach((release) => release())
    syncActivityStream.mockResolvedValue(null)
  })

  it('builds a stable dedupe job id per activity', () => {
    expect(intervalsStreamJobId('i123')).toBe('intervals-stream-i123')
  })

  it('enqueues stream sync jobs with dedupe job id', async () => {
    vi.mocked(streamsQueue.getJob).mockResolvedValue(null)

    await enqueueIntervalsStreamSync({
      userId: 'user-1',
      workoutId: 'workout-1',
      activityId: 'i123'
    })

    expect(streamsQueue.add).toHaveBeenCalledWith(
      'intervals-stream-sync',
      {
        provider: 'intervals-stream',
        userId: 'user-1',
        workoutId: 'workout-1',
        activityId: 'i123'
      },
      { jobId: 'intervals-stream-i123' }
    )
  })

  it('skips enqueue when an identical job is already queued', async () => {
    vi.mocked(streamsQueue.getJob).mockResolvedValue({
      getState: vi.fn().mockResolvedValue('waiting')
    } as any)

    await enqueueIntervalsStreamSync({
      userId: 'user-1',
      workoutId: 'workout-1',
      activityId: 'i123'
    })

    expect(streamsQueue.add).not.toHaveBeenCalled()
  })
})
