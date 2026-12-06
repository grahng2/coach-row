import { tool } from 'ai'
import { z } from 'zod/v3'
import { dispatchTask } from '../task-dispatcher'
import { prisma } from '../../utils/db'
import {
  getStartOfDaysAgoUTC,
  formatDateUTC,
  formatUserDate,
  getUserLocalDate,
  getStartOfLocalDateUTC,
  getEndOfLocalDateUTC
} from '../../utils/date'
import {
  calculatePMCForDateRange,
  calculateProjectedPMC,
  getFormStatus,
  getInitialPMCValues
} from '../../utils/training-stress'
import type { AiSettings } from '../ai-user-settings'

const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format')

const DAY_MS = 24 * 60 * 60 * 1000
const roundToOne = (value: number) => Math.round(value * 10) / 10
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

const estimateTssFromWorkoutType = (durationMinutes: number, type?: string | null) => {
  const normalizedType = (type || '').toLowerCase()
  const hourlyTss =
    normalizedType.includes('recovery') || normalizedType.includes('easy')
      ? 30
      : normalizedType.includes('vo2') || normalizedType.includes('anaerobic')
        ? 85
        : normalizedType.includes('threshold') || normalizedType.includes('tempo')
          ? 70
          : 50
  return roundToOne((durationMinutes / 60) * hourlyTss)
}

const resolveWorkoutTss = (workout: {
  tss?: number | null
  durationSec?: number | null
  type?: string | null
}) => {
  if (typeof workout.tss === 'number' && Number.isFinite(workout.tss)) {
    return workout.tss
  }

  if (typeof workout.durationSec === 'number' && workout.durationSec > 0) {
    return estimateTssFromWorkoutType(workout.durationSec / 60, workout.type)
  }

  return 0
}

const buildForecastSummary = ({
  endDate,
  focusMetric,
  startCtl,
  finalCtl,
  finalTsb,
  predictionsCount
}: {
  endDate: string
  focusMetric?: 'FTP' | 'PeakPower' | 'CTL' | 'TSB' | null
  startCtl: number
  finalCtl: number
  finalTsb: number
  predictionsCount: number
}) => {
  const focusLineMap: Record<string, string> = {
    FTP: `Focus metric: FTP trend is supported by a CTL delta of ${roundToOne(finalCtl - startCtl)}.`,
    PeakPower: `Focus metric: Peak power readiness is tied to fatigue management (TSB ${finalTsb >= 0 ? '+' : ''}${finalTsb}).`,
    CTL: `Focus metric: CTL is projected to move from ${startCtl} to ${finalCtl}.`,
    TSB: `Focus metric: TSB is projected at ${finalTsb >= 0 ? '+' : ''}${finalTsb} by ${endDate}.`
  }

  const trainingPhase =
    finalTsb >= 5
      ? 'a fresher phase'
      : finalTsb >= -10
        ? 'a balanced build phase'
        : 'a heavy load phase'

  return `Projected through ${endDate} (${predictionsCount} days): CTL ${finalCtl}, TSB ${finalTsb >= 0 ? '+' : ''}${finalTsb}, indicating ${trainingPhase}. ${focusMetric ? focusLineMap[focusMetric] : ''}`.trim()
}

