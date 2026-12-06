import { tool } from 'ai'
import { z } from 'zod/v3'
import { prisma } from '../db'
import type { AiSettings } from '../ai-user-settings'
import { createGoal, deleteGoal, updateGoal } from '../goal-writes'
import { formatGoalDate } from '../goal-context'
import { refreshRowingGoalProgress } from '../services/rowingGoalService'
import {
  ROWING_GOAL_METRICS,
  formatRowingGoalValue,
  getRowingGoalMetric,
  parseRowingGoalInput,
  rowingGoalProgress
} from '../../../shared/rowing'

const METRIC_HELP = `Rowing metric ids: ${ROWING_GOAL_METRICS.map((m) => `${m.id} (${m.label})`).join(', ')}. Any other short free-text metric (e.g. "weight_kg") is allowed for non-rowing goals.`

const VALUE_HELP =
  'Time metrics: seconds or "m:ss.t" (e.g. "6:55.0"). Timed tests/volume: metres. Sessions: count.'

const value = z.union([z.number(), z.string()])

/** Number from a tool value; rowing time metrics accept "m:ss.t". undefined = not given, NaN = invalid. */
export function parseGoalValue(metric: string | null | undefined, v: number | string | undefined) {
  if (v === undefined) return undefined
  if (typeof v === 'number') return v
  const n = getRowingGoalMetric(metric)
    ? parseRowingGoalInput(metric!, v)
    : Number(v.trim().replace(',', '.'))
  return n !== null && Number.isFinite(n) ? n : Number.NaN
}

const show = (metric: string | null, v: number | null) =>
  v === null ? null : getRowingGoalMetric(metric) ? formatRowingGoalValue(metric!, v) : v

const errorMessage = (e: any) => {
  const issues = Array.isArray(e?.data)
    ? e.data.map((i: any) => `${i.path?.join('.')}: ${i.message}`)
    : []
  return [e?.message || e?.statusMessage || 'Failed', ...issues].join(' — ')
}

const goalSelect = {
  id: true,
  title: true,
  type: true,
  status: true,
  priority: true,
  description: true,
  metric: true,
  targetValue: true,
  startValue: true,
  currentValue: true,
  targetDate: true,
  events: { select: { id: true, title: true, date: true } }
} as const

