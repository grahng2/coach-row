import {
  dispatchLocalTask,
  getTaskDriver,
  setLocalTaskHandlersReady
} from '../utils/task-dispatcher'

declare const __COACH_DEV_LOCAL_TASKS__: boolean

/** Matches a `m h * * *` cron field against a UTC date. */
function cronMatches(cron: string, date: Date): boolean | null {
  const [minute, hour, ...rest] = cron.trim().split(/\s+/)
  if (rest.length !== 3 || rest.some((field) => field !== '*')) return null
  const fieldMatches = (field: string | undefined, value: number) =>
    field === '*' || Number(field) === value
  return fieldMatches(minute, date.getUTCMinutes()) && fieldMatches(hour, date.getUTCHours())
}

/**
 * `local` task driver: loads every Trigger task handler into this process and
 * runs the manifest crons in-process (no Redis, no separate worker).
 */
export default defineNitroPlugin((nitroApp) => {
  if (process.env.NITRO_BUILD || import.meta.prerender || process.env.VITEST) return
  // __COACH_DEV_LOCAL_TASKS__ is a Nitro build-time constant (nuxt.config.ts, `COACH_DEV_LOCAL_TASKS=1`, set by
  // `coach.mjs dev`). Without it the rest is statically dead in dev, so the ~67 trigger modules stay out of the dev graph.
  if (import.meta.dev && !__COACH_DEV_LOCAL_TASKS__) {
    if (getTaskDriver() === 'local') {
      console.warn(
        '[LocalTaskRunner] Task driver resolved to "local", which is unavailable in dev: background tasks will fail. ' +
          'Use `pnpm local:dev`, or set REDIS_URL + TASK_QUEUE_DRIVER=redis and run `pnpm dev:worker`.'
      )
    }
    return
  }
  if (getTaskDriver() !== 'local') return

  // Dynamic import: the trigger modules are only loaded/evaluated for the local driver.
  const ready = import('../utils/task-handler-loader').then(async (loader) => {
    await loader.ensureTaskHandlersRegistered()
    return loader
  })
  setLocalTaskHandlersReady(ready)

  let timer: ReturnType<typeof setInterval> | undefined
  ready
    .then(({ getLoadedTaskDefinitions }) => {
      const scheduled = getLoadedTaskDefinitions().filter((task) => task.schedule?.cron)
      for (const task of scheduled) {
        if (
          cronMatches(task.schedule!.cron, new Date()) === null ||
          (task.schedule!.timezone || 'UTC') !== 'UTC'
        ) {
          console.warn(
            `[LocalTaskRunner] Unsupported schedule for ${task.id}: ${task.schedule!.cron} ${task.schedule!.timezone}`
          )
        }
      }
      // ponytail: minute polling, only `m h * * *` UTC crons; use croner if crons get fancier.
      let lastMinute = -1
      timer = setInterval(() => {
        const now = new Date()
        const minute = Math.floor(now.getTime() / 60_000)
        if (minute === lastMinute) return
        lastMinute = minute
        for (const task of scheduled) {
          if ((task.schedule!.timezone || 'UTC') !== 'UTC') continue
          if (!cronMatches(task.schedule!.cron, now)) continue
          void dispatchLocalTask(
            task.id,
            undefined,
            { tags: ['system:schedule'] },
            {
              scheduleId: `task-schedule:${task.id}`,
              timezone: 'UTC'
            }
          ).catch((error) =>
            console.error(`[LocalTaskRunner] Failed to start scheduled ${task.id}:`, error)
          )
        }
      }, 15_000)
      console.log(`[LocalTaskRunner] In-process task driver ready (${scheduled.length} schedules)`)
    })
    .catch((error) => console.error('[LocalTaskRunner] Failed to load task handlers:', error))

  nitroApp.hooks.hookOnce('close', () => {
    if (timer) clearInterval(timer)
  })
})
