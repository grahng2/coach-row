import { tool } from 'ai'
import { z } from 'zod/v3'
import type { AiSettings } from '../ai-user-settings'
import { assertQuotaAllowed } from '../quotas/http'
import {
  promoteWorkout,
  startAdherenceAnalysis,
  startDeduplication,
  startSyncAll,
  startWorkoutAnalysis
} from '../workout-ops'

const errorMessage = (e: any) => e?.message || e?.statusMessage || 'Failed'

/** Runs an op and turns thrown h3 errors into `{ error }` for the model. */
const run = async <T>(fn: () => Promise<T>) => {
  try {
    return await fn()
  } catch (e) {
    return { error: errorMessage(e) }
  }
}

export const workoutOpsTools = (userId: string, _timezone: string, settings: AiSettings) => ({
  analyze_workout: tool({
    description:
      "Re-run the AI coach analysis of a completed workout (same as the workout page's Analyze button). Starts in the background and returns immediately; the analysis appears on the workout page in a minute or two.",
    inputSchema: z.object({ workout_id: z.string() }),
    needsApproval: async () => settings.aiRequireToolApproval,
    execute: ({ workout_id }) =>
      run(async () => {
        await assertQuotaAllowed(userId, 'workout_analysis')
        return startWorkoutAnalysis(userId, workout_id)
      })
  }),

  analyze_workout_adherence: tool({
    description:
      'Re-run the plan-adherence analysis (how the workout compared to its planned workout). Only works for workouts linked to a planned workout. Starts in the background and returns immediately.',
    inputSchema: z.object({ workout_id: z.string() }),
    needsApproval: async () => settings.aiRequireToolApproval,
    execute: ({ workout_id }) => run(() => startAdherenceAnalysis(userId, workout_id))
  }),

  set_primary_workout: tool({
    description:
      'Make a duplicate workout the primary one (e.g. keep the Concept2 copy instead of the Strava copy). The current primary and its other duplicates become duplicates of this one. Only works on a workout marked as a duplicate.',
    inputSchema: z.object({ workout_id: z.string().describe('ID of the duplicate to promote') }),
    needsApproval: async () => settings.aiRequireToolApproval,
    execute: ({ workout_id }) => run(() => promoteWorkout(userId, workout_id))
  }),

  deduplicate_workouts: tool({
    description:
      "Scan the athlete's workouts for duplicates (same session imported from several apps) and mark them. Runs in the background and returns immediately.",
    inputSchema: z.object({}),
    needsApproval: async () => settings.aiRequireToolApproval,
    execute: () => run(() => startDeduplication(userId))
  }),

  sync_now: tool({
    description:
      'Sync all connected apps now (same as the sidebar Sync button): imports the last 7 days of workouts and wellness. Runs in the background; returns started or already running.',
    inputSchema: z.object({}),
    execute: async () => {
      try {
        const r = await startSyncAll(userId)
        return { status: 'started', job_id: r.jobId, date_range: r.dateRange }
      } catch (e: any) {
        if (e?.statusCode === 409) return { status: 'already_running', message: e.message }
        return { error: errorMessage(e) }
      }
    }
  })
})
