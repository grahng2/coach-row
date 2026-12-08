import { tool } from 'ai'
import { z } from 'zod/v3'
import type { AiSettings } from '../ai-user-settings'
import {
  deleteSportSettings,
  detectSportSettingsFromWorkouts,
  startGoalReview,
  startGoalSuggestions,
  startRecommendationGeneration,
  startTodayRecommendation
} from '../profile-extras'

const fail = (e: any) => ({ error: e?.message || e?.statusMessage || 'Failed' })

const run = async (fn: () => Promise<unknown>) => {
  try {
    return await fn()
  } catch (e) {
    return fail(e)
  }
}

// timezone kept for the shared ai-tools factory signature.
export const profileExtrasTools = (userId: string, _timezone: string, settings: AiSettings) => ({
  detect_sport_settings: tool({
    description:
      'Detect FTP, LTHR, max HR and run threshold pace for a sport profile from recent workout streams (best 20-min power/HR, 40-min run pace). Read-only: returns old vs detected values with confidence and source workout; nothing is saved. To apply, call update_sport_settings. Get ids from get_sport_settings.',
    inputSchema: z.object({
      sport_settings_id: z.string().describe('Sport profile id'),
      lookback_days: z.number().optional().describe('7-180, default 56')
    }),
    execute: ({ sport_settings_id, lookback_days }) =>
      run(() => detectSportSettingsFromWorkouts(userId, sport_settings_id, lookback_days))
  }),

  delete_sport_settings: tool({
    description:
      'Permanently delete a sport profile (not the Default profile). Get ids from get_sport_settings.',
    inputSchema: z.object({ sport_settings_id: z.string() }),
    needsApproval: async () => settings.aiRequireToolApproval,
    execute: ({ sport_settings_id }) =>
      run(async () => ({
        success: true,
        deleted: await deleteSportSettings(userId, sport_settings_id)
      }))
  }),

  suggest_goals: tool({
    description:
      'Start AI goal suggestions in the background (same as "Suggest goals" on the Goals page). Results appear on the Goals page in a minute; this does not create goals.',
    inputSchema: z.object({}),
    execute: () => run(() => startGoalSuggestions(userId))
  }),

  review_goals: tool({
    description:
      'Start an AI review of all active goals in the background (same as "Review goals" on the Goals page). Results appear on the Goals page in a minute.',
    inputSchema: z.object({}),
    execute: () => run(() => startGoalReview(userId))
  }),

  refresh_recommendation: tool({
    description:
      "Regenerate recommendations in the background. scope 'today' (default): today's training recommendation (dashboard card); optional user_feedback (e.g. 'legs sore, only 30 min') is taken into account; read it afterwards with recommend_workout. scope 'profile': the longer-term recommendations list; read it afterwards with list_pending_recommendations.",
    inputSchema: z.object({
      scope: z.enum(['today', 'profile']).optional(),
      user_feedback: z.string().optional()
    }),
    execute: ({ scope, user_feedback }) =>
      run(() =>
        scope === 'profile'
          ? startRecommendationGeneration(userId)
          : startTodayRecommendation(userId, user_feedback)
      )
  })
})
