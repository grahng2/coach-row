import { tool } from 'ai'
import { z } from 'zod/v3'
import { prisma } from '../db'
import { rowingTestService } from '../services/rowingTestService'
import {
  applyRowingZoneEstimate,
  estimateRowingZones,
  saveRowingZones
} from '../services/rowingZoneEstimateService'
import type { AiSettings } from '../ai-user-settings'
import {
  ROWING_TESTS,
  formatRowingGoalValue,
  formatDurationClock,
  formatSplit,
  getRowingTest,
  formatRowingZoneLines,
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

const WINDOWS = ['6w', '6m', '12m', 'all'] as const

// Write tools follow the user's approval setting; without settings, always ask.
export const rowingTestTools = (
  userId: string,
  aiSettings?: Pick<AiSettings, 'aiRequireToolApproval'>
) => {
  const needsApproval = async () => aiSettings?.aiRequireToolApproval ?? true
  return {
    log_rowing_test: tool({
      description:
        'Save a max-effort standard rowing test score (500m, 1k, 2k, 5k, 6k, 10k, 30min, 60min), e.g. from a PM5 photo. Call it in addition to create_manual_workout (pass the new workout id) when the piece is a max-effort standard test. If this is the newest 2k, it also saves the 2k reference and power zones on the rowing profile, so no apply_rowing_zones call is needed afterwards. Distance tests take the total time in seconds; timed tests take the metres rowed.',
      inputSchema: z.object({
        test_type: z.enum(TEST_TYPES).describe('Test type'),
        result: z
          .number()
          .positive()
          .describe('Seconds for distance tests (6:55.0 = 415), metres for 30/60 min tests'),
        date: z.string().describe('Date the test was rowed (YYYY-MM-DD)'),
        stroke_rate_spm: z
          .number()
          .min(10)
          .max(60)
          .optional()
          .describe('Average stroke rate (spm)'),
        workout_id: z.string().optional().describe('ID of the logged workout for this piece'),
        notes: z.string().max(500).optional()
      }),
      needsApproval,
      execute: async ({ test_type, result, date, stroke_rate_spm, workout_id, notes }) => {
        const parsedDate = new Date(date)
        if (Number.isNaN(parsedDate.getTime())) return { error: 'Invalid date. Use YYYY-MM-DD.' }
        if (parsedDate.getTime() > Date.now() + 86_400_000)
          return { error: 'Date is in the future.' }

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
        "Read the athlete's saved rowing training zones (Recovery/UT2/UT1/AT/TR/AN: split /500m, watts, stroke rate, HR) and, when `window` is given or nothing is saved yet, the zones estimated from recent rows in that window. Use when the athlete asks about training zones, bands, target splits or HR, or whether zones should be updated from recent rows. Read-only: it never saves. To save zones use apply_rowing_zones.",
      inputSchema: z.object({
        window: z
          .enum(['6w', '6m', '12m', 'all'])
          .optional()
          .describe('Estimate zones from rows in the last 6 weeks, 6 months, 12 months or all time')
      }),
      execute: async ({ window }) => {
        const r = await estimateRowingZones(userId, window ?? '6w')
        const { current } = r
        // Nothing saved: include the estimate anyway, or the model computes zones itself.
        const nothingSaved = !current.twoKSec && !current.maxHr
        return {
          ...(nothingSaved && {
            note: 'No rowing zones are saved yet. The estimate below comes from recent rows; offer to save it with apply_rowing_zones.'
          }),
          current: {
            zones: rowingZoneRows(current.powerZones, current.hrZones),
            two_k: current.twoKSec
              ? `${formatDurationClock(current.twoKSec)} (${formatSplit(current.twoKSec / 4)})`
              : null,
            max_hr: current.maxHr
          },
          ...((window || nothingSaved) && {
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
    }),

    apply_rowing_zones: tool({
      description:
        "Save rowing training zones to the athlete's Rowing profile (creates it if missing). Either pass `window` to save the zones estimated from rows in that window (same as Update on the Performance page; check them first with get_rowing_zones), or pass `two_k_sec` (2k time → power zones) and/or `max_hr` (→ HR zones) explicitly. Not needed after log_rowing_test for a newest 2k: that already updates the power zones.",
      inputSchema: z.object({
        window: z
          .enum(WINDOWS)
          .optional()
          .describe('Save the estimate from the last 6 weeks, 6 months, 12 months or all time'),
        two_k_sec: z
          .number()
          .optional()
          .describe('2k time in seconds (6:28.0 = 388); sets 2k reference and power zones'),
        max_hr: z.number().optional().describe('Max heart rate (bpm); sets HR zones')
      }),
      needsApproval,
      execute: async ({ window, two_k_sec, max_hr }) => {
        if (window && (two_k_sec || max_hr)) {
          return { error: 'Pass either window or two_k_sec/max_hr, not both.' }
        }
        if (!window && !two_k_sec && !max_hr) {
          return { error: 'Pass window, or two_k_sec and/or max_hr.' }
        }
        if (two_k_sec !== undefined && !(two_k_sec >= 240 && two_k_sec <= 960)) {
          return {
            error: '2k time looks implausible (split outside 1:00–4:00 /500m). Use seconds.'
          }
        }
        if (max_hr !== undefined && !(max_hr >= 100 && max_hr <= 230)) {
          return { error: 'Max HR must be between 100 and 230 bpm.' }
        }

        if (window) {
          try {
            await applyRowingZoneEstimate(userId, window)
          } catch (err: any) {
            if (err?.statusCode === 422) return { error: 'No rowing data in this window.' }
            throw err
          }
        } else {
          await saveRowingZones(userId, { twoKSec: two_k_sec, maxHr: max_hr })
        }

        const { current } = await estimateRowingZones(userId, window ?? '6w')
        return {
          success: true,
          two_k: current.twoKSec
            ? `${formatDurationClock(current.twoKSec)} (${formatSplit(current.twoKSec / 4)})`
            : null,
          max_hr: current.maxHr,
          zones: formatRowingZoneLines(current.powerZones, current.hrZones)
        }
      }
    }),

    delete_rowing_test: tool({
      description:
        'Delete one rowing test result by id (ids come from get_rowing_tests). Does not change the saved zones.',
      inputSchema: z.object({ id: z.string().describe('Test result id') }),
      needsApproval,
      execute: async ({ id }) => {
        const deleted = await rowingTestService.remove(userId, id)
        return deleted ? { success: true, id } : { error: 'Test result not found' }
      }
    })
  }
}
