import { tool } from 'ai'
import { z } from 'zod/v3'
import { prisma } from '../db'
import { workoutRepository } from '../repositories/workoutRepository'
import {
  attachStreamToWorkout,
  workoutStreamRepository
} from '../repositories/workoutStreamRepository'
import { sportSettingsRepository } from '../repositories/sportSettingsRepository'
import { resolveWorkoutIntervals } from '../workout-intervals'
import { storedLapsOnlyResponse } from '../workout-laps'
import {
  alignHeartRate,
  appendLaps,
  appendStreams,
  backToBackGap,
  combineSummaries,
  fillHeartRateGaps,
  heartRateSummary,
  isDateOnly,
  markWorkoutAsDuplicate
} from '../workout-merge'
import { linkWorkoutToPlanned, unlinkWorkoutFromPlanned } from '../workout-link'
import {
  calculateWorkoutStress,
  recalculateStressAfterDate,
  updateNormalizedHr
} from '../calculate-workout-stress'
import { formatDateUTC, formatUserDate, getTimestampDateKey } from '../../utils/date'
import type { AiSettings } from '../ai-user-settings'
import { averageSplit, isRowingWorkoutType, speedToSplit } from '../../../shared/rowing'

const STREAMS = ['watts', 'heartrate', 'cadence', 'velocity', 'distance', 'altitude'] as const
type StreamName = (typeof STREAMS)[number]

const round1 = (v: number | null | undefined) =>
  v == null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10

const mean = (vals: number[]) =>
  vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null

/**
 * Averages each stream into at most `points` time buckets. Heart rate ignores 0 (no reading).
 * Rowing velocity becomes split s/500m (from the bucket's mean speed); cadence is spm.
 */
export function downsampleStreams(
  time: number[],
  streams: Partial<Record<StreamName, number[] | null>>,
  points: number,
  rowing: boolean
) {
  const n = time.length
  const bucket = Math.max(1, Math.ceil(n / points))
  const names = STREAMS.filter((s) => streams[s]?.length)
  const columns = [
    'time_sec',
    ...names.map((s) =>
      s === 'velocity' && rowing ? 'split_sec_per_500m' : s === 'cadence' && rowing ? 'spm' : s
    )
  ]
  const rows: (number | null)[][] = []
  for (let start = 0; start < n; start += bucket) {
    const end = Math.min(n, start + bucket)
    const row: (number | null)[] = [time[start] ?? null]
    for (const s of names) {
      const slice = streams[s]!.slice(start, end).filter((v) => Number.isFinite(v))
      if (s === 'distance' || s === 'altitude') {
        row.push(round1(slice[slice.length - 1]))
        continue
      }
      const avg = mean(s === 'heartrate' ? slice.filter((v) => v > 0) : slice)
      row.push(s === 'velocity' && rowing ? round1(speedToSplit(avg)) : round1(avg))
    }
    rows.push(row)
  }
  return { bucket_samples: bucket, columns, rows }
}

