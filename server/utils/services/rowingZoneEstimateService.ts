import { prisma } from '../db'
import { sportSettingsRepository } from '../repositories/sportSettingsRepository'
import { pbDetectionService } from './pbDetectionService'
import {
  ROWING_TESTS,
  ROWING_ZONE_WINDOWS,
  getRowingTest,
  isRowingSportProfile,
  isRowingWorkoutType,
  predict2kSplit,
  rowingHrZones,
  rowingPowerZonesFromSplit,
  rowingTestSplit,
  splitToWatts,
  averageSplit,
  type RowingZone,
  type RowingZoneWindow
} from '../../../shared/rowing'

export interface RowingZoneEstimate {
  window: RowingZoneWindow
  since: string | null
  sessions: number
  firstSessionDate: string | null
  twoK: {
    sec: number
    splitSec: number
    watts: number
    basis: string
    date: string
    workoutId: string | null
  } | null
  maxHr: { bpm: number; basis: string; date: string; workoutId: string | null } | null
  powerZones: RowingZone[] | null
  hrZones: RowingZone[] | null
  current: {
    profileId: string | null
    twoKSec: number | null
    maxHr: number | null
    powerZones: RowingZone[] | null
    hrZones: RowingZone[] | null
  }
}

// 2000/5000/6000 m only: Paul's law overpredicts a 2k from short interval pieces.
export const SEGMENT_TARGETS = [
  { dist: 2000, label: '2k', type: 'ROW_2K' },
  { dist: 5000, label: '5k', type: 'ROW_5K' },
  { dist: 6000, label: '6k', type: 'ROW_6K' }
]
export const MIN_SPLIT = 70 // 1:10 /500m
export const MAX_SPLIT = 210 // 3:30 /500m

const day = (d: Date) => d.toISOString().slice(0, 10)
const zonesOrNull = (z: unknown) => (Array.isArray(z) && z.length ? (z as RowingZone[]) : null)

/** The system Rowing profile (`rowing_<userId>`), else the oldest rowing-typed profile. */
export async function loadRowingProfile(userId: string) {
  const profiles = await prisma.sportSettings.findMany({
    where: { userId },
    orderBy: { createdAt: 'asc' }
  })
  const rowing = profiles.filter((p) => isRowingSportProfile(p.types))
  return rowing.find((p) => p.externalId === `rowing_${userId}`) ?? rowing[0] ?? null
}

// Erg 2k only. On water: Concept2 Logbook type `water`, a GPS track, or a "water" type name.
/** loadRowingProfile, creating the system Rowing profile first if the user has none. */
export async function ensureRowingProfile(userId: string) {
  const existing = await loadRowingProfile(userId)
  if (existing) return existing
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { maxHr: true, restingHr: true }
  })
  await sportSettingsRepository.createRowingProfile(userId, user)
  return (await loadRowingProfile(userId))!
}

export function isOnWater(type: string | null | undefined, raw: any, lat: unknown[] | undefined) {
  return (
    raw?.concept2?.type === 'water' ||
    /water/i.test(type ?? '') ||
    !!lat?.some((v) => v !== null && v !== 0)
  )
}

// Rest laps (Concept2/manual RECOVERY, is_rest, Intervals.icu rest) or a Logbook interval
// workout: the summary time is work time only, so its average split would inflate the 2k.
export function isIntervalSession(raw: any) {
  const c2 = raw?.concept2
  if (c2?.workout?.intervals?.length || /interval/i.test(c2?.workout_type || '')) return true
  return (Array.isArray(raw?.intervals) ? raw.intervals : []).some(
    (l: any) => l?.is_rest || /^(recovery|rest)$/i.test(String(l?.type || ''))
  )
}

