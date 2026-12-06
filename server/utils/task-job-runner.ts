import { executeRegisteredTask } from './task-registry'
import { publishTaskRunUpdateEvent } from './task-run-events'

/**
 * Shared single-attempt task execution used by the Redis worker (cli/worker/start.ts)
 * and the in-process `local` driver (task-dispatcher.ts). Must not import the
 * dispatcher or the task-handler loader.
 */

export interface TaskJobOptions {
  queueName?: string
  concurrencyKey?: string
  concurrencyLimit?: number
  maxDuration?: number
  tags?: string[]
}

export interface TaskJobSchedule {
  scheduleId: string
  timezone?: string
}

const taskConcurrencyByKey = new Map<string, { active: number; waiters: Array<() => void> }>()

export async function runWithConcurrencyKey<T>(
  key: string | undefined,
  limit: number,
  work: () => Promise<T>
): Promise<T> {
  if (!key) return work()

  const state = taskConcurrencyByKey.get(key) || { active: 0, waiters: [] }
  taskConcurrencyByKey.set(key, state)
  if (state.active >= limit) {
    await new Promise<void>((resolve) => state.waiters.push(resolve))
  }
  state.active++
  try {
    return await work()
  } finally {
    state.active--
    state.waiters.shift()?.()
    if (state.active === 0 && state.waiters.length === 0) taskConcurrencyByKey.delete(key)
  }
}

/** Payload Trigger.dev passes to scheduled (cron) tasks. */
export function buildScheduledPayload(schedule: TaskJobSchedule, timestamp: Date) {
  return {
    scheduleId: schedule.scheduleId,
    type: 'DECLARATIVE',
    timestamp,
    timezone: schedule.timezone || 'UTC',
    upcoming: []
  }
}

export function getUserIdFromTags(tags: unknown[]): string | null {
  const userTag = tags.find((tag) => typeof tag === 'string' && tag.startsWith('user:'))
  return typeof userTag === 'string' ? userTag.slice('user:'.length) : null
}

/**
 * Runs one attempt of a task: publishes EXECUTING, applies queue/concurrency
 * limits and the maxDuration abort, then publishes COMPLETED or
 * REATTEMPTING/FAILED. Rethrows the task error.
 */
export async function runTaskJob(job: {
  taskId: string
  runId: string
  payload: any
  options: TaskJobOptions
  attemptNumber: number
  maxAttempts: number
  /** ISO time the run started processing (used in completion/failure events). */
  startedAt: () => string
  /** External cancellation (local driver). */
  signal?: AbortSignal
}): Promise<any> {
  const { taskId, runId, payload, options, attemptNumber, maxAttempts } = job
  const tags = Array.isArray(options.tags) ? options.tags : []
  const userId = getUserIdFromTags(tags)

  if (userId) {
    await publishTaskRunUpdateEvent(userId, taskId, runId, {
      status: 'EXECUTING',
      startedAt: new Date().toISOString(),
      tags
    }).catch((error) => console.warn('[TaskWorker] Failed to publish running event:', error))
  }

  try {
    const queueScope = options.queueName
      ? `${options.queueName}:${options.concurrencyKey || 'global'}`
      : options.concurrencyKey
    const concurrencyLimit = Math.max(1, Number(options.concurrencyLimit) || 5)
    const abortController = new AbortController()
    if (job.signal) {
      if (job.signal.aborted) abortController.abort()
      else job.signal.addEventListener('abort', () => abortController.abort(), { once: true })
    }
    const maxDurationMs = Number(options.maxDuration) * 1000
    const durationTimer = Number.isFinite(maxDurationMs)
      ? setTimeout(() => abortController.abort(), maxDurationMs)
      : undefined
    const result = await runWithConcurrencyKey(queueScope, concurrencyLimit, () =>
      executeRegisteredTask(taskId, payload, {
        runId,
        signal: abortController.signal,
        attemptNumber,
        maxAttempts
      })
    ).finally(() => {
      if (durationTimer) clearTimeout(durationTimer)
    })
    if (userId && !job.signal?.aborted) {
      await publishTaskRunUpdateEvent(userId, taskId, runId, {
        status: 'COMPLETED',
        startedAt: job.startedAt(),
        finishedAt: new Date().toISOString(),
        output: result,
        tags
      }).catch((error) => console.warn('[TaskWorker] Failed to publish completion event:', error))
    }
    return result
  } catch (error) {
    const isFinalAttempt = attemptNumber >= maxAttempts
    if (userId && !job.signal?.aborted) {
      await publishTaskRunUpdateEvent(userId, taskId, runId, {
        status: isFinalAttempt ? 'FAILED' : 'REATTEMPTING',
        startedAt: job.startedAt(),
        ...(isFinalAttempt ? { finishedAt: new Date().toISOString() } : {}),
        error: { message: error instanceof Error ? error.message : String(error) },
        tags
      }).catch((publishError) =>
        console.warn('[TaskWorker] Failed to publish failure event:', publishError)
      )
    }
    throw error
  }
}
