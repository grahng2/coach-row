import { isQueueEnabled, streamsQueue } from './queue'
import { runWithConcurrencyKey } from './task-job-runner'

const LOCAL_STREAM_CONCURRENCY = 2
const localInFlight = new Set<string>()
// Dynamic import: intervalsService imports this module.
let intervalsServiceModule: Promise<typeof import('./services/intervalsService')> | undefined

export type IntervalsStreamJobData = {
  provider: 'intervals-stream'
  userId: string
  workoutId: string
  activityId: string
}

export function intervalsStreamJobId(activityId: string) {
  return `intervals-stream-${activityId}`
}

export async function enqueueIntervalsStreamSync(input: {
  userId: string
  workoutId: string
  activityId: string
}) {
  if (!isQueueEnabled()) {
    // No Redis: run in-process in the background, like the streamsQueue worker would.
    if (localInFlight.has(input.activityId)) return
    localInFlight.add(input.activityId)
    void runWithConcurrencyKey('intervals-stream', LOCAL_STREAM_CONCURRENCY, async () => {
      // One shared import promise (reset on failure so a transient load error isn't cached).
      const { IntervalsService } = await (intervalsServiceModule ??=
        import('./services/intervalsService').catch((error) => {
          intervalsServiceModule = undefined
          throw error
        }))
      return IntervalsService.syncActivityStream(input.userId, input.workoutId, input.activityId)
    })
      .catch((error) =>
        console.error(`[IntervalsStream] Stream sync failed for ${input.activityId}:`, error)
      )
      .finally(() => localInFlight.delete(input.activityId))
    return
  }

  const jobId = intervalsStreamJobId(input.activityId)
  const existing = await streamsQueue.getJob(jobId)

  if (existing) {
    const state = await existing.getState()
    if (state !== 'completed' && state !== 'failed' && state !== 'unknown') {
      return
    }
  }

  await streamsQueue.add(
    'intervals-stream-sync',
    {
      provider: 'intervals-stream',
      userId: input.userId,
      workoutId: input.workoutId,
      activityId: input.activityId
    } satisfies IntervalsStreamJobData,
    { jobId }
  )
}
