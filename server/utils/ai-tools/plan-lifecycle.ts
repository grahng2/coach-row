import { tool } from 'ai'
import { z } from 'zod/v3'
import { prisma } from '../db'
import type { AiSettings } from '../ai-user-settings'
import {
  abandonTrainingPlan,
  activateTrainingPlan,
  applyLibraryPlan,
  deleteTrainingPlan
} from '../plan-lifecycle'

const errorMessage = (e: any) => e?.message || e?.statusMessage || 'Failed'
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null)
const DATE_HELP = 'YYYY-MM-DD (resolve relative dates first)'

/** Multi-week training plans (TrainingPlan) — not the weekly plan returned by get_current_plan. */
export const planLifecycleTools = (userId: string, _timezone: string, settings: AiSettings) => {
  const needsApproval = async () => settings.aiRequireToolApproval
  const run = async (fn: () => Promise<any>) => {
    try {
      return await fn()
    } catch (e) {
      return { error: errorMessage(e) }
    }
  }

  return {
    list_training_plans: tool({
      description:
        "List the athlete's multi-week training plans: the ACTIVE one, DRAFTs (activate_training_plan), archived/abandoned ones, and their library templates (is_template; apply_library_plan or activate_training_plan). Use the ids with the other plan tools.",
      inputSchema: z.object({
        status: z
          .enum(['ACTIVE', 'DRAFT', 'ARCHIVED', 'ABANDONED', 'COMPLETED'])
          .optional()
          .describe('Only non-template plans with this status (templates are then omitted)')
      }),
      execute: async ({ status }) => {
        const plans = await prisma.trainingPlan.findMany({
          where: { userId, ...(status && { status, isTemplate: false }) },
          orderBy: { createdAt: 'desc' },
          take: 50,
          select: {
            id: true,
            name: true,
            status: true,
            isTemplate: true,
            startDate: true,
            targetDate: true,
            goal: { select: { title: true } },
            blocks: { select: { durationWeeks: true } }
          }
        })
        return {
          plans: plans.map((p) => ({
            id: p.id,
            name: p.name,
            status: p.status,
            is_template: p.isTemplate,
            start_date: day(p.startDate),
            target_date: day(p.targetDate),
            goal: p.goal?.title ?? null,
            blocks: p.blocks.length,
            weeks: p.blocks.reduce((sum, b) => sum + (b.durationWeeks || 0), 0)
          }))
        }
      }
    }),

    activate_training_plan: tool({
      description:
        'Activate a DRAFT training plan (or start a copy of one of their templates as a new active plan). Any currently active plan is archived and its future AI workouts removed. A draft then gets its workouts generated in the background.',
      inputSchema: z.object({
        plan_id: z.string(),
        start_date: z.string().optional().describe(`${DATE_HELP}; default today`)
      }),
      needsApproval,
      execute: ({ plan_id, start_date }) =>
        run(() => activateTrainingPlan(userId, plan_id, { startDate: start_date }))
    }),

    abandon_training_plan: tool({
      description:
        'Stop a training plan (status ABANDONED). Its future uncompleted AI-planned workouts are deleted; workouts the athlete added themselves are kept but unlinked.',
      inputSchema: z.object({ plan_id: z.string() }),
      needsApproval,
      execute: ({ plan_id }) => run(() => abandonTrainingPlan(userId, plan_id))
    }),

    apply_library_plan: tool({
      description:
        "Copy one of the athlete's library plan templates (is_template from list_training_plans) into their calendar as planned workouts starting on start_date, without creating an active plan.",
      inputSchema: z.object({
        plan_id: z.string(),
        start_date: z.string().describe(DATE_HELP),
        replace_future_workouts: z
          .boolean()
          .optional()
          .describe(
            'Delete all uncompleted planned workouts from start_date on first (default false)'
          )
      }),
      needsApproval,
      execute: ({ plan_id, start_date, replace_future_workouts }) =>
        run(() =>
          applyLibraryPlan(userId, plan_id, {
            startDate: start_date,
            replaceFutureWorkouts: replace_future_workouts
          })
        )
    }),

    delete_training_plan: tool({
      description:
        'Permanently delete a DRAFT plan or a template (and its AI-generated workouts). Active plans cannot be deleted; use abandon_training_plan.',
      inputSchema: z.object({ plan_id: z.string() }),
      needsApproval,
      execute: ({ plan_id }) => run(() => deleteTrainingPlan(userId, plan_id))
    })
  }
}