export async function estimateRowingZones(
  userId: string,
  window: RowingZoneWindow
): Promise<RowingZoneEstimate> {
  const days = ROWING_ZONE_WINDOWS.find((w) => w.id === window)?.days ?? null
  const sinceDate = days === null ? null : new Date(Date.now() - days * 86_400_000)
  const dateFilter = sinceDate ? { date: { gte: sinceDate } } : {}

  const [allWorkouts, tests, profile] = await Promise.all([
    prisma.workout.findMany({
      where: { userId, isDuplicate: false, ...dateFilter },
      orderBy: { date: 'asc' },
      select: {
        id: true,
        title: true,
        type: true,
        date: true,
        durationSec: true,
        distanceMeters: true,
        maxHr: true
      }
    }),
    prisma.metricHistory.findMany({
      where: { userId, type: { in: ROWING_TESTS.map((t) => t.type) }, ...dateFilter },
      select: { type: true, value: true, date: true, workoutId: true }
    }),
    loadRowingProfile(userId)
  ])
  const workouts = allWorkouts.filter((w) => isRowingWorkoutType(w.type))

  const ids = workouts.map((w) => w.id)
  const [streams, raws] = ids.length
    ? await Promise.all([
        prisma.workoutStreamV2.findMany({
          where: { workoutId: { in: ids } },
          select: { workoutId: true, time: true, distance: true, lat: true }
        }),
        // rawJson only for rowing workouts (other sports' payloads can be large).
        prisma.workout.findMany({ where: { id: { in: ids } }, select: { id: true, rawJson: true } })
      ])
    : [[], []]
  const streamByWorkout = new Map(streams.map((s) => [s.workoutId, s]))
  const rawByWorkout = new Map(raws.map((r) => [r.id, r.rawJson as any]))

  // Candidates: predicted 2k split, lowest wins.
  type Candidate = { split: number; basis: string; date: Date; workoutId: string | null }
  const candidates: Candidate[] = []
  const add = (split: number | null, meters: number, c: Omit<Candidate, 'split'>) => {
    if (!split || split < MIN_SPLIT || split > MAX_SPLIT) return
    candidates.push({ ...c, split: predict2kSplit(split, meters) })
  }
  const paul = (meters: number) => (meters === 2000 ? '' : ", predicted with Paul's law")

  for (const t of tests) {
    const test = getRowingTest(t.type)!
    const meters = test.kind === 'distance' ? test.meters : t.value
    add(rowingTestSplit(t.type, t.value), meters, {
      basis: `${test.label} test on ${day(t.date)}${paul(meters)}`,
      date: t.date,
      workoutId: t.workoutId
    })
  }

  for (const w of workouts) {
    const stream = streamByWorkout.get(w.id)
    const raw = rawByWorkout.get(w.id)
    if (isOnWater(w.type, raw, stream?.lat)) continue
    const where = `“${w.title}” on ${day(w.date)}`
    if (stream?.time?.length && stream.distance?.length) {
      for (const seg of pbDetectionService.findFastestDistanceSegments(
        stream.time,
        stream.distance,
        SEGMENT_TARGETS,
        'ROW'
      )) {
        const target = SEGMENT_TARGETS.find((t) => t.type === seg.type)!
        add(averageSplit(seg.value, target.dist), target.dist, {
          basis: `Fastest ${target.label} in ${where}${paul(target.dist)}`,
          date: w.date,
          workoutId: w.id
        })
      }
    } else if ((w.distanceMeters ?? 0) >= 2000 && !isIntervalSession(raw)) {
      add(averageSplit(w.durationSec, w.distanceMeters), w.distanceMeters!, {
        basis: `Average split of ${where}${paul(w.distanceMeters!)}`,
        date: w.date,
        workoutId: w.id
      })
    }
  }

  const best = candidates.sort((a, b) => a.split - b.split)[0]
  const twoK = best
    ? {
        sec: Math.round(best.split * 4 * 10) / 10,
        splitSec: Math.round(best.split * 10) / 10,
        watts: Math.round(splitToWatts(best.split)!),
        basis: best.basis,
        date: day(best.date),
        workoutId: best.workoutId
      }
    : null

  const hrWorkout = workouts
    .filter((w) => w.maxHr && w.maxHr >= 100 && w.maxHr <= 230)
    .sort((a, b) => b.maxHr! - a.maxHr!)[0]
  const maxHr = hrWorkout
    ? {
        bpm: hrWorkout.maxHr!,
        basis: `Max HR in “${hrWorkout.title}” on ${day(hrWorkout.date)}`,
        date: day(hrWorkout.date),
        workoutId: hrWorkout.id
      }
    : null

  const zoneConfig = (profile?.zoneConfiguration as Record<string, unknown> | null) || {}
  return {
    window,
    since: sinceDate ? day(sinceDate) : null,
    sessions: workouts.length,
    firstSessionDate: workouts[0] ? day(workouts[0].date) : null,
    twoK,
    maxHr,
    powerZones: twoK ? rowingPowerZonesFromSplit(twoK.splitSec) : null,
    hrZones: maxHr ? rowingHrZones(maxHr.bpm) : null,
    current: {
      profileId: profile?.id ?? null,
      twoKSec: typeof zoneConfig.rowing2kSec === 'number' ? zoneConfig.rowing2kSec : null,
      maxHr: profile?.maxHr ?? null,
      powerZones: zonesOrNull(profile?.powerZones),
      hrZones: zonesOrNull(profile?.hrZones)
    }
  }
}

/**
 * Writes a 2k (rowing2kSec + power zones) and/or max HR (maxHr + HR zones) to the Rowing
 * profile, creating it if missing. Omitted parts are left unchanged. `entered`: the values were
 * stated by the athlete, so the 2k gets `rowing2kSetAt` (counts as test evidence) and the max HR
 * is pinned in rowingThresholds.manual (automatic updates never overwrite it; the pin keeps an
 * existing manual date, which belongs to the lab LT values). With adaptive thresholds
 * (`rowingThresholds.current`) zones are not written here: callers must run
 * autoUpdateRowingThresholds({force, ungated}) afterwards, which rebuilds them.
 */
export async function saveRowingZones(
  userId: string,
  input: { twoKSec?: number | null; maxHr?: number | null; entered?: boolean }
) {
  const profile = await ensureRowingProfile(userId)
  const zoneConfiguration: Record<string, any> = {
    ...((profile!.zoneConfiguration as Record<string, unknown>) || {})
  }

  const data: Record<string, any> = {}
  const adaptive = !!zoneConfiguration.rowingThresholds?.current
  if (input.twoKSec) {
    const twoKSec = Math.round(input.twoKSec * 10) / 10
    if (!adaptive) data.powerZones = rowingPowerZonesFromSplit(twoKSec / 4)
    zoneConfiguration.rowing2kSec = twoKSec
    if (input.entered) zoneConfiguration.rowing2kSetAt = new Date().toISOString()
    data.zoneConfiguration = zoneConfiguration
  }
  if (input.maxHr) {
    if (!adaptive) data.hrZones = rowingHrZones(input.maxHr)
    data.maxHr = input.maxHr
    if (input.entered) {
      const th = zoneConfiguration.rowingThresholds ?? { model: 'six', current: null }
      zoneConfiguration.rowingThresholds = {
        ...th,
        manual: { ...th.manual, maxHr: input.maxHr, date: th.manual?.date ?? day(new Date()) }
      }
      data.zoneConfiguration = zoneConfiguration
    }
  }
  return prisma.sportSettings.update({ where: { id: profile!.id }, data })
}