export const workoutDataTools = (userId: string, timezone: string, aiSettings: AiSettings) => {
  const needsApproval = async () => aiSettings?.aiRequireToolApproval ?? true

  return {
    get_workout_streams: tool({
      description:
        'Get second-by-second data (power, heart rate, stroke rate/cadence, split or speed, distance) of a completed workout, averaged into at most `resolution` rows. Use it to look inside a session: e.g. HR drift, how split/power held within a piece, or what happened in a time window (start_sec/end_sec, e.g. one interval from get_workout_intervals). Rowing: velocity is returned as split s/500m and cadence as spm.',
      inputSchema: z.object({
        workout_id: z.string(),
        streams: z
          .array(z.enum(STREAMS))
          .optional()
          .describe('Streams to return (default: watts, heartrate, cadence, velocity)'),
        resolution: z
          .number()
          .int()
          .min(10)
          .max(300)
          .optional()
          .describe('Max rows to return (default 120, max 300)'),
        start_sec: z
          .number()
          .min(0)
          .optional()
          .describe('Window start, seconds from workout start'),
        end_sec: z.number().positive().optional().describe('Window end, seconds from workout start')
      }),
      execute: async ({ workout_id, streams, resolution = 120, start_sec, end_sec }) => {
        const workout = await workoutRepository.getById(workout_id, userId, {
          select: { id: true, type: true, title: true }
        })
        if (!workout) return { error: 'Workout not found' }
        const stream = await workoutStreamRepository.findByWorkoutId(workout_id)
        const time = stream?.time
        if (!stream || !time?.length) {
          return {
            error:
              'This workout has no stream data. Use get_workout_intervals for stored splits, or get_workout_details for totals.'
          }
        }

        const from = start_sec ?? 0
        const to = end_sec ?? Infinity
        const keep = time.map((t, i) => (t >= from && t <= to ? i : -1)).filter((i) => i >= 0)
        if (!keep.length) return { error: 'No samples in that time window.' }
        const pick = (arr: number[] | null | undefined) =>
          arr?.length === time.length ? keep.map((i) => arr[i]!) : null

        const wanted = streams?.length
          ? streams
          : (['watts', 'heartrate', 'cadence', 'velocity'] as const)
        const selected = Object.fromEntries(wanted.map((s) => [s, pick(stream[s])]))
        const rowing = isRowingWorkoutType(workout.type)
        const missing = wanted.filter((s) => !selected[s]?.length)

        return {
          workout_id,
          title: workout.title,
          type: workout.type,
          window_sec: [time[keep[0]!], time[keep[keep.length - 1]!]],
          samples: keep.length,
          ...downsampleStreams(
            keep.map((i) => time[i]!),
            selected,
            resolution,
            rowing
          ),
          ...(missing.length ? { unavailable_streams: missing } : {})
        }
      }
    }),

    get_workout_intervals: tool({
      description:
        'Get the intervals/splits/laps of a completed workout (same as the workout page): per interval start, duration, distance, split /500m (rowing), avg/max watts, avg/max heart rate and stroke rate (spm) or cadence. Use it for per-interval analysis or to check HR on the warmup and each piece.',
      inputSchema: z.object({
        workout_id: z.string()
      }),
      execute: async ({ workout_id }) => {
        const record = await workoutRepository.getById(workout_id, userId, {
          include: { plannedWorkout: true }
        })
        if (!record) return { error: 'Workout not found' }
        const workout: any = await attachStreamToWorkout(record)
        const [sportSettings, user] = await Promise.all([
          sportSettingsRepository.getForActivityType(userId, workout.type || ''),
          prisma.user.findUnique({
            where: { id: userId },
            select: { ftp: true, lthr: true, maxHr: true }
          })
        ])

        const resolved = workout.streams
          ? resolveWorkoutIntervals(workout, sportSettings, user || {})
          : null
        const intervals: any[] =
          resolved?.enrichedIntervals ?? storedLapsOnlyResponse(workout.rawJson)?.intervals ?? []
        if (!intervals.length) {
          return {
            workout_id,
            intervals: [],
            message: 'No intervals or splits found for this workout.'
          }
        }

        const rowing = isRowingWorkoutType(workout.type)
        const distanceStream: number[] | null = workout.streams?.distance?.length
          ? workout.streams.distance
          : null
        return {
          workout_id,
          title: workout.title,
          type: workout.type,
          source: resolved?.detectionMetric ?? 'laps',
          intervals: intervals.map((iv, n) => {
            const duration = Number(iv.duration) || null
            const distance =
              Number(iv.distance) ||
              (distanceStream && iv.end_index != null
                ? (distanceStream[iv.end_index] ?? 0) - (distanceStream[iv.start_index] ?? 0)
                : 0) ||
              null
            const split = rowing
              ? ((duration && distance ? averageSplit(duration, distance) : null) ??
                speedToSplit(iv.avg_pace))
              : null
            return {
              n: n + 1,
              label: iv.label ?? null,
              type: iv.type ?? null,
              start_sec: round1(iv.start_time ?? resolved?.time[iv.start_index]),
              duration_sec: round1(duration),
              distance_m: round1(distance),
              ...(rowing
                ? { split_sec_per_500m: round1(split) }
                : { avg_speed_mps: round1(iv.avg_pace) }),
              avg_watts: round1(iv.avg_power),
              max_watts: round1(iv.max_power),
              avg_hr: round1(iv.avg_heartrate),
              max_hr: round1(iv.max_heartrate),
              [rowing ? 'spm' : 'cadence']: round1(iv.avg_cadence)
            }
          })
        }
      }
    }),

    merge_workouts: tool({
      description:
        "Merge two workouts, then mark the secondary as a duplicate (or delete it). mode 'overlap' (default): two recordings of the SAME time span; copies the secondary's heart rate (e.g. a Garmin/Strava recording) onto the primary (e.g. the Concept2/erg workout) where the primary has none, aligned by start time. If one watch recording covers several erg pieces (warmup + intervals), call this once per erg workout with the same secondary, and delete_secondary only on the last call. mode 'append': two back-to-back parts of one session that do NOT overlap (e.g. outdoor warm-up ride, then indoor ride; gap up to 3 h): one workout starting at the earlier start, streams joined on one time axis, duration/distance/load summed, avg HR/power duration-weighted. The primary keeps its title and planned-workout link. If overlap mode says the recordings don't overlap, use mode 'append'; never force offset_seconds to 0 to get past that error. Avg/max HR are recomputed; per-interval HR then shows in get_workout_intervals.",
      inputSchema: z.object({
        primary_id: z.string().describe('Workout to keep (gets the heart rate)'),
        secondary_id: z.string().describe('Workout to take heart rate from / to append'),
        mode: z
          .enum(['overlap', 'append'])
          .optional()
          .describe(
            "'overlap' (default): same time span, copy HR. 'append': back-to-back sessions, combine into one."
          ),
        copy: z
          .array(z.enum(['heartrate']))
          .optional()
          .describe('Streams to copy (only heartrate is supported; default heartrate)'),
        offset_seconds: z
          .number()
          .optional()
          .describe(
            'Overlap mode only: seconds into the secondary recording at which the primary started (0 = same start). Default: from the two start times. Pass it only when the primary has no real start time (e.g. logged by date only), never to force non-overlapping recordings together.'
          ),
        delete_secondary: z
          .boolean()
          .optional()
          .describe(
            'Delete the secondary instead of marking it a duplicate. Default false (preferred): a marked duplicate is hidden and blocks re-import, while a deleted synced activity may come back with the next sync.'
          )
      }),
      needsApproval,
      execute: async ({ primary_id, secondary_id, mode, offset_seconds, delete_secondary }) => {
        if (primary_id === secondary_id) return { error: 'Pick two different workouts.' }
        const [primary, secondary] = await Promise.all([
          workoutRepository.getById(primary_id, userId),
          workoutRepository.getById(secondary_id, userId)
        ])
        if (!primary || !secondary) return { error: 'One or both workouts not found.' }

        const [primaryStream, secondaryStream] = await Promise.all([
          workoutStreamRepository.findByWorkoutId(primary_id),
          workoutStreamRepository.findByWorkoutId(secondary_id)
        ])

        if (mode === 'append') {
          for (const [w, st] of [
            [primary, primaryStream],
            [secondary, secondaryStream]
          ] as const) {
            if (isDateOnly(w.date, timezone) && !st?.time?.length) {
              return {
                error: `"${w.title}" has no start time (logged by date only) and no recording, so the gap between the sessions is unknown; not appending. Set its start time with update_workout first.`
              }
            }
          }
          const { first, gapSec, overlaps } = backToBackGap(primary as any, secondary as any)
          const firstLength = first.elapsedTimeSec ?? first.durationSec
          if (overlaps) {
            return {
              error:
                "These recordings overlap, so they aren't back-to-back parts. Use mode 'overlap' to copy heart rate between them."
            }
          }
          if (gapSec - firstLength > 3 * 3600) {
            return { error: 'More than 3 h between the two sessions; not combining them.' }
          }
          const summary = combineSummaries(primary as any, secondary as any)
          const plannedId = primary.plannedWorkoutId ?? secondary.plannedWorkoutId
          const planned = plannedId
            ? await prisma.plannedWorkout.findUnique({
                where: { id: plannedId },
                select: { date: true, title: true }
              })
            : null
          // PlannedWorkout.date is date-only (UTC midnight); the workout's day is its local day.
          if (
            planned &&
            formatDateUTC(planned.date) !== getTimestampDateKey(summary.date, timezone)
          ) {
            return {
              error: `The combined session would start on ${getTimestampDateKey(summary.date, timezone)}, but it is linked to planned "${planned.title}" on ${formatDateUTC(planned.date)}; not appending.`
            }
          }
          const primaryFirst = first === (primary as any)
          const [s1, s2] = primaryFirst
            ? [primaryStream, secondaryStream]
            : [secondaryStream, primaryStream]
          const [w1, w2] = primaryFirst ? [primary, secondary] : [secondary, primary]
          const combinedStream = appendStreams(s1, s2, gapSec)
          if (combinedStream.time.length) {
            await workoutStreamRepository.upsert(primary_id, {
              ...combinedStream,
              extrasMeta: primaryStream?.extrasMeta ?? undefined,
              // computed from the old time axis; rebuilt on the next streams read/analysis
              hrZoneTimes: [],
              powerZoneTimes: [],
              lapSplits: null,
              paceZones: null,
              pacingStrategy: null,
              surges: null,
              avgPacePerKm: null,
              paceVariability: null
            } as any)
          }
          const laps = (w: typeof primary) => (w.rawJson as any)?.intervals
          const rawJson =
            Array.isArray(laps(w1)) || Array.isArray(laps(w2))
              ? {
                  ...((primary.rawJson as object) ?? {}),
                  intervals: appendLaps(laps(w1), laps(w2), gapSec, s1?.time?.length ?? 0)
                }
              : undefined
          await workoutRepository.update(primary_id, { ...summary, rawJson } as any)
          // The summary write nulls normalizedHr (NON_COMBINABLE_FIELDS) after the stream upsert
          // computed it, so recompute from the combined stream.
          await updateNormalizedHr(primary_id, userId, primary.type, combinedStream).catch(
            (error) => console.error('[merge_workouts] normalizedHr failed:', error)
          )

          await markWorkoutAsDuplicate(primary, secondary)
          if (delete_secondary) {
            await prisma.fitFile.deleteMany({ where: { workoutId: secondary_id } })
            await workoutRepository.delete(secondary_id, userId)
          }
          try {
            await calculateWorkoutStress(primary_id, userId)
            await recalculateStressAfterDate(userId, summary.date)
          } catch (error) {
            console.error('[merge_workouts] stress recalculation failed:', error)
          }
          return {
            success: true,
            message: `"${secondary.title}" appended to "${primary.title}" as one session; "${secondary.title}" ${delete_secondary ? 'deleted' : 'marked as a duplicate'}.`,
            primary: {
              id: primary_id,
              title: primary.title,
              date: formatUserDate(summary.date, timezone),
              duration_seconds: summary.durationSec,
              distance_meters: summary.distanceMeters,
              average_hr: summary.averageHr,
              max_hr: summary.maxHr,
              tss: summary.tss
            },
            gap_seconds: Math.round(gapSec - firstLength),
            secondary: { id: secondary_id, deleted: !!delete_secondary }
          }
        }

        const srcTime = secondaryStream?.time
        const srcHr = secondaryStream?.heartrate
        if (!srcTime?.length || srcHr?.length !== srcTime.length || !srcHr.some((v) => v > 0)) {
          return { error: 'The secondary workout has no heart-rate stream to copy.' }
        }

        const offset = offset_seconds ?? (primary.date.getTime() - secondary.date.getTime()) / 1000
        const hasPrimaryTime = !!primaryStream?.time?.length
        const targetTime = hasPrimaryTime
          ? primaryStream!.time!
          : Array.from(
              { length: Math.max(1, Math.round(primary.durationSec || 0)) + 1 },
              (_, i) => i
            )
        const hr = alignHeartRate(targetTime, srcTime, srcHr, offset)
        const readings = hr.filter((v) => v > 0)
        if (!readings.length) {
          return {
            error: `The recordings don't overlap (primary starts ${Math.round(offset)} s after the secondary's start; the secondary lasts ${Math.round(srcTime[srcTime.length - 1]!)} s). If they are back-to-back parts of one session, call again with mode 'append'.`
          }
        }

        // The primary's own readings win; the copy only fills its gaps (overwriting wiped a full
        // ride's HR outside the overlap).
        const merged = fillHeartRateGaps(hasPrimaryTime ? primaryStream?.heartrate : null, hr)
        if (primaryStream && hasPrimaryTime) {
          // upsert rewrites every series column, so pass the existing ones back unchanged.
          const { id: _id, workoutId: _w, createdAt: _c, updatedAt: _u, ...rest } = primaryStream
          const keep = Object.fromEntries(Object.entries(rest).filter(([, v]) => v != null))
          await workoutStreamRepository.upsert(primary_id, {
            ...keep,
            heartrate: merged,
            hrZoneTimes: [] // recomputed from the new HR on the next streams read
          } as any)
        } else {
          await workoutStreamRepository.upsert(primary_id, { time: targetTime, heartrate: merged })
        }

        const { averageHr, maxHr } = heartRateSummary(merged)!
        await workoutRepository.update(primary_id, { averageHr, maxHr })

        await markWorkoutAsDuplicate(primary, secondary)
        if (delete_secondary) {
          await prisma.fitFile.deleteMany({ where: { workoutId: secondary_id } })
          await workoutRepository.delete(secondary_id, userId)
        }

        try {
          await calculateWorkoutStress(primary_id, userId)
          await recalculateStressAfterDate(
            userId,
            primary.date < secondary.date ? primary.date : secondary.date
          )
        } catch (error) {
          console.error('[merge_workouts] stress recalculation failed:', error)
        }

        return {
          success: true,
          message: `Heart rate copied onto "${primary.title}"; "${secondary.title}" ${delete_secondary ? 'deleted' : 'marked as a duplicate'}.`,
          primary: {
            id: primary_id,
            title: primary.title,
            date: formatUserDate(primary.date, timezone),
            average_hr: averageHr,
            max_hr: maxHr,
            hr_coverage_pct: Math.round((merged.filter((v) => v > 0).length / merged.length) * 100)
          },
          offset_seconds: Math.round(offset),
          secondary: { id: secondary_id, deleted: !!delete_secondary }
        }
      }
    }),

    link_workout_to_planned: tool({
      description:
        'Link a completed workout to a planned workout on the same day, marking the planned session completed. Use after merging or importing a workout (Garmin, Strava, Concept2, manual) to tick off the calendar session it fulfilled. Find workout_id with search_workouts/get_recent_workouts and planned_workout_id with get_planned_workouts. If the workout is already linked to another planned workout it is moved, and the old one goes back to pending.',
      inputSchema: z.object({
        workout_id: z.string().describe('Completed workout id'),
        planned_workout_id: z.string().describe('Planned workout id (same day)')
      }),
      needsApproval,
      execute: async ({ workout_id, planned_workout_id }) => {
        try {
          const { workout, plannedWorkout, previousPlannedWorkoutId } = await linkWorkoutToPlanned(
            userId,
            workout_id,
            planned_workout_id
          )
          return {
            success: true,
            message: `"${workout.title}" linked to planned "${plannedWorkout.title}", which is now marked completed.`,
            workout: { id: workout.id, title: workout.title },
            planned_workout: { id: plannedWorkout.id, title: plannedWorkout.title },
            previous_planned_workout_id: previousPlannedWorkoutId
          }
        } catch (error: any) {
          return { error: error?.statusCode ? error.message : 'Failed to link the workouts.' }
        }
      }
    }),

    unlink_workout_from_planned: tool({
      description:
        'Remove the link between a completed workout and its planned workout. The planned workout goes back to pending unless another workout is still linked to it.',
      inputSchema: z.object({
        workout_id: z.string().describe('Completed workout id')
      }),
      needsApproval,
      execute: async ({ workout_id }) => {
        try {
          const { workout, plannedWorkoutId } = await unlinkWorkoutFromPlanned(userId, workout_id)
          return {
            success: true,
            message: plannedWorkoutId
              ? `"${workout.title}" is no longer linked to a planned workout.`
              : `"${workout.title}" was not linked to a planned workout.`,
            workout: { id: workout.id, title: workout.title },
            unlinked_planned_workout_id: plannedWorkoutId
          }
        } catch (error: any) {
          return { error: error?.statusCode ? error.message : 'Failed to unlink the workout.' }
        }
      }
    })
  }
}
