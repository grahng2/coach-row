import { tool } from 'ai'
import { z } from 'zod/v3'
import type { AiSettings } from '../ai-user-settings'
import {
  formatDateUTC,
  getUserLocalDate,
  parseCalendarDate,
  parseDateTimeInTimezone
} from '../date'
import { bodyMeasurementService } from '../services/bodyMeasurementService'
import { logWellnessEntry } from '../wellness-writes'
import { normalizeWellnessFields } from '../wellnessNormalization'

const scale10 = (what: string) =>
  z.number().int().min(1).max(10).optional().describe(`${what}, 1-10`)

// tool arg -> Wellness column
const FIELD_MAP = {
  sleep_hours: 'sleepHours',
  sleep_quality: 'sleepQuality',
  hrv: 'hrv',
  resting_hr: 'restingHr',
  soreness: 'soreness',
  fatigue: 'fatigue',
  stress: 'stress',
  mood: 'mood',
  motivation: 'motivation',
  weight: 'weight',
  body_fat: 'bodyFat',
  spo2: 'spO2',
  readiness: 'readiness',
  comments: 'comments'
} as const

export const wellnessWriteTools = (userId: string, timezone: string, aiSettings: AiSettings) => ({
  log_wellness: tool({
    description:
      "Log or edit the athlete's daily wellness for one day (sleep, HRV, resting HR, subjective scores, weight, body fat, SpO2, notes). Merges into that day's record: only the given fields change, others are kept. Weight/body fat also go into body measurements.",
    inputSchema: z.object({
      date: z
        .string()
        .optional()
        .describe("Calendar day YYYY-MM-DD (athlete's local). Default: today."),
      sleep_hours: z.number().min(0).max(24).optional(),
      sleep_quality: scale10('Subjective sleep quality'),
      hrv: z.number().positive().optional().describe('HRV rMSSD in ms'),
      resting_hr: z.number().int().min(20).max(150).optional().describe('bpm'),
      soreness: scale10('Soreness (higher = more sore)'),
      fatigue: scale10('Fatigue (higher = more tired)'),
      stress: scale10('Stress (higher = more stressed)'),
      mood: scale10('Mood (higher = better)'),
      motivation: scale10('Motivation (higher = more)'),
      weight: z.number().min(20).max(400).optional().describe('kg'),
      body_fat: z.number().min(1).max(70).optional().describe('Body fat %'),
      spo2: z.number().min(50).max(100).optional().describe('Blood oxygen %'),
      readiness: z.number().int().min(1).max(100).optional().describe('Readiness 1-100'),
      comments: z.string().max(1000).optional()
    }),
    needsApproval: async () => aiSettings.aiRequireToolApproval,
    execute: async ({ date, ...args }) => {
      const day = date ? parseCalendarDate(date) : getUserLocalDate(timezone)
      if (!day) return { error: `Invalid date "${date}", expected YYYY-MM-DD.` }

      const data: Record<string, any> = {}
      for (const [arg, column] of Object.entries(FIELD_MAP)) {
        const v = (args as any)[arg]
        if (v !== undefined && v !== null) data[column] = v
      }
      if (Object.keys(data).length === 0) return { error: 'No wellness fields given.' }

      try {
        const record = await logWellnessEntry(userId, day, normalizeWellnessFields(data), 'manual')
        const saved = Object.fromEntries(
          Object.entries(FIELD_MAP)
            .filter(([, column]) => column in data)
            .map(([arg, column]) => [arg, (record as any)[column]])
        )
        return { success: true, id: record.id, date: formatDateUTC(record.date), saved }
      } catch (e: any) {
        return { error: e?.message || 'Failed to save wellness' }
      }
    }
  }),

  log_body_measurement: tool({
    description:
      'Log a body measurement entry (e.g. weight, body_fat_pct, muscle_mass_kg, height, waist, chest, hips, thigh, arm, neck). Units like kg/lb, cm/in, pct are normalized. For weight on a day, log_wellness also works.',
    inputSchema: z.object({
      recorded_at: z
        .string()
        .optional()
        .describe("YYYY-MM-DD or local datetime 'YYYY-MM-DD HH:mm'. Default: now."),
      metric_key: z.string().min(1).describe('e.g. weight, body_fat_pct, waist'),
      value: z.number(),
      unit: z.string().min(1).describe('e.g. kg, lb, cm, in, pct'),
      notes: z.string().max(1000).optional()
    }),
    needsApproval: async () => aiSettings.aiRequireToolApproval,
    execute: async ({ recorded_at, metric_key, value, unit, notes }) => {
      const recordedAt = recorded_at
        ? // Date-only = local noon, so it stays on that day in the user's timezone.
          parseDateTimeInTimezone(
            parseCalendarDate(recorded_at) ? `${recorded_at} 12:00` : recorded_at,
            timezone
          )
        : new Date()
      if (!recordedAt) return { error: `Invalid recorded_at "${recorded_at}".` }

      try {
        const entry = await bodyMeasurementService.recordEntry({
          userId,
          recordedAt,
          metricKey: metric_key.trim(),
          value,
          unit,
          notes: notes ?? null,
          source: 'manual_measurement'
        })
        return {
          success: true,
          id: entry.id,
          metric_key: entry.metricKey,
          value: entry.value,
          unit: entry.unit,
          recorded_at: entry.recordedAt.toISOString()
        }
      } catch (e: any) {
        return { error: e?.message || 'Failed to save measurement' }
      }
    }
  })
})
