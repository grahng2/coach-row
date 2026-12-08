import { tool } from 'ai'
import { z } from 'zod/v3'
import { prisma } from '../db'
import { rowingTestService } from '../services/rowingTestService'
import { loadRowingProfile, saveRowingZones } from '../services/rowingZoneEstimateService'
import {
  applyRowingThresholds,
  autoUpdateRowingThresholds,
  estimateRowingThresholds,
  setRowingZoneModel,
  type ManualThresholdInput
} from '../services/rowingThresholdService'
import type { AiSettings } from '../ai-user-settings'
import {
  ROWING_TESTS,
  formatRowingGoalValue,
  formatSplit,
  getRowingTest,
  rowingTestSplit,
  rowingZoneRows,
  wattsToSplit
} from '../../../shared/rowing'
import {
  THREE_ZONE_NAMES,
  rowingSixZonesFromThresholds,
  rowingThreeZonesFromThresholds,
  thresholdLines,
  type RowingThresholds,
  type RowingZoneModel
} from '../../../shared/rowing-thresholds'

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
const MODELS = ['six', 'three'] as const

const THRESHOLD_HELP =
  'LT1 = aerobic threshold (~2 mmol/L lactate, top of UT2). LT2 = anaerobic threshold (~4 mmol/L / MLSS, top of UT1). Three-zone model: Z1 below LT1, Z2 between LT1 and LT2, Z3 at/above LT2. Thresholds adapt automatically after each sync and logged test.'

const r0 = (v: number | null | undefined) => (v == null ? null : Math.round(v))
const point = (watts: number | null, hr: number | null) =>
  watts == null && hr == null
    ? null
    : {
        split: watts != null ? formatSplit(wattsToSplit(watts)) : null,
        watts: r0(watts),
        hr: r0(hr)
      }

const formatThresholds = (th: RowingThresholds) => ({
  lt1: point(th.lt1Watts, th.lt1Hr),
  lt2: point(th.lt2Watts, th.lt2Hr),
  max_hr: r0(th.maxHr),
  hr_estimated_from_max_hr: th.hrEstimated,
  confidence: `${Math.round(th.confidence * 100)}%`,
  computed: th.computedAt?.slice(0, 10) ?? null,
  stale: th.stale,
  ...(th.stale && !!th.staleReason && { stale_reason: th.staleReason }),
  sources: th.sources
    .filter((s) => (s.weight ?? 0) >= 0.05)
    .sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0))
    .slice(0, 8)
    .map((s) => ({
      for: s.target,
      label: s.label,
      date: s.date.slice(0, 10),
      weight: `${Math.round((s.weight ?? 0) * 100)}%`
    }))
})

const THREE_RATES = ['≤20', '20–24', '24+']
const threeZoneRows = (th: RowingThresholds) => {
  const { powerZones: p, hrZones: h } = rowingThreeZonesFromThresholds(th)
  const s = (w: number) => formatSplit(wattsToSplit(w), false)
  return THREE_ZONE_NAMES.map((name, i) => {
    const pz = p?.[i]
    const hz = h?.[i]
    return {
      name,
      split: !pz
        ? '—'
        : i === 0
          ? `slower than ${s(pz.max + 1)}`
          : i === 2
            ? `faster than ${s(pz.min - 1)}`
            : `${s(pz.max)}–${s(pz.min)}`,
      watts: !pz
        ? '—'
        : i === 0
          ? `under ${pz.max + 1} W`
          : i === 2
            ? `over ${pz.min - 1} W`
            : `${pz.min}–${pz.max} W`,
      rate: THREE_RATES[i]!,
      hr: !hz
        ? '—'
        : i === 0
          ? `under ${hz.max + 1}`
          : i === 2
            ? `${hz.min}+`
            : `${hz.min}–${hz.max}`
    }
  })
}

const zoneViews = (th: RowingThresholds) => {
  const six = rowingSixZonesFromThresholds(th)
  return { six: rowingZoneRows(six.powerZones, six.hrZones), three: threeZoneRows(th) }
}

