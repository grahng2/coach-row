import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  cancelTaskRun,
  dispatchTask,
  getTaskDriver,
  getTaskRun,
  getTaskStatus,
  isTaskRunningForUser
} from '../../../../server/utils/task-dispatcher'
import { registerCanonicalTaskHandler } from '../../../../server/utils/task-registry'
import { publishTaskRunUpdateEvent } from '../../../../server/utils/task-run-events'

vi.mock('../../../../server/utils/queue', () => ({
  isQueueEnabled: () => false,
  mainTaskQueue: {}
}))
vi.mock('../../../../server/utils/ws-state', () => ({ sendToUser: vi.fn() }))
vi.mock('../../../../server/utils/task-run-events', () => ({
  publishTaskRunUpdateEvent: vi.fn().mockResolvedValue(undefined)
}))

const TASK = 'hello-world'

async function waitFor(runId: string, status: string) {
  await vi.waitFor(async () => expect((await getTaskRun(runId))?.status).toBe(status))
}

describe('local task driver', () => {
  const originalDriver = process.env.TASK_QUEUE_DRIVER

  beforeEach(() => {
    process.env.TASK_QUEUE_DRIVER = 'local'
  })
  afterEach(() => {
    process.env.TASK_QUEUE_DRIVER = originalDriver
  })

  it('defaults to local without Trigger key or REDIS_URL', () => {
    delete process.env.TASK_QUEUE_DRIVER
    const saved = { ...process.env }
    delete process.env.REDIS_URL
    process.env.TRIGGER_SECRET_KEY = 'tr_dev_your-secret-key'
    expect(getTaskDriver()).toBe('local')
    process.env.REDIS_URL = 'redis://localhost:6379'
    expect(getTaskDriver()).toBe('redis')
    process.env = saved
  })

  it('returns immediately and completes in the background', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    registerCanonicalTaskHandler(TASK, async (payload: any) => {
      await gate
      return { echo: payload.value }
    })

    const { id } = await dispatchTask(TASK, { value: 7 }, { tags: ['user:u1'] })
    expect(id.startsWith('local:')).toBe(true)
    await waitFor(id, 'EXECUTING')
    expect(await isTaskRunningForUser(TASK, 'u1')).toBe(true)
    expect((await getTaskStatus(TASK, id, 'u1')).isRunning).toBe(true)

    release()
    await waitFor(id, 'COMPLETED')
    expect((await getTaskRun(id))?.output).toEqual({ echo: 7 })
    expect(await isTaskRunningForUser(TASK, 'u1')).toBe(false)
  })

  it('cancels a delayed run and dedupes by idempotency key', async () => {
    const handler = vi.fn(async () => 'done')
    registerCanonicalTaskHandler(TASK, handler)

    const first = await dispatchTask(TASK, {}, { delay: '1h', idempotencyKey: 'k1' })
    const second = await dispatchTask(TASK, {}, { delay: '1h', idempotencyKey: 'k1' })
    expect(second.id).toBe(first.id)
    expect((await getTaskRun(first.id))?.status).toBe('DELAYED')

    expect(await cancelTaskRun(first.id)).toEqual({ canceled: true })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect((await getTaskRun(first.id))?.status).toBe('CANCELED')
    expect(handler).not.toHaveBeenCalled()
    expect(await cancelTaskRun(first.id)).toEqual({
      canceled: false,
      reason: 'ALREADY_FINISHED'
    })
  })

  it('retries and marks the run FAILED after the last attempt', async () => {
    const handler = vi.fn(async () => {
      throw new Error('boom')
    })
    registerCanonicalTaskHandler(TASK, handler)

    const { id } = await dispatchTask(TASK, {}, { retry: { maxAttempts: 1 } })
    await waitFor(id, 'FAILED')
    expect(handler).toHaveBeenCalledTimes(1)
    expect((await getTaskRun(id))?.error).toEqual({ message: 'boom' })
  })

  it('publishes FAILED when no handler is registered', async () => {
    const { id } = await dispatchTask('no-such-task', {}, { tags: ['user:u9'] })
    await waitFor(id, 'FAILED')
    expect(publishTaskRunUpdateEvent).toHaveBeenCalledWith(
      'u9',
      'no-such-task',
      id,
      expect.objectContaining({ status: 'FAILED' })
    )
  })

  it('dedupes finished runs without TTL for 24 h only', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      registerCanonicalTaskHandler(TASK, async () => 'ok')
      const first = await dispatchTask(TASK, {}, { idempotencyKey: 'no-ttl' })
      await waitFor(first.id, 'COMPLETED')
      expect((await dispatchTask(TASK, {}, { idempotencyKey: 'no-ttl' })).id).toBe(first.id)

      vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000 + 1)
      const later = await dispatchTask(TASK, {}, { idempotencyKey: 'no-ttl' })
      expect(later.id).not.toBe(first.id)
      await waitFor(later.id, 'COMPLETED')
    } finally {
      vi.useRealTimers()
    }
  })
})
