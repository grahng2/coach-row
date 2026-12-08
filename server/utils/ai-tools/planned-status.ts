import { tool } from 'ai'
import { z } from 'zod/v3'
import type { AiSettings } from '../ai-user-settings'
import { formatDateUTC } from '../date'
import { plannedWorkoutRepository } from '../repositories/plannedWorkoutRepository'
import {
  completePlannedWorkout,
  deletePlannedWorkoutsByIds,
  resetPlannedWorkoutStatus,
  resolvePlannedWorkoutConflict,
  skipPlannedWorkout
} from '../planned-workout-status'

const BULK_DELETE_MAX = 60
const ymd = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe('YYYY-MM-DD, inclusive')

const errorResult = (e: any) => ({
  success: false,
  error: e?.message || e?.statusMessage || 'Failed'
})

const summary = (w: any) => ({
  id: w.id,
  date: formatDateUTC(w.date),
  title: w.title,
  type: w.type,
  status: w.completionStatus
})

export const plannedStatusTools = (userId: string, _timezone: string, aiSettings: AiSettings) => ({
  skip_planned_workout: tool({
    description:
      'Mark a planned workout as skipped (it stays on the calendar). Use when the athlete says they missed or will not do a session.',
    inputSchema: z.object({
      workout_id: z.string().describe('Planned workout id'),
      reason: z.string().optional().describe('Why it was skipped (not stored)')
    }),
    needsApproval: async () => aiSettings.aiRequireToolApproval,
    execute: async ({ workout_id, reason }) => {
      try {
        const w = await skipPlannedWorkout(userId, workout_id)
        return { success: true, planned_workout: summary(w), ...(reason ? { reason } : {}) }
      } catch (e) {
        return errorResult(e)
      }
    }
  }),

  complete_planned_workout: tool({
    description:
      'Mark a planned workout as done WITHOUT a recorded workout. If a recorded workout exists for it, use link_workout_to_planned instead.',
    inputSchema: z.object({ workout_id: z.string().describe('Planned workout id') }),
    needsApproval: async () => aiSettings.aiRequireToolApproval,
    execute: async ({ workout_id }) => {
      try {
        const { plannedWorkout } = await completePlannedWorkout(userId, workout_id)
        return { success: true, planned_workout: summary(plannedWorkout) }
      } catch (e) {
        return errorResult(e)
      }
    }
  }),

  reset_planned_workout_status: tool({
    description:
      'Set a skipped/completed planned workout back to pending (undo skip/complete). Fails if a recorded workout is linked; then use unlink_workout_from_planned with that workout id.',
    inputSchema: z.object({ workout_id: z.string().describe('Planned workout id') }),
    needsApproval: async () => aiSettings.aiRequireToolApproval,
    execute: async ({ workout_id }) => {
      try {
        const w = await resetPlannedWorkoutStatus(userId, workout_id)
        return { success: true, planned_workout: summary(w) }
      } catch (e: any) {
        if (e?.data?.linkedWorkoutId) {
          return {
            ...errorResult(e),
            linked_workout_id: e.data.linkedWorkoutId,
            hint: 'Call unlink_workout_from_planned with linked_workout_id; that resets the planned workout to pending.'
          }
        }
        return errorResult(e)
      }
    }
  }),

  bulk_delete_planned_workouts: tool({
    description: `Delete several planned workouts in a date range (e.g. "clear next week"). Always call with dry_run: true first and show the list, then call again without dry_run passing the same range and the dry run's ids as \`ids\`. Never use ids from other messages. Completed sessions are skipped unless their ids are passed explicitly. At most ${BULK_DELETE_MAX} per call. Only planned workouts; events and notes are not touched.`,
    inputSchema: z.object({
      start_date: ymd,
      end_date: ymd,
      ids: z
        .array(z.string())
        .optional()
        .describe('Only these planned workout ids (from the dry run), still limited to the range'),
      dry_run: z.boolean().optional().describe('Only list matches, delete nothing')
    }),
    needsApproval: async ({ dry_run }) => !dry_run && aiSettings.aiRequireToolApproval,
    execute: async ({ start_date, end_date, ids, dry_run }) => {
      try {
        // Planned dates are UTC-midnight calendar dates; list() is scoped to userId.
        const workouts = await plannedWorkoutRepository.list(userId, {
          startDate: new Date(`${start_date}T00:00:00Z`),
          endDate: new Date(`${end_date}T23:59:59.999Z`)
        })
        const matches = workouts.filter((w: any) =>
          ids ? ids.includes(w.id) : !(w.completed || w.completionStatus === 'COMPLETED')
        )
        if (dry_run) {
          return { dry_run: true, count: matches.length, matches: matches.map(summary) }
        }
        if (!matches.length) return { success: true, deleted: 0, items: [] }
        if (matches.length > BULK_DELETE_MAX) {
          return {
            success: false,
            count: matches.length,
            error: `${matches.length} sessions match; at most ${BULK_DELETE_MAX} can be deleted at once. Narrow the range or pass ids.`
          }
        }
        const { deleted, results } = await deletePlannedWorkoutsByIds(
          userId,
          matches.map((w: any) => w.id)
        )
        const failed = results.filter((r) => !r.success).map(({ id, error }) => ({ id, error }))
        const deletedIds = new Set(results.filter((r) => r.success).map((r) => r.id))
        return {
          success: failed.length === 0,
          deleted,
          items: matches.filter((w: any) => deletedIds.has(w.id)).map(summary),
          ...(failed.length ? { failed } : {})
        }
      } catch (e) {
        return errorResult(e)
      }
    }
  }),

  resolve_planned_workout_conflict: tool({
    description:
      'Resolve a sync conflict on a planned workout whose structure changed both here and in Intervals.icu: keep_local (keep our version and push it), accept_remote (take the Intervals.icu version), regenerate (generate a new structure).',
    inputSchema: z.object({
      workout_id: z.string().describe('Planned workout id'),
      resolution: z.enum(['keep_local', 'accept_remote', 'regenerate'])
    }),
    needsApproval: async () => aiSettings.aiRequireToolApproval,
    execute: async ({ workout_id, resolution }) => {
      try {
        const r: any = await resolvePlannedWorkoutConflict(userId, workout_id, resolution, 'chat')
        return {
          success: r.success,
          resolution,
          ...(r.generation ? { generation: r.generation.status } : {}),
          ...(r.stale ? { stale: true } : {}),
          planned_workout: r.workout ? summary(r.workout) : undefined
        }
      } catch (e) {
        return errorResult(e)
      }
    }
  })
})