export const goalTools = (userId: string, timezone: string, aiSettings: AiSettings) => {
  const formatGoal = (g: any) => {
    const rowing = getRowingGoalMetric(g.metric)
    const pct = rowing
      ? rowingGoalProgress(rowing.id, g.startValue, g.currentValue, g.targetValue)
      : null
    return {
      id: g.id,
      title: g.title,
      type: g.type,
      status: g.status,
      priority: g.priority,
      description: g.description ?? null,
      metric: g.metric ?? null,
      metric_label: rowing?.label ?? null,
      target: show(g.metric, g.targetValue),
      current: show(g.metric, g.currentValue),
      start: show(g.metric, g.startValue),
      progress_pct: pct === null ? null : Math.round(pct),
      target_date: g.targetDate ? formatGoalDate(g.targetDate, timezone) : null,
      events: (g.events ?? []).map((e: any) => ({
        id: e.id,
        title: e.title,
        date: formatGoalDate(e.date, timezone)
      }))
    }
  }

  const invalidValue = (fields: Record<string, number | undefined>) =>
    Object.entries(fields).find(([, n]) => Number.isNaN(n))?.[0]

  return {
    get_goals: tool({
      description:
        "List the athlete's goals with target, current value, progress % and target date. Rowing goals are refreshed first and show split /500m + watts.",
      inputSchema: z.object({
        status: z
          .enum(['ACTIVE', 'COMPLETED', 'ARCHIVED'])
          .optional()
          .describe('Only goals with this status (default: all)')
      }),
      execute: async ({ status }) => {
        await refreshRowingGoalProgress(userId).catch((err) =>
          console.error('Failed to refresh rowing goal progress:', err)
        )
        const goals = await prisma.goal.findMany({
          where: { userId, ...(status && { status }) },
          orderBy: { createdAt: 'desc' },
          select: goalSelect
        })
        return { goals: goals.map(formatGoal) }
      }
    }),

    create_goal: tool({
      description: `Create a goal for the athlete. For rowing targets use a rowing metric id (e.g. ROWING_TEST_2K with target "6:55.0"); the current value is filled in from their data. EVENT goals need event_ids (existing events). ${METRIC_HELP}`,
      inputSchema: z.object({
        type: z.enum(['BODY_COMPOSITION', 'EVENT', 'PERFORMANCE', 'CONSISTENCY']),
        title: z.string().min(1).max(500),
        description: z.string().max(5000).optional(),
        metric: z.string().max(100).optional().describe(METRIC_HELP),
        target_value: value.optional().describe(VALUE_HELP),
        start_value: value.optional().describe(`Usually omit for rowing metrics. ${VALUE_HELP}`),
        target_date: z.string().optional().describe('Target date YYYY-MM-DD'),
        priority: z.enum(['LOW', 'MEDIUM', 'HIGH']).optional(),
        event_ids: z.array(z.string()).optional().describe('IDs of existing events to link')
      }),
      needsApproval: async () => aiSettings.aiRequireToolApproval,
      execute: async (args) => {
        const targetValue = parseGoalValue(args.metric, args.target_value)
        const startValue = parseGoalValue(args.metric, args.start_value)
        const bad = invalidValue({ target_value: targetValue, start_value: startValue })
        if (bad) return { error: `Could not parse ${bad}. ${VALUE_HELP}` }
        try {
          const goal = await createGoal(userId, {
            type: args.type,
            title: args.title,
            description: args.description,
            metric: args.metric,
            targetValue,
            startValue,
            targetDate: args.target_date,
            priority: args.priority,
            eventIds: args.event_ids
          })
          const full = await prisma.goal.findFirst({
            where: { id: goal.id, userId },
            select: goalSelect
          })
          return { success: true, goal: formatGoal(full ?? goal) }
        } catch (e) {
          return { error: errorMessage(e) }
        }
      }
    }),

    update_goal: tool({
      description: `Update one of the athlete's goals (title, target, date, status, priority …). Use status COMPLETED/ARCHIVED to close a goal. Only pass fields to change; null clears a field. ${METRIC_HELP}`,
      inputSchema: z.object({
        goal_id: z.string(),
        title: z.string().min(1).max(500).optional(),
        description: z.string().max(5000).nullable().optional(),
        status: z.enum(['ACTIVE', 'COMPLETED', 'ARCHIVED']).optional(),
        priority: z.enum(['LOW', 'MEDIUM', 'HIGH']).optional(),
        metric: z.string().max(100).nullable().optional(),
        target_value: value.nullable().optional().describe(VALUE_HELP),
        start_value: value.nullable().optional().describe(VALUE_HELP),
        target_date: z.string().nullable().optional().describe('YYYY-MM-DD, null to clear'),
        event_ids: z.array(z.string()).optional().describe('Replace linked events with these')
      }),
      needsApproval: async () => aiSettings.aiRequireToolApproval,
      execute: async ({ goal_id, ...args }) => {
        const existing = await prisma.goal.findFirst({
          where: { id: goal_id, userId },
          select: { metric: true }
        })
        if (!existing) return { error: 'Goal not found' }

        const metric = args.metric !== undefined ? args.metric : existing.metric
        const targetValue =
          args.target_value === null ? null : parseGoalValue(metric, args.target_value)
        const startValue =
          args.start_value === null ? null : parseGoalValue(metric, args.start_value)
        const bad = invalidValue({
          target_value: targetValue ?? undefined,
          start_value: startValue ?? undefined
        })
        if (bad) return { error: `Could not parse ${bad}. ${VALUE_HELP}` }

        try {
          await updateGoal(userId, goal_id, {
            title: args.title,
            description: args.description,
            status: args.status,
            priority: args.priority,
            metric: args.metric,
            targetValue,
            startValue,
            targetDate: args.target_date,
            eventIds: args.event_ids
          })
          // Re-derive rowing current value when the metric/target changed.
          if (getRowingGoalMetric(metric)) await refreshRowingGoalProgress(userId).catch(() => {})
          const goal = await prisma.goal.findFirst({
            where: { id: goal_id, userId },
            select: goalSelect
          })
          return { success: true, goal: formatGoal(goal) }
        } catch (e) {
          return { error: errorMessage(e) }
        }
      }
    }),

    delete_goal: tool({
      description:
        "Permanently delete one of the athlete's goals. Prefer update_goal with status ARCHIVED or COMPLETED unless they ask to delete.",
      inputSchema: z.object({ goal_id: z.string() }),
      needsApproval: async () => aiSettings.aiRequireToolApproval,
      execute: async ({ goal_id }) => {
        try {
          await deleteGoal(userId, goal_id)
          return { success: true, deleted_goal_id: goal_id }
        } catch (e) {
          return { error: errorMessage(e) }
        }
      }
    })
  }
}
