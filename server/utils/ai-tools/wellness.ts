import { tool } from 'ai'
import { z } from 'zod/v3'
import { prisma } from '../../utils/db'
import {
  getStartOfDayUTC,
  getEndOfDayUTC,
  formatUserDate,
  formatDateUTC,
  getStartOfLocalDateUTC,
  getEndOfLocalDateUTC
} from '../../utils/date'

const SUMMARY_METRICS = [
  'hrv',
  'restingHr',
  'sleepHours',
  'sleepScore',
  'stress',
  'steps',
  'recoveryScore'
] as const

type SummaryMetric = (typeof SUMMARY_METRICS)[number]
type SummaryRow = { date: Date } & Partial<Record<SummaryMetric, number | null>>

const round1 = (n: number) => Math.round(n * 10) / 10

/**
 * Per-metric stats over the range. Trend compares the average of the most
 * recent half of the days that have data against the older half.
 */
export function summarizeWellness(rows: SummaryRow[]) {
  const sorted = [...rows].sort((a, b) => a.date.getTime() - b.date.getTime())
  const summary: Record<string, unknown> = {}
  for (const metric of SUMMARY_METRICS) {
    const values = sorted
      .map((r) => r[metric])
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    if (values.length === 0) continue
    const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
    const entry: Record<string, unknown> = {
      avg: round1(avg(values)),
      min: round1(Math.min(...values)),
      max: round1(Math.max(...values)),
      days_with_data: values.length
    }
    if (values.length >= 2) {
      const half = Math.floor(values.length / 2)
      const older = avg(values.slice(0, half))
      const recent = avg(values.slice(values.length - half))
      const delta = round1(recent - older)
      entry.trend = {
        older_half_avg: round1(older),
        recent_half_avg: round1(recent),
        delta,
        direction: delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat'
      }
    }
    summary[metric] = entry
  }
  return summary
}

const toMinutes = (secs: number | null) => (secs == null ? null : Math.round(secs / 60))

export const wellnessTools = (userId: string, timezone: string) => ({
  get_wellness_metrics: tool({
    description:
      'Fetch daily wellness and recovery metrics (HRV, resting HR, sleep incl. stages, stress, steps, recovery score, etc.) plus a computed summary (avg/min/max and recent-vs-older-half trend per metric) when the range spans 2+ days. Use this when the user asks about recovery, sleep, how they are feeling, or wellness patterns/trends over recent days or weeks; for "recent patterns" without a range, default to the last 14-30 days. Interpret the summary numbers rather than recomputing them. Stress is on a 0-10 scale (Garmin all-day stress divided by 10).',
    inputSchema: z.object({
      start_date: z.string().describe('Start date in ISO format (YYYY-MM-DD)'),
      end_date: z
        .string()
        .optional()
        .describe('End date in ISO format (YYYY-MM-DD). If not provided, defaults to start_date')
    }),
    execute: async ({ start_date, end_date }) => {
      const start = new Date(`${start_date}T00:00:00Z`)
      const end = end_date ? new Date(`${end_date}T00:00:00Z`) : start

      const wellness = await prisma.wellness.findMany({
        where: {
          userId,
          date: {
            gte: start,
            lte: end
          }
        },
        orderBy: { date: 'desc' },
        select: {
          id: true,
          date: true,
          recoveryScore: true,
          hrv: true,
          hrvSdnn: true,
          restingHr: true,
          avgSleepingHr: true,
          sleepHours: true,
          sleepScore: true,
          sleepDeepSecs: true,
          sleepRemSecs: true,
          sleepLightSecs: true,
          sleepAwakeSecs: true,
          respiration: true,
          spO2: true,
          steps: true,
          readiness: true,
          fatigue: true,
          soreness: true,
          stress: true,
          mood: true
        }
      })

      if (wellness.length === 0) {
        return { message: 'No wellness data found for the specified date range' }
      }

      const isRange = (end_date || start_date) !== start_date

      return {
        count: wellness.length,
        date_range: {
          start: start_date,
          end: end_date || start_date
        },
        ...(isRange ? { summary: summarizeWellness(wellness) } : {}),
        metrics: wellness.map((w) => ({
          date: formatDateUTC(w.date),
          recovery: {
            recovery_score: w.recoveryScore,
            hrv: w.hrv,
            hrv_sdnn: w.hrvSdnn,
            resting_hr: w.restingHr,
            readiness: w.readiness
          },
          sleep: {
            hours: w.sleepHours,
            score: w.sleepScore,
            spo2: w.spO2,
            avg_sleeping_hr: w.avgSleepingHr,
            respiration: w.respiration,
            deep_min: toMinutes(w.sleepDeepSecs),
            rem_min: toMinutes(w.sleepRemSecs),
            light_min: toMinutes(w.sleepLightSecs),
            awake_min: toMinutes(w.sleepAwakeSecs)
          },
          activity: {
            steps: w.steps
          },
          subjective: {
            fatigue: w.fatigue,
            soreness: w.soreness,
            stress: w.stress,
            mood: w.mood
          }
        }))
      }
    }
  })
})
