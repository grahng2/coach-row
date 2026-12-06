import { tool } from 'ai'
import { z } from 'zod/v3'
import { prisma } from '../db'
import { rowingTestService } from '../services/rowingTestService'
import { estimateRowingZones } from '../services/rowingZoneEstimateService'
import {
  ROWING_TESTS,
  formatRowingGoalValue,
  formatDurationClock,
  formatSplit,
  getRowingTest,
  rowingTestSplit,
  rowingZoneRows
} from '../../../shared/rowing'

const TEST_TYPES = ROWING_TESTS.map((t) => t.type) as [string, ...string[]]

const formatTest = (t: {
  id: string
  type: string
  value: number
  date: Date
  notes?: string | null
  workoutId?: string | null
}) => ({
  id: t.id,
  test: getRowingTest(t.type)?.label ?? t.type,
  test_type: t.type,
  date: t.date.toISOString().slice(0, 10),
  // e.g. "6:55.0 (1:43.8 /500m · 313 W)" or "8,012 m (1:52.3 /500m · 247 W)"
  result: formatRowingGoalValue(t.type, t.value),
  notes: t.notes ?? null,
  workout_id: t.workoutId ?? null
})

export const rowingTestTools = (userId: string) => ({
  log_rowing_test: tool({
    description:
      'Save a max-effort standard rowing test score (500m, 1k, 2k, 5k, 6k, 10k, 30min, 60min), e.g. from a PM5 photo. Call it in addition to create_manual_workout (pass the new workout id) when the piece is a max-effort standard test. A new newest 2k also updates the rowing zones. Distance tests take the total time in seconds; timed tests take the metres rowed.',
    inputSchema: z.object({
      test_type: z.enum(TEST_TYPES).describe('Test type'),
      result: z
        .number()
        .positive()
        .describe('Seconds for distance tests (6:55.0 = 415), metres for 30/60 min tests'),
      date: z.string().describe('Date the test was rowed (YYYY-MM-DD)'),
      stroke_rate_spm: z.number().min(10).max(60).optional().describe('Average stroke rate (spm)'),
      workout_id: z.string().optional().describe('ID of the logged workout for this piece'),
      notes: z.string().max(500).optional()
    }),
    needsApproval: async () => true,
    execute: async ({ test_type, result, date, stroke_rate_spm, workout_id, notes }) => {
      const parsedDate = new Date(date)
      if (Number.isNaN(parsedDate.getTime())) return { error: 'Invalid date. Use YYYY-MM-DD.' }
      if (parsedDate.getTime() > Date.now() + 86_400_000) return { error: 'Date is in the future.' }

      // Same plausibility check as POST /api/performance/rowing-tests (catches seconds-vs-minutes slips).
      const split = rowingTestSplit(test_type, result)
      if (!split || split < 60 || split > 240) {
        return {
          error:
            'Result looks implausible for this test (split outside 1:00–4:00 /500m). Distance tests take seconds, timed tests metres.'
        }
      }

      if (workout_id) {
        const workout = await prisma.workout.findFirst({
          where: { id: workout_id, userId },
          select: { id: true }
        })
        if (!workout) return { error: 'Workout not found' }
      }

      const { test, updatedProfiles } = await rowingTestService.create(userId, {
        type: test_type,
        value: result,
        date: parsedDate,
        strokeRate: stroke_rate_spm ?? null,
        notes: notes ?? null,
        workoutId: workout_id ?? null
      })

      return {
        success: true,
        ...formatTest(test),
        updated_rowing_profiles: updatedProfiles,
        message: updatedProfiles
          ? 'Saved. This is the newest 2k, so the rowing 2k reference and power zones were updated.'
          : 'Saved.'
      }
    }
  }),

  get_rowing_tests: tool({
    description:
      "List the athlete's rowing test history (500m … 60min), newest first, with result, split /500m and watts.",
    inputSchema: z.object({
      test_type: z.enum(TEST_TYPES).optional().describe('Only this test type')
    }),
    execute: async ({ test_type }) => {
      const tests = await rowingTestService.list(userId)
      return {
        tests: tests.filter((t) => !test_type || t.type === test_type).map(formatTest)
      }
    }
  }),

  get_rowing_zones: tool({
    description:
      "Read the athlete's saved rowing training zones (Recovery/UT2/UT1/AT/TR/AN: split /500m, watts, stroke rate, HR) and, when `window` is given, the zones estimated from recent rows in that window. Use when the athlete asks about training zones, bands, target splits or HR, or whether zones should be updated from recent rows. This tool does not save: the athlete applies estimated zones on the Performance page.",
    inputSchema: z.object({
      window: z
        .enum(['6w', '6m', '12m', 'all'])
        .optional()
        .describe('Estimate zones from rows in the last 6 weeks, 6 months, 12 months or all time')
    }),
    execute: async ({ window }) => {
      const r = await estimateRowingZones(userId, window ?? '6w')
      const { current } = r
      return {
        current: {
          zones: rowingZoneRows(current.powerZones, current.hrZones),
          two_k: current.twoKSec
            ? `${formatDurationClock(current.twoKSec)} (${formatSplit(current.twoKSec / 4)})`
            : null,
          max_hr: current.maxHr
        },
        ...(window && {
          estimate: {
            window: r.window,
            basis_2k: r.twoK && {
              time: formatDurationClock(r.twoK.sec),
              split: formatSplit(r.twoK.splitSec),
              watts: r.twoK.watts,
              basis: r.twoK.basis,
              date: r.twoK.date,
              workout_id: r.twoK.workoutId
            },
            basis_max_hr: r.maxHr && {
              bpm: r.maxHr.bpm,
              basis: r.maxHr.basis,
              date: r.maxHr.date,
              workout_id: r.maxHr.workoutId
            },
            sessions: r.sessions,
            data_since: r.firstSessionDate,
            zones: rowingZoneRows(r.powerZones, r.hrZones)
          }
        })
      }
    }
  })
})