export const analysisTools = (userId: string, timezone: string, settings: AiSettings) => ({
  analyze_training_load: tool({
    description:
      'Analyze training load over a date range: current fitness (CTL), fatigue (ATL), form (TSB), 7/28-day load, weekly totals and ramp rate. Same numbers as the Performance page. Check baseline_reliable before judging fitness or form: when false, too little history exists before the range and fitness is understated / form too negative.',
    inputSchema: z.object({
      start_date: isoDateSchema.describe('Start date (YYYY-MM-DD)'),
      end_date: isoDateSchema.optional().describe('End date (YYYY-MM-DD), default today')
    }),
    execute: async ({ start_date, end_date }) => {
      // Calendar-day anchors at UTC midnight, like /api/performance/pmc.
      const start = new Date(`${start_date}T00:00:00Z`)
      const end = end_date ? new Date(`${end_date}T00:00:00Z`) : getUserLocalDate(timezone)
      if (start > end) return { error: 'start_date must be on or before end_date' }

      // Compute from at least 6 weeks before the end so 7/28-day load and the
      // baseline check below see complete data.
      const calcStart = new Date(Math.min(start.getTime(), end.getTime() - 41 * DAY_MS))
      const initial = await getInitialPMCValues(userId, calcStart)
      const [metrics, earliest] = await Promise.all([
        calculatePMCForDateRange(calcStart, end, userId, initial.ctl, initial.atl),
        prisma.workout.findFirst({
          where: { userId, isDuplicate: false },
          orderBy: { date: 'asc' },
          select: { date: true }
        })
      ])
      if (metrics.length === 0) return { error: 'No data for this range' }

      const last = metrics[metrics.length - 1]!
      const weekAgo = metrics[metrics.length - 8]
      const loadSum = (days: number) =>
        Math.round(metrics.slice(-days).reduce((sum, m) => sum + m.tss, 0))
      const inRange = metrics.filter((m) => m.date >= start)

      // Weekly totals (weeks start Monday), last 12 weeks of the range.
      const weekly = new Map<string, { tss: number; days_trained: number }>()
      for (const m of inRange) {
        const monday = new Date(m.date)
        monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7))
        const key = formatDateUTC(monday)
        const week = weekly.get(key) ?? { tss: 0, days_trained: 0 }
        week.tss += m.tss
        if (m.tss > 0) week.days_trained++
        weekly.set(key, week)
      }

      const historyWeeks = earliest
        ? Math.max(0, Math.floor((start.getTime() - earliest.date.getTime()) / (7 * DAY_MS)))
        : 0
      // Fitness (CTL) is a ~6-week average: it needs 6+ weeks of history before the
      // range AND regular training in the 6 weeks ending at the range end.
      // ponytail: 5-of-6 active weeks is a heuristic; tune if it flags real breaks.
      const last42 = metrics.slice(-42)
      const activeWeeksLast6 = [0, 1, 2, 3, 4, 5].filter((w) =>
        last42.slice(w * 7, w * 7 + 7).some((m) => m.tss > 0)
      ).length
      const baselineReliable = historyWeeks >= 6 && activeWeeksLast6 >= 5

      return {
        period: { start: start_date, end: formatDateUTC(last.date) },
        current: {
          fitness_ctl: roundToOne(last.ctl),
          fatigue_atl: roundToOne(last.atl),
          form_tsb: roundToOne(last.tsb),
          form_status: getFormStatus(last.tsb).status
        },
        load_7d: loadSum(7),
        load_28d: loadSum(28),
        ramp_rate_7d: weekAgo ? roundToOne(last.ctl - weekAgo.ctl) : null,
        range_total_tss: Math.round(inRange.reduce((sum, m) => sum + m.tss, 0)),
        days_trained: inRange.filter((m) => m.tss > 0).length,
        weekly_totals: [...weekly].slice(-12).map(([week_start, w]) => ({
          week_start,
          tss: Math.round(w.tss),
          days_trained: w.days_trained
        })),
        first_workout_date: earliest ? formatDateUTC(earliest.date) : null,
        history_weeks: historyWeeks,
        active_weeks_last_6: activeWeeksLast6,
        baseline_reliable: baselineReliable,
        ...(baselineReliable
          ? {}
          : {
              baseline_note: `Thin history: ${historyWeeks} week(s) of workouts before ${start_date}, ${activeWeeksLast6} of the last 6 weeks with training. Fitness (CTL) builds over ~6 weeks, so it is understated and form (TSB) looks more negative than it is. Do not recommend a deload on TSB alone; earlier training may simply not be synced.`
            })
      }
    }
  }),

  forecast_training_load: tool({
    description:
      'Forecast future CTL, ATL, and TSB over a date range using planned workouts or hypothetical workouts, and optionally highlight FTP/PeakPower outlook.',
    inputSchema: z.object({
      start_date: isoDateSchema.describe('Start date (YYYY-MM-DD)'),
      end_date: isoDateSchema.describe('End date (YYYY-MM-DD)'),
      planned_workouts: z
        .array(
          z.object({
            date: isoDateSchema.describe('Workout date (YYYY-MM-DD)'),
            tss: z.number().min(0).optional().describe('Workout TSS (preferred when known)'),
            type: z
              .string()
              .optional()
              .describe('Workout type (used for TSS estimation if needed)'),
            duration_minutes: z
              .number()
              .positive()
              .optional()
              .describe('Duration in minutes (used for TSS estimation)')
          })
        )
        .optional()
        .describe('Optional hypothetical workouts to simulate instead of current planned workouts'),
      focus_metric: z
        .enum(['FTP', 'PeakPower', 'CTL', 'TSB'])
        .optional()
        .describe('Optional metric to highlight in the summary')
    }),
    execute: async ({ start_date, end_date, planned_workouts, focus_metric }) => {
      if (start_date > end_date) {
        return { error: 'start_date must be on or before end_date' }
      }

      const startDate = new Date(`${start_date}T00:00:00Z`)
      const endDate = new Date(`${end_date}T00:00:00Z`)
      const initial = await getInitialPMCValues(userId, startDate)
      const todayDate = getUserLocalDate(timezone)
      const historicalEndDate = endDate < todayDate ? endDate : todayDate
      const hasHistoricalWindow = startDate <= historicalEndDate

      // Workout.date is a genuine DateTime timestamp (unlike PlannedWorkout.date's
      // @db.Date calendar column below), so the historical query must use the
      // athlete's local-day boundaries rather than the raw UTC-midnight anchors
      // used for calendar-day bookkeeping (startDate/endDate/historicalEndDate).
      const historicalQueryStart = getStartOfLocalDateUTC(timezone, start_date)
      const historicalQueryEnd = getEndOfLocalDateUTC(timezone, formatDateUTC(historicalEndDate))

      const completedWorkloads = hasHistoricalWindow
        ? (
            await prisma.workout.findMany({
              where: {
                userId,
                isDuplicate: false,
                date: { gte: historicalQueryStart, lte: historicalQueryEnd }
              },
              select: {
                date: true,
                tss: true,
                durationSec: true,
                type: true
              },
              orderBy: { date: 'asc' }
            })
          ).map((workout) => ({
            date: workout.date,
            tss: resolveWorkoutTss(workout)
          }))
        : []

      const futureProjectionStartDate = historicalEndDate
      const hasFutureWindow = futureProjectionStartDate <= endDate

      const projectedFutureWorkloads = hasFutureWindow
        ? planned_workouts?.length
          ? planned_workouts
              .map((workout) => {
                const resolvedTss =
                  workout.tss ??
                  (workout.duration_minutes
                    ? estimateTssFromWorkoutType(workout.duration_minutes, workout.type)
                    : 0)

                return {
                  date: new Date(`${workout.date}T00:00:00Z`),
                  tss: resolvedTss
                }
              })
              .filter(
                (workout) => workout.date >= futureProjectionStartDate && workout.date <= endDate
              )
          : (
              await prisma.plannedWorkout.findMany({
                where: {
                  userId,
                  date: { gte: futureProjectionStartDate, lte: endDate },
                  completionStatus: { not: 'COMPLETED' },
                  completed: { not: true }
                },
                select: {
                  date: true,
                  tss: true,
                  durationSec: true,
                  type: true
                },
                orderBy: { date: 'asc' }
              })
            ).map((workout) => ({
              date: workout.date,
              tss: resolveWorkoutTss(workout)
            }))
        : []

      const workloadsForProjection = [...completedWorkloads, ...projectedFutureWorkloads]

      const projected = calculateProjectedPMC(
        startDate,
        endDate,
        initial.ctl,
        initial.atl,
        workloadsForProjection
      )

      if (projected.length === 0) {
        return {
          predictions: [],
          summary: 'No forecast could be generated for the requested date range.'
        }
      }

      const predictions = projected.map((day) => ({
        date: formatDateUTC(day.date),
        ctl: roundToOne(day.ctl),
        atl: roundToOne(day.atl),
        tsb: roundToOne(day.tsb)
      }))

      const firstPrediction = predictions[0]!
      const finalPrediction = predictions[predictions.length - 1]!
      const ctlDelta = finalPrediction.ctl - firstPrediction.ctl

      const userProfile = await prisma.user.findUnique({
        where: { id: userId },
        select: { ftp: true }
      })

      const strongestRecentWorkout = await prisma.workout.findFirst({
        where: {
          userId,
          isDuplicate: false,
          maxWatts: { not: null },
          date: { gte: getStartOfDaysAgoUTC(timezone, 120) }
        },
        select: {
          maxWatts: true
        },
        orderBy: {
          maxWatts: 'desc'
        }
      })

      const days = Math.max(1, predictions.length)
      const freshnessBias = clamp(finalPrediction.tsb / 8, -2, 3)
      const loadBias = clamp(ctlDelta * 0.45, -6, 10)

      const ftp_forecast =
        userProfile?.ftp && userProfile.ftp > 0
          ? {
              ftp: roundToOne(userProfile.ftp + loadBias + freshnessBias),
              date: finalPrediction.date,
              confidence: roundToOne(
                clamp(
                  0.45 + Math.min(days, 21) / 60 + Math.min(Math.abs(ctlDelta), 8) / 30,
                  0.4,
                  0.9
                )
              )
            }
          : undefined

      const peak_power_forecast =
        strongestRecentWorkout?.maxWatts && strongestRecentWorkout.maxWatts > 0
          ? {
              peak_power: roundToOne(
                strongestRecentWorkout.maxWatts *
                  (1 + clamp(ctlDelta * 0.0015 + finalPrediction.tsb / 500, -0.03, 0.05))
              ),
              date: finalPrediction.date,
              confidence: roundToOne(clamp(0.4 + Math.min(days, 21) / 70, 0.35, 0.85))
            }
          : undefined

      return {
        predictions,
        summary: buildForecastSummary({
          endDate: finalPrediction.date,
          focusMetric: focus_metric,
          startCtl: firstPrediction.ctl,
          finalCtl: finalPrediction.ctl,
          finalTsb: finalPrediction.tsb,
          predictionsCount: predictions.length
        }),
        ...(ftp_forecast ? { ftp_forecast } : {}),
        ...(peak_power_forecast ? { peak_power_forecast } : {}),
        focus_metric: focus_metric || 'CTL'
      }
    }
  }),

  sync_data: tool({
    description:
      'Sync training and wellness data from all connected services (Strava, Whoop, Intervals.icu, Yazio, etc). Use this when the user says they just finished a workout or their data is out of date.',
    inputSchema: z.object({
      days: z.number().optional().default(3).describe('Number of days to sync back (default 3)')
    }),
    needsApproval: false,
    execute: async ({ days = 3 }) => {
      const startDate = formatUserDate(getStartOfDaysAgoUTC(timezone, days), timezone, 'yyyy-MM-dd')
      const endDate = formatUserDate(new Date(), timezone, 'yyyy-MM-dd')

      try {
        const handle = await dispatchTask(
          'ingest-all',
          { userId, startDate, endDate },
          {
            tags: [`user:${userId}`, 'manual-sync'],
            concurrencyKey: userId
          }
        )
        return {
          success: true,
          run_id: handle.id,
          message: `Data synchronization for the last ${days} days has been started. Poll with get_async_job_status using job_type=trigger_run.`
        }
      } catch (e: any) {
        return { error: `Failed to trigger sync: ${e.message}` }
      }
    }
  }),

  generate_report: tool({
    description:
      'Trigger the generation of a detailed analysis report. Use this when the user wants a structured summary of their progress.',
    inputSchema: z.object({
      type: z
        .enum(
          settings.nutritionTrackingEnabled
            ? ['WEEKLY_TRAINING', 'LAST_3_WORKOUTS', 'LAST_3_NUTRITION', 'WEEKLY_NUTRITION']
            : ['WEEKLY_TRAINING', 'LAST_3_WORKOUTS']
        )
        .describe('The type of report to generate')
    }),
    needsApproval: false,
    execute: async ({ type }) => {
      // Final check in case the model hallucinates a disabled option
      if (type.includes('NUTRITION') && !settings.nutritionTrackingEnabled) {
        return {
          error:
            'Nutrition tracking is currently disabled. Please enable it in your settings to generate nutrition reports.'
        }
      }

      const TEMPLATE_MAP: Record<string, string> = {
        LAST_3_WORKOUTS: '00000000-0000-0000-0000-000000000001',
        WEEKLY_TRAINING: '00000000-0000-0000-0000-000000000002',
        LAST_3_NUTRITION: '00000000-0000-0000-0000-000000000003',
        WEEKLY_NUTRITION: '00000000-0000-0000-0000-000000000004'
      }

      const templateId = TEMPLATE_MAP[type]
      if (!templateId) return { error: `Invalid report type: ${type}` }

      // Create report record
      const report = await prisma.report.create({
        data: {
          userId,
          type: type.includes('NUTRITION') ? 'NUTRITION_ANALYSIS' : 'TRAINING_ANALYSIS',
          status: 'PENDING',
          dateRangeStart: getStartOfDaysAgoUTC(timezone, type.includes('WEEKLY') ? 7 : 30),
          dateRangeEnd: new Date(),
          templateId
        }
      })

      try {
        await dispatchTask(
          'generate-report',
          { userId, reportId: report.id, templateId },
          {
            tags: [`user:${userId}`, `report:${report.id}`],
            concurrencyKey: userId
          }
        )
        return {
          success: true,
          report_id: report.id,
          message: `${type.replace('_', ' ')} report generation has started. Poll with get_async_job_status using job_type=report and this report_id.`
        }
      } catch (e: any) {
        return { error: `Failed to trigger report generation: ${e.message}` }
      }
    }
  }),

  create_chart: tool({
    description: 'Generate a chart visualization for the chat UI.',
    inputSchema: z
      .object({
        type: z
          .enum([
            'line',
            'bar',
            'doughnut',
            'radar',
            'scatter',
            'area',
            'stackedBar',
            'bubble',
            'mixed'
          ])
          .describe('Type of chart'),
        title: z.string(),
        labels: z.array(z.string()).optional().default([]).describe('X-axis labels'),
        datasets: z.array(
          z.object({
            label: z.string(),
            type: z.enum(['line', 'bar']).optional(),
            data: z.array(
              z.union([
                z.number(),
                z.object({
                  x: z.number(),
                  y: z.number(),
                  r: z.number().optional()
                })
              ])
            ),
            color: z.string().optional(),
            backgroundColor: z.union([z.string(), z.array(z.string())]).optional(),
            borderColor: z.union([z.string(), z.array(z.string())]).optional(),
            borderWidth: z.number().optional(),
            tension: z.number().optional(),
            fill: z.boolean().optional(),
            pointRadius: z.number().optional(),
            pointHoverRadius: z.number().optional(),
            yAxisID: z.string().optional(),
            borderDash: z.array(z.number()).optional()
          })
        ),
        options: z.record(z.string(), z.any()).optional()
      })
      .superRefine((value, ctx) => {
        const isScatter = value.type === 'scatter'
        const isBubble = value.type === 'bubble'
        const requiresObjectPoints = isScatter || isBubble
        const requiresLabels = !isScatter && !isBubble
        const isMixed = value.type === 'mixed'

        for (const [index, dataset] of value.datasets.entries()) {
          const hasObjectPoints = dataset.data.some(
            (point) => typeof point === 'object' && point !== null
          )
          const hasNumericPoints = dataset.data.some((point) => typeof point === 'number')

          if (requiresObjectPoints) {
            if (hasNumericPoints) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['datasets', index, 'data'],
                message: `${value.type} charts require { x, y } point objects.`
              })
            }
          } else if (hasObjectPoints) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['datasets', index, 'data'],
              message: `${value.type} charts require numeric data points.`
            })
          }

          if (isMixed && dataset.type && dataset.type !== 'line' && dataset.type !== 'bar') {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['datasets', index, 'type'],
              message: 'Mixed chart datasets only support type "line" or "bar".'
            })
          }

          if (
            requiresLabels &&
            value.labels.length > 0 &&
            dataset.data.length !== value.labels.length
          ) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['datasets', index, 'data'],
              message: 'Dataset length must match labels length.'
            })
          }
        }
      }),
    execute: async (args) => {
      return { success: true, ...args }
    }
  })
})