const pctDiff = (est: number | null, cur: number | null) =>
  est == null || cur == null || !cur ? null : Math.round((est / cur - 1) * 1000) / 10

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
      description: `Read the athlete's rowing thresholds and training zones: zone model in use (six bands Recovery/UT2/UT1/AT/TR/AN or three zones), saved LT1/LT2 (split /500m, watts, HR), max HR, confidence, staleness and the sources they come from, both zone views (split, watts, spm, HR), the last 28 days' time in the three zones, and a fresh estimate from rows in \`window\` (default 6m) with the % difference vs saved. ${THRESHOLD_HELP} Read-only: it never saves. To save use apply_rowing_zones (estimate/2k/max HR), set_rowing_thresholds (lab values) or set_rowing_zone_model.`,
      inputSchema: z.object({
        window: z
          .enum(WINDOWS)
          .optional()
          .describe(
            'Estimate from rows in the last 6 weeks, 6 months (default), 12 months or all time'
          )
      }),
      execute: async ({ window }) => {
        const r = await estimateRowingThresholds(userId, window ?? '6m')
        const cur = r.current.thresholds
        const est = r.thresholds
        const estHasData = [est.lt1Watts, est.lt2Watts, est.lt1Hr, est.lt2Hr, est.maxHr].some(
          (v) => v != null
        )
        const diff = cur && {
          lt1_watts_pct: pctDiff(est.lt1Watts, cur.lt1Watts),
          lt2_watts_pct: pctDiff(est.lt2Watts, cur.lt2Watts),
          lt1_hr_bpm: est.lt1Hr != null && cur.lt1Hr != null ? r0(est.lt1Hr - cur.lt1Hr) : null,
          lt2_hr_bpm: est.lt2Hr != null && cur.lt2Hr != null ? r0(est.lt2Hr - cur.lt2Hr) : null,
          max_hr_bpm: est.maxHr != null && cur.maxHr != null ? r0(est.maxHr - cur.maxHr) : null
        }
        const differs =
          !!diff &&
          [diff.lt1_watts_pct, diff.lt2_watts_pct].some((d) => d != null && Math.abs(d) >= 1.5)

        const notes: string[] = []
        if (!cur && estHasData)
          notes.push(
            'No thresholds are saved yet. Offer to save the estimate with apply_rowing_zones (window).'
          )
        else if (!cur)
          notes.push(
            'No thresholds saved and no rowing data in this window. Suggest a 2k test or logging rows.'
          )
        else if (differs && estHasData)
          notes.push(
            `The ${r.window} estimate differs ≥1.5% from the saved thresholds; offer apply_rowing_zones with window "${r.window}".`
          )
        if (cur?.stale)
          notes.push(
            `Saved thresholds are stale${cur.staleReason ? ` (${cur.staleReason})` : ''}; suggest a test (e.g. 2k or 30-min) to refresh them.`
          )
        if (r.current.manual)
          notes.push(
            'Some values are lab/manual (pinned, never auto-changed); clear them with set_rowing_thresholds clear=true.'
          )

        const d = r.distribution
        const total = d.seconds.reduce((a, b) => a + b, 0)
        const view = cur ?? (estHasData ? est : null)

        return {
          ...(notes.length > 0 && { note: notes.join(' ') }),
          model: r.current.model,
          current: cur ? formatThresholds(cur) : null,
          manual: r.current.manual,
          zones: view && { from: cur ? 'saved' : 'estimate', ...zoneViews(view) },
          last_28_days: {
            basis: d.basis,
            zones: THREE_ZONE_NAMES.map((name, i) => ({
              name,
              time: total ? `${Math.round((d.seconds[i]! / total) * 100)}%` : '0%',
              minutes: Math.round(d.seconds[i]! / 60),
              sessions: d.sessions[i]
            }))
          },
          estimate: estHasData
            ? {
                window: r.window,
                since: r.since,
                sessions_analyzed: r.sessionsAnalyzed,
                ...formatThresholds(est),
                diff_vs_saved: diff
              }
            : null
        }
      }
    }),

    apply_rowing_zones: tool({
      description: `Save rowing thresholds and zones to the athlete's Rowing profile (creates it if missing). Either pass \`window\` to save the LT1/LT2 estimated from rows in that window (same as Update on the Performance page; check first with get_rowing_zones), or pass \`two_k_sec\` (a 2k result → power zones; counts as a 2k test in the thresholds) and/or \`max_hr\` (→ HR zones; a stated max HR is pinned: automatic updates never overwrite it). Optional \`model\` switches the zone view (six bands or three zones). Lab/manual thresholds stay pinned. Not needed after log_rowing_test for a newest 2k. ${THRESHOLD_HELP}`,
      inputSchema: z.object({
        window: z
          .enum(WINDOWS)
          .optional()
          .describe('Save the estimate from the last 6 weeks, 6 months, 12 months or all time'),
        two_k_sec: z
          .number()
          .optional()
          .describe('2k time in seconds (6:28.0 = 388); sets 2k reference and power zones'),
        max_hr: z.number().optional().describe('Max heart rate (bpm); sets HR zones and is pinned'),
        model: z.enum(MODELS).optional().describe('Zone model: six bands or three zones')
      }),
      needsApproval,
      execute: async ({ window, two_k_sec, max_hr, model }) => {
        if (window && (two_k_sec || max_hr)) {
          return { error: 'Pass either window or two_k_sec/max_hr, not both.' }
        }
        if (!window && !two_k_sec && !max_hr) {
          return {
            error:
              'Pass window, or two_k_sec and/or max_hr. To only switch the zone model use set_rowing_zone_model.'
          }
        }
        if (two_k_sec !== undefined && !(two_k_sec >= 240 && two_k_sec <= 960)) {
          return {
            error: '2k time looks implausible (split outside 1:00–4:00 /500m). Use seconds.'
          }
        }
        if (max_hr !== undefined && !(max_hr >= 100 && max_hr <= 230)) {
          return { error: 'Max HR must be between 100 and 230 bpm.' }
        }

        let r
        if (window) {
          try {
            r = await applyRowingThresholds(userId, { window, model }, 'Chat: applied estimate')
          } catch (err: any) {
            if (err?.statusCode === 422) return { error: 'No rowing data in this window.' }
            throw err
          }
        } else {
          // A 2k is performance data, not a lab value: save it, then let the thresholds re-resolve.
          await saveRowingZones(userId, { twoKSec: two_k_sec, maxHr: max_hr, entered: true })
          await autoUpdateRowingThresholds(userId, 'Chat: 2k/max HR set', {
            force: true,
            ungated: true
          })
          if (model) await setRowingZoneModel(userId, model)
          r = await estimateRowingThresholds(userId)
        }

        const th = r.current.thresholds
        return {
          success: true,
          model: r.current.model,
          ...(th
            ? { thresholds: formatThresholds(th), zones: thresholdLines(th, r.current.model) }
            : {})
        }
      }
    }),

    set_rowing_thresholds: tool({
      description: `Save the athlete's own LT1/LT2 values from a lactate step test or lab report (watts and/or HR, optionally max HR). These are pinned: automatic updates never overwrite them until cleared. Values not passed keep any earlier lab value. Pass \`clear: true\` to drop all lab values and go back to fully automatic thresholds. ${THRESHOLD_HELP}`,
      inputSchema: z.object({
        lt1_watts: z.number().optional().describe('LT1 power (W), ~2 mmol/L'),
        lt2_watts: z.number().optional().describe('LT2 power (W), ~4 mmol/L / MLSS'),
        lt1_hr: z.number().optional().describe('HR at LT1 (bpm)'),
        lt2_hr: z.number().optional().describe('HR at LT2 (bpm)'),
        max_hr: z.number().optional().describe('Max HR (bpm)'),
        date: z.string().optional().describe('Date of the test (YYYY-MM-DD)'),
        note: z.string().max(300).optional().describe('E.g. lab name or protocol'),
        clear: z.boolean().optional().describe('Remove all lab/manual values')
      }),
      needsApproval,
      execute: async ({ clear, ...a }) => {
        if (clear) {
          // Clears even without data (no 422); then the current values stay until rows arrive.
          const r = await applyRowingThresholds(
            userId,
            { window: '12m', manual: null },
            'Chat: cleared lab thresholds'
          )
          const t = r.thresholds
          const fromData = [t.lt1Watts, t.lt2Watts, t.lt1Hr, t.lt2Hr, t.maxHr].some(
            (v) => v != null
          )
          return {
            success: true,
            cleared: true,
            message: fromData
              ? 'Lab values removed; thresholds are automatic again (re-estimated from the last 12 months).'
              : 'Lab values removed. No rowing data in the last 12 months, so the current thresholds and zones stay until new rows are synced; then they update automatically.'
          }
        }
        const given: ManualThresholdInput = {
          lt1Watts: a.lt1_watts,
          lt2Watts: a.lt2_watts,
          lt1Hr: a.lt1_hr,
          lt2Hr: a.lt2_hr,
          maxHr: a.max_hr
        }
        if (Object.values(given).every((v) => v === undefined))
          return {
            error:
              'Pass at least one of lt1_watts, lt2_watts, lt1_hr, lt2_hr, max_hr (or clear: true).'
          }
        for (const w of [a.lt1_watts, a.lt2_watts])
          if (w !== undefined && !(w >= 50 && w <= 800))
            return { error: 'Watts must be between 50 and 800.' }
        for (const h of [a.lt1_hr, a.lt2_hr, a.max_hr])
          if (h !== undefined && !(h >= 80 && h <= 230))
            return { error: 'Heart rate must be between 80 and 230 bpm.' }
        if (
          a.date &&
          (!/^\d{4}-\d{2}-\d{2}$/.test(a.date) || Number.isNaN(new Date(a.date).getTime()))
        )
          return { error: 'Invalid date. Use YYYY-MM-DD.' }

        // applyRowingThresholds replaces the stored manual set, so merge with what is there.
        const profile = await loadRowingProfile(userId)
        const prev = ((profile?.zoneConfiguration as any)?.rowingThresholds?.manual ??
          {}) as ManualThresholdInput
        const merged: ManualThresholdInput = { ...prev }
        for (const [k, v] of Object.entries(given)) if (v !== undefined) (merged as any)[k] = v
        // No date: new LT values → today; unchanged LT values (e.g. only max HR) keep the old date.
        merged.date = a.date
        if (a.note) merged.note = a.note

        if (
          merged.lt1Watts != null &&
          merged.lt2Watts != null &&
          merged.lt1Watts >= merged.lt2Watts
        )
          return { error: 'LT1 watts must be below LT2 watts.' }
        if (merged.lt1Hr != null && merged.lt2Hr != null && merged.lt1Hr >= merged.lt2Hr)
          return { error: 'LT1 HR must be below LT2 HR.' }
        if (merged.maxHr != null && merged.lt2Hr != null && merged.lt2Hr >= merged.maxHr)
          return { error: 'LT2 HR must be below max HR.' }

        const r = await applyRowingThresholds(
          userId,
          { window: '12m', manual: merged },
          'Chat: lab thresholds'
        )
        const th = r.current.thresholds
        return {
          success: true,
          manual: r.current.manual,
          model: r.current.model,
          ...(th
            ? { thresholds: formatThresholds(th), zones: thresholdLines(th, r.current.model) }
            : {})
        }
      }
    }),

    set_rowing_zone_model: tool({
      description:
        'Switch how rowing zones are shown and used: "six" (Recovery/UT2/UT1/AT/TR/AN) or "three" (Z1 below LT1, Z2 LT1–LT2, Z3 LT2+). Changes the view only, not the thresholds.',
      inputSchema: z.object({ model: z.enum(MODELS).describe('six or three') }),
      needsApproval,
      execute: async ({ model }: { model: RowingZoneModel }) => {
        await setRowingZoneModel(userId, model)
        return { success: true, model }
      }
    }),

    delete_rowing_test: tool({
      description:
        'Delete one rowing test result by id (ids come from get_rowing_tests). If it was the saved 2k reference, the 2k rolls back to the newest remaining 2k test and the thresholds/zones re-resolve.',
      inputSchema: z.object({ id: z.string().describe('Test result id') }),
      needsApproval,
      execute: async ({ id }) => {
        const deleted = await rowingTestService.remove(userId, id)
        return deleted ? { success: true, id } : { error: 'Test result not found' }
      }
    })
  }
}
