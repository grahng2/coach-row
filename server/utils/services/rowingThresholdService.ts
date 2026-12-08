/**
 * Adaptive rowing LT1/LT2 thresholds: loads the athlete's data, resolves thresholds
 * (shared/rowing-thresholds.ts), and stores them on the Rowing sport profile.
 *
 * Storage: `zoneConfiguration.rowingThresholds` ({model, current, manual, history, lastAutoAt}).
 * `powerZones`/`hrZones` always hold the 6 bands (Recovery…AN) built from the thresholds; the
 * 3-zone model is only a view. `maxHr` is written, `lthr` only when LT2 HR is measured (not just
 * 80% of max HR, which would distort HR-based load) at HR confidence ≥ 0.5. `ftp` is never touched.
 * `rowing2kSec` (data path) = the 2k-equivalent of the highest-weight logged test or 1–6 km distance
 * performance LT2 source (never the blended LT2, a mean-max extrapolation or the entered/default 2k), written only by twoKToWrite's rule: faster than the stored 2k and not
 * older than an entered 2k, or a test dated after the entered 2k. Never from a manual/lab save.
 * `rowing2kSetAt` (ISO) marks rowing2kSec as explicitly entered (saveRowingZones, a logged 2k):
 * it then counts as 'test' evidence dated rowing2kSetAt. Dropped when data writes a different 2k.
 * Deleting the 2k test behind rowing2kSec rolls it back (rowingTestService.remove).
 *
 * Auto-update policy (autoUpdateRowingThresholds):
 * - Runs after a Concept2/Strava/Garmin Personal ingest that imported workouts (`changed: true`,
 *   which also skips the throttle; `changed: false` returns before loading anything) and after a
 *   rowing test is logged or deleted (forced, so the ingest throttle doesn't swallow it).
 * - Uses 12 months of data, recency half-life 60 days (resolveThresholds).
 * - Manual/lab values are pinned: a target present in `manual` keeps the manual value.
 * - LT1/LT2 power: increases applied at confidence ≥ 0.5 and change ≥ 1.5 %; decreases only at
 *   confidence ≥ 0.6 and change ≥ 1.5 %, capped at −1 % per 7 days since the last history entry
 *   (gradual detraining) and only when the step is ≥ 1 W.
 * - HR thresholds (also when `ungated`: a 2k says nothing about HR): measured values are applied
 *   only at HR confidence (`hrConfidence`) ≥ 0.5 and change ≥ 2 bpm. Otherwise previously
 *   measured values are held; without them the thresholds follow max HR (legacy %, estimated).
 *   An estimate that is only max-HR-derived never replaces measured values. Max HR only goes up.
 * - Baseline for a profile without stored thresholds: its saved 2k (rowing2kSec) and maxHr, so the
 *   gates apply from the first run; without either, the first estimate is taken (power needs
 *   confidence ≥ 0.5).
 * - A target held by the gates keeps its previous `sources`; when any target is held,
 *   `confidence` = min(previous, estimate), so the stored metadata never describes values that
 *   weren't written.
 * - No rowing data → no write. No Rowing profile → created only when something changes.
 * - Throttle: skipped when the last auto run was < 10 min ago (`lastAutoAt`, written every run
 *   that has data; a no-change run writes only `lastAutoAt`).
 */
import { createError } from 'h3'
import { prisma } from '../db'
import { pbDetectionService } from './pbDetectionService'
import {
  MAX_SPLIT,
  MIN_SPLIT,
  SEGMENT_TARGETS,
  ensureRowingProfile,
  isIntervalSession,
  isOnWater,
  loadRowingProfile
} from './rowingZoneEstimateService'
import {
  analyzeRowingSession,
  buildThresholdEvidence,
  type ThresholdEvidenceInput
} from '../rowing-stream-analysis'
import {
  ROWING_TESTS,
  ROWING_ZONE_WINDOWS,
  formatDurationClock,
  getRowingTest,
  isRowingWorkoutType,
  wattsToSplit,
  type RowingZone,
  type RowingZoneWindow
} from '../../../shared/rowing'
import {
  LT1_HR_PCT,
  LT2_2K_OFFSET_SEC,
  LT2_HR_PCT,
  lt1WattsFrom2kSplit,
  lt2WattsFrom2kSplit,
  mergeSixToThree,
  pushThresholdHistory,
  resolveThresholds,
  rowingSixZonesFromThresholds,
  rowingThreeZonesFromThresholds,
  thresholdEvidenceFrom2k,
  type ThresholdEvidence,
  type PerformancePoint,
  type RowingThresholds,
  type RowingZoneModel,
  type StoredRowingThresholdConfig
} from '../../../shared/rowing-thresholds'

export interface RowingThresholdEstimate {
  window: RowingZoneWindow
  since: string | null
  sessionsAnalyzed: number
  thresholds: RowingThresholds
  six: { powerZones: RowingZone[] | null; hrZones: RowingZone[] | null }
  three: { powerZones: RowingZone[] | null; hrZones: RowingZone[] | null }
  /**
   * Last 28 days in the 3-zone view, using the saved 6 zones (fallback: this estimate's).
   * Basis: power when power zones exist and any session has watts, else HR; sessions without
   * that stream are skipped. Time counts samples ≤ 5 s apart (rests are gaps, not Z1).
   * `sessions[k]` counts each session once, in the highest zone holding ≥ 10 % of its time.
   */
  distribution: {
    days: 28
    basis: 'power' | 'hr' | null
    seconds: [number, number, number]
    sessions: [number, number, number]
  }
  current: {
    profileId: string | null
    model: RowingZoneModel
    thresholds: RowingThresholds | null
    manual: StoredRowingThresholdConfig['manual'] | null
    history: NonNullable<StoredRowingThresholdConfig['history']>
  }
}

export interface ManualThresholdInput {
  lt1Watts?: number
  lt2Watts?: number
  lt1Hr?: number
  lt2Hr?: number
  maxHr?: number
  date?: string
  note?: string
}

type Config = StoredRowingThresholdConfig & { lastAutoAt?: string }
type Manual = NonNullable<StoredRowingThresholdConfig['manual']>
type Profile = NonNullable<Awaited<ReturnType<typeof loadRowingProfile>>>
type Stream = {
  workoutId: string
  time: number[]
  distance: number[]
  lat: number[]
  watts: number[]
  heartrate: number[]
  cadence: number[]
}

const DAY_MS = 86_400_000
const MAX_WORKOUTS = 150
const THROTTLE_MS = 10 * 60_000
const DIST_DAYS = 28
const MAX_HOLD_SEC = 5

const day = (d: Date) => d.toISOString().slice(0, 10)
const zonesOrNull = (z: unknown) => (Array.isArray(z) && z.length ? (z as RowingZone[]) : null)
const zoneConfig = (p: Profile | null) => (p?.zoneConfiguration as Record<string, any> | null) || {}
const readConfig = (p: Profile | null): Config | null => zoneConfig(p).rowingThresholds ?? null
const orUndef = <T>(a: T[] | null | undefined) => (a?.length ? a : undefined)
const hasData = (t: RowingThresholds) =>
  [t.lt1Watts, t.lt2Watts, t.lt1Hr, t.lt2Hr, t.maxHr].some((v) => v != null)

/** Loads tests, performances, stream analyses and max-HR candidates for a window. */
async function loadEvidenceInput(userId: string, window: RowingZoneWindow, now: Date) {
  const days = ROWING_ZONE_WINDOWS.find((w) => w.id === window)?.days ?? null
  const sinceDate = days === null ? null : new Date(now.getTime() - days * DAY_MS)
  const dateFilter = sinceDate ? { date: { gte: sinceDate } } : {}

  const [allWorkouts, testRows] = await Promise.all([
    prisma.workout.findMany({
      where: { userId, isDuplicate: false, ...dateFilter },
      orderBy: { date: 'desc' },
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
    })
  ])
  // ponytail: newest 150 rows only; older ones in long windows are ignored.
  const workouts = allWorkouts.filter((w) => isRowingWorkoutType(w.type)).slice(0, MAX_WORKOUTS)
  const ids = workouts.map((w) => w.id)
  const [streams, raws] = ids.length
    ? await Promise.all([
        prisma.workoutStreamV2.findMany({
          where: { workoutId: { in: ids } },
          select: {
            workoutId: true,
            time: true,
            distance: true,
            lat: true,
            watts: true,
            heartrate: true,
            cadence: true
          }
        }) as Promise<Stream[]>,
        prisma.workout.findMany({ where: { id: { in: ids } }, select: { id: true, rawJson: true } })
      ])
    : [[] as Stream[], [] as Array<{ id: string; rawJson: unknown }>]
  const streamBy = new Map(streams.map((s) => [s.workoutId, s]))
  const rawBy = new Map(raws.map((r) => [r.id, r.rawJson as any]))

  const tests: PerformancePoint[] = testRows.flatMap((t) => {
    const def = getRowingTest(t.type)
    if (!def || !(t.value > 0)) return []
    const distance = def.kind === 'distance'
    return [
      {
        meters: distance ? def.meters : t.value,
        seconds: distance ? t.value : def.seconds,
        date: t.date.toISOString(),
        label: `${def.label} test ${distance ? formatDurationClock(t.value) : `${Math.round(t.value)} m`}`,
        ...(t.workoutId ? { workoutId: t.workoutId } : {})
      }
    ]
  })

  const performances: PerformancePoint[] = []
  const addPerf = (
    meters: number,
    seconds: number,
    p: Omit<PerformancePoint, 'meters' | 'seconds'>
  ) => {
    const split = (seconds / meters) * 500
    if (split >= MIN_SPLIT && split <= MAX_SPLIT) performances.push({ ...p, meters, seconds })
  }
  const sessions: ThresholdEvidenceInput['sessions'] = []
  const streamSessions: Array<{ date: Date; stream: Stream }> = []
  for (const w of workouts) {
    const stream = streamBy.get(w.id)
    const raw = rawBy.get(w.id)
    const date = w.date.toISOString()
    const onWater = isOnWater(w.type, raw, stream?.lat)
    if (!onWater) {
      if (stream?.time?.length && stream.distance?.length) {
        for (const seg of pbDetectionService.findFastestDistanceSegments(
          stream.time,
          stream.distance,
          SEGMENT_TARGETS,
          'ROW'
        )) {
          const target = SEGMENT_TARGETS.find((t) => t.type === seg.type)!
          addPerf(target.dist, seg.value, {
            date,
            label: `Fastest ${target.label} in “${w.title}”`,
            workoutId: w.id
          })
        }
      } else if ((w.distanceMeters ?? 0) >= 2000 && w.durationSec && !isIntervalSession(raw)) {
        addPerf(w.distanceMeters!, w.durationSec, {
          date,
          label: `Whole row “${w.title}”`,
          workoutId: w.id
        })
      }
    }
    if (stream?.time?.length && (stream.watts?.length || stream.heartrate?.length)) {
      sessions.push({
        date,
        workoutId: w.id,
        onWater,
        analysis: analyzeRowingSession({
          time: stream.time,
          watts: orUndef(stream.watts),
          heartrate: orUndef(stream.heartrate),
          cadence: orUndef(stream.cadence)
        })
      })
      streamSessions.push({ date: w.date, stream })
    }
  }

  const input: ThresholdEvidenceInput = {
    now,
    tests,
    performances,
    sessions,
    maxHrCandidates: workouts
      .filter((w) => w.maxHr)
      .map((w) => ({ date: w.date.toISOString(), workoutId: w.id, bpm: w.maxHr! }))
  }
  return { input, sinceDate, streamSessions }
}

function pinManual(th: RowingThresholds, manual: Manual | null | undefined): RowingThresholds {
  if (!manual) return th
  const out = {
    ...th,
    lt1Watts: manual.lt1Watts ?? th.lt1Watts,
    lt2Watts: manual.lt2Watts ?? th.lt2Watts,
    lt1Hr: manual.lt1Hr ?? th.lt1Hr,
    lt2Hr: manual.lt2Hr ?? th.lt2Hr,
    maxHr: manual.maxHr ?? th.maxHr,
    hrEstimated: manual.lt1Hr != null || manual.lt2Hr != null ? false : th.hrEstimated,
    // Entered HR thresholds are trusted (σ 1.5 %), even when data disagrees.
    ...(manual.lt1Hr != null || manual.lt2Hr != null
      ? { hrConfidence: Math.max(th.hrConfidence ?? 0, 0.85) }
      : {})
  }
  return withEstimatedHr(out)
}

/** Estimated (not measured) HR thresholds follow the final max HR. */
function withEstimatedHr(th: RowingThresholds): RowingThresholds {
  if (!th.hrEstimated || th.maxHr == null) return th
  return { ...th, lt1Hr: th.maxHr * LT1_HR_PCT, lt2Hr: th.maxHr * LT2_HR_PCT }
}

function resolveWith(
  input: ThresholdEvidenceInput,
  profile: Profile | null,
  manual: Manual | null | undefined
) {
  const { rowing2kSec: stored2kSec, rowing2kSetAt } = zoneConfig(profile)
  const full = {
    ...input,
    stored2kSec: typeof stored2kSec === 'number' ? stored2kSec : null,
    stored2kSetAt: typeof rowing2kSetAt === 'string' ? rowing2kSetAt : null,
    manual: manual ?? undefined
  }
  return pinManual(resolveThresholds(buildThresholdEvidence(full), input.now), manual)
}

const srcKey = (s: { label: string; workoutId?: string }) => `${s.label}|${s.workoutId ?? ''}`

/**
 * Keys of the sources that may become the stored 2k: logged tests and distance performances of
 * 1000–6000 m. Never mean-max "Best N min" extrapolations, the entered 2k or the saved default.
 */
function twoKEligible(input: ThresholdEvidenceInput): Set<string> {
  const dist = input.performances.filter((p) => (p.meters ?? 0) >= 1000 && (p.meters ?? 0) <= 6000)
  return new Set([...input.tests, ...dist].map(srcKey))
}

/** The highest-weight eligible test/performance LT2 source, if any. */
function top2kSource(th: RowingThresholds, eligible: Set<string>) {
  return th.sources
    .filter(
      (s) =>
        s.target === 'lt2' &&
        (s.kind === 'test' || s.kind === 'performance') &&
        eligible.has(srcKey(s))
    )
    .sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0))[0]
}

/**
 * The data 2k to store in rowing2kSec, or null. rowing2kSec feeds rowingThresholdWatts (TSS), so
 * data only moves it faster, and never over an entered 2k (rowing2kSetAt) with older data; a test
 * dated after the entered 2k replaces it either way. Slower 2k tests also arrive via
 * rowingTestService.apply2kToProfiles.
 */
function twoKToWrite(
  th: RowingThresholds,
  profile: Profile | null,
  input: ThresholdEvidenceInput
): number | null {
  const top = top2kSource(th, twoKEligible(input))
  if (!top) return null
  const new2k = Math.round((wattsToSplit(top.value)! - LT2_2K_OFFSET_SEC) * 40) / 10
  const { rowing2kSec: stored, rowing2kSetAt: setAt } = zoneConfig(profile)
  const afterEntered = !setAt || (top.date ?? '') > setAt
  if (setAt && afterEntered && top.kind === 'test') return new2k
  return afterEntered && (typeof stored !== 'number' || new2k < stored) ? new2k : null
}

function zoneIndex(zones: RowingZone[], v: number) {
  const i = zones.findIndex((z) => v <= z.max)
  return i < 0 ? zones.length - 1 : i
}

function distribution(
  streamSessions: Array<{ date: Date; stream: Stream }>,
  zones: { powerZones: RowingZone[] | null; hrZones: RowingZone[] | null },
  now: Date
): RowingThresholdEstimate['distribution'] {
  const recent = streamSessions.filter(
    (s) => s.date.getTime() >= now.getTime() - DIST_DAYS * DAY_MS
  )
  const basis =
    zones.powerZones && recent.some((s) => s.stream.watts?.length)
      ? 'power'
      : zones.hrZones && recent.some((s) => s.stream.heartrate?.length)
        ? 'hr'
        : null
  const seconds: [number, number, number] = [0, 0, 0]
  const sessions: [number, number, number] = [0, 0, 0]
  if (!basis) return { days: DIST_DAYS, basis, seconds, sessions }
  const bands = (basis === 'power' ? zones.powerZones : zones.hrZones)!
  for (const { stream } of recent) {
    const values = basis === 'power' ? stream.watts : stream.heartrate
    if (!values?.length) continue
    const six = new Array(bands.length).fill(0)
    for (let i = 0; i + 1 < stream.time.length; i++) {
      const dt = stream.time[i + 1]! - stream.time[i]!
      const v = values[i]
      if (dt <= 0 || dt > MAX_HOLD_SEC || v == null || !(v > 0)) continue
      six[zoneIndex(bands, v)] += dt
    }
    const three = mergeSixToThree(six)
    const total = three[0]! + three[1]! + three[2]!
    if (total <= 0) continue
    three.forEach((t, k) => (seconds[k as 0 | 1 | 2] += t))
    const k = [2, 1, 0].find((z) => three[z]! >= 0.1 * total)! as 0 | 1 | 2
    sessions[k]++
  }
  return { days: DIST_DAYS, basis, seconds, sessions }
}

/**
 * Thresholds behind zones saved by the old 2k/max-HR flow (no stored `current`), so the UI and
 * chat show the athlete's existing zones as current. Read-only: never written.
 */
function legacyCurrent(profile: Profile | null, now: Date): RowingThresholds | null {
  const twoK = zoneConfig(profile).rowing2kSec
  const maxHr = profile?.maxHr
  const date = now.toISOString()
  const ev: ThresholdEvidence[] = []
  if (typeof twoK === 'number' && twoK > 0)
    ev.push(
      ...thresholdEvidenceFrom2k(twoK / 4, {
        kind: 'default_2k',
        sigmaPct: 6,
        date,
        label: `Saved 2k ${formatDurationClock(twoK)}`
      })
    )
  if (maxHr)
    ev.push({
      kind: 'max_hr',
      target: 'maxHr',
      value: maxHr,
      sigmaPct: 6,
      date,
      label: `Saved max HR ${maxHr} bpm`
    })
  if (!ev.length) return null
  const saved = [ev.some((e) => e.kind === 'default_2k') && '2k', maxHr && 'max HR']
    .filter(Boolean)
    .join(' and ')
  const th = resolveThresholds(ev, now)
  return {
    ...th,
    maxHr: maxHr || th.maxHr, // exact saved value (the weighted mean adds float noise)
    stale: true,
    staleReason: `Based on your saved ${saved} only – update from data to personalise.`
  }
}

type Loaded = Awaited<ReturnType<typeof loadEvidenceInput>>

/** `loaded`: evidence already loaded for this window (the profile is always re-read). */
async function buildEstimate(
  userId: string,
  window: RowingZoneWindow,
  loaded?: Loaded
): Promise<RowingThresholdEstimate> {
  const now = loaded?.input.now ?? new Date()
  const profile = await loadRowingProfile(userId)
  const cfg = readConfig(profile)
  const { input, sinceDate, streamSessions } =
    loaded ?? (await loadEvidenceInput(userId, window, now))
  const thresholds = resolveWith(input, profile, cfg?.manual)
  const six = rowingSixZonesFromThresholds(thresholds)
  const saved = {
    powerZones: zonesOrNull(profile?.powerZones),
    hrZones: zonesOrNull(profile?.hrZones)
  }
  return {
    window,
    since: sinceDate ? day(sinceDate) : null,
    sessionsAnalyzed: input.sessions.length,
    thresholds,
    six,
    three: rowingThreeZonesFromThresholds(thresholds),
    distribution: distribution(
      streamSessions,
      { powerZones: saved.powerZones ?? six.powerZones, hrZones: saved.hrZones ?? six.hrZones },
      now
    ),
    current: {
      profileId: profile?.id ?? null,
      model: cfg?.model ?? 'six',
      thresholds: cfg?.current ?? legacyCurrent(profile, now),
      manual: cfg?.manual ?? null,
      history: cfg?.history ?? []
    }
  }
}

export function estimateRowingThresholds(userId: string, window: RowingZoneWindow = '6m') {
  return buildEstimate(userId, window)
}

async function writeThresholds(
  profile: Profile,
  cfg: Config,
  th: RowingThresholds,
  reason: string,
  twoKSec: number | null
) {
  const six = rowingSixZonesFromThresholds(th)
  const rowingThresholds = pushThresholdHistory({ ...cfg, current: th }, th, reason)
  if (!rowingThresholds.manual) delete rowingThresholds.manual
  const zoneConfiguration: Record<string, any> = {
    ...zoneConfig(profile),
    rowingThresholds,
    ...(twoKSec ? { rowing2kSec: twoKSec } : {})
  }
  // A data-derived 2k that differs from the entered one is no longer "entered" (rounding aside).
  const stored = zoneConfig(profile).rowing2kSec
  if (twoKSec && (typeof stored !== 'number' || Math.abs(twoKSec - stored) >= 0.5))
    delete zoneConfiguration.rowing2kSetAt
  const data: Record<string, any> = { zoneConfiguration }
  if (six.powerZones) data.powerZones = six.powerZones
  if (six.hrZones) data.hrZones = six.hrZones
  if (th.maxHr != null) data.maxHr = Math.round(th.maxHr)
  if (th.lt2Hr != null && !th.hrEstimated && (th.hrConfidence ?? 1) >= 0.5)
    data.lthr = Math.round(th.lt2Hr)
  await prisma.sportSettings.update({ where: { id: profile.id }, data })
}

const LT_KEYS = ['lt1Watts', 'lt2Watts', 'lt1Hr', 'lt2Hr'] as const

/** Without a date, unchanged LT values keep the previous test date (a max-HR edit doesn't re-date). */
function cleanManual(m: ManualThresholdInput, prev?: Manual | null): Manual {
  const out = {} as Manual
  for (const k of [...LT_KEYS, 'maxHr'] as const) {
    const v = m[k]
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = v
  }
  const sameLt = !!prev && LT_KEYS.every((k) => out[k] === prev[k])
  out.date = m.date ?? (sameLt ? prev!.date : day(new Date()))
  if (m.note?.trim()) out.note = m.note.trim()
  return out
}

/**
 * User-initiated: resolve from the window (+manual) and save, bypassing the auto gates.
 * `manual: null` clears the lab values first, so it succeeds even without data in the window
 * (then `current` keeps its values until data arrives). rowing2kSec follows twoKToWrite, and is
 * never written by a manual/lab save.
 */
export async function applyRowingThresholds(
  userId: string,
  opts: {
    window?: RowingZoneWindow
    model?: RowingZoneModel
    manual?: ManualThresholdInput | null
  },
  reason: string
): Promise<RowingThresholdEstimate> {
  const window = opts.window ?? '6m'
  const now = new Date()
  const existing = await loadRowingProfile(userId)
  const cfg = readConfig(existing)
  const loaded = await loadEvidenceInput(userId, window, now)
  if (opts.manual === null && existing && cfg?.manual) {
    const { manual: _cleared, ...rest } = cfg
    await prisma.sportSettings.update({
      where: { id: existing.id },
      data: { zoneConfiguration: { ...zoneConfig(existing), rowingThresholds: rest } as any }
    })
  }
  const manual =
    opts.manual === null
      ? undefined
      : opts.manual
        ? cleanManual(opts.manual, cfg?.manual)
        : cfg?.manual
  const th = resolveWith(loaded.input, existing, manual)
  if (!hasData(th)) {
    if (opts.manual === null) return buildEstimate(userId, window, loaded)
    throw createError({ statusCode: 422, message: 'No rowing data in this window' })
  }

  const profile = existing ?? (await ensureRowingProfile(userId))
  const next: Config = {
    ...(cfg ?? {}),
    model: opts.model ?? cfg?.model ?? 'six',
    current: th,
    manual
  }
  await writeThresholds(
    profile,
    next,
    th,
    reason,
    opts.manual ? null : twoKToWrite(th, existing, loaded.input)
  )
  return buildEstimate(userId, window, loaded)
}

export async function setRowingZoneModel(userId: string, model: RowingZoneModel): Promise<void> {
  const profile = await ensureRowingProfile(userId)
  const cfg = readConfig(profile)
  await prisma.sportSettings.update({
    where: { id: profile.id },
    data: {
      zoneConfiguration: {
        ...zoneConfig(profile),
        rowingThresholds: { ...(cfg ?? { current: null }), model }
      } as any
    }
  })
}

type Key = 'lt1Watts' | 'lt2Watts' | 'lt1Hr' | 'lt2Hr' | 'maxHr'
const KEYS: Array<{ key: Key; name: string; unit: 'W' | 'bpm'; target: string }> = [
  { key: 'lt2Watts', name: 'LT2', unit: 'W', target: 'lt2' },
  { key: 'lt1Watts', name: 'LT1', unit: 'W', target: 'lt1' },
  // Max HR before the HR thresholds: estimated ones are derived from the final max HR.
  { key: 'maxHr', name: 'Max HR', unit: 'bpm', target: 'maxHr' },
  { key: 'lt2Hr', name: 'LT2 HR', unit: 'bpm', target: 'lt2Hr' },
  { key: 'lt1Hr', name: 'LT1 HR', unit: 'bpm', target: 'lt1Hr' }
]

/** Days since `key` last changed in the history; no history counts as one 7-day step. */
function daysSinceKeyChange(history: Config['history'], key: Key, now: Date) {
  const h = history ?? []
  for (let i = h.length - 1; i >= 0; i--)
    if (i === 0 || h[i]![key] !== h[i - 1]![key])
      return (now.getTime() - new Date(h[i]!.at).getTime()) / DAY_MS
  return 7
}

function baseline(profile: Profile | null): Record<Key, number | null> {
  const twoK = zoneConfig(profile).rowing2kSec
  const split = typeof twoK === 'number' && twoK > 0 ? twoK / 4 : null
  return {
    lt1Watts: split ? lt1WattsFrom2kSplit(split) : null,
    lt2Watts: split ? lt2WattsFrom2kSplit(split) : null,
    lt1Hr: null,
    lt2Hr: null,
    maxHr: profile?.maxHr ?? null
  }
}

/** One target through the auto-update gates (see header). */
function gate(
  key: Key,
  prev: number | null,
  est: number | null,
  confidence: number,
  daysSinceChange: number
) {
  if (est == null) return prev
  if (key === 'maxHr') return prev == null ? est : Math.max(prev, est)
  if (prev == null) return confidence >= 0.5 ? est : null
  const rel = est / prev - 1
  if (rel >= 0.015) return confidence >= 0.5 ? est : prev
  if (rel <= -0.015 && confidence >= 0.6) {
    const v = Math.max(est, prev * (1 - (0.01 * daysSinceChange) / 7))
    return prev - v >= 1 ? v : prev
  }
  return prev
}

/**
 * Re-estimates thresholds from the last 12 months and applies them under the policy in the
 * header. `force` skips the 10-min throttle (used after logging/deleting a test). `changed` (ingest):
 * false → nothing imported, return at once; true → new rows, skip the throttle. `ungated` skips
 * the LT1/LT2/HR-threshold increase/decrease gates (an explicit 2k or logged test is authoritative);
 * manual pins still win and max HR still only goes up.
 */
export async function autoUpdateRowingThresholds(
  userId: string,
  reason: string,
  opts: { force?: boolean; ungated?: boolean; changed?: boolean } = {}
): Promise<{ changed: boolean; summary?: string }> {
  if (opts.changed === false) return { changed: false }
  const now = new Date()
  const existing = await loadRowingProfile(userId)
  const cfg = readConfig(existing)
  if (
    !opts.force &&
    !opts.changed &&
    cfg?.lastAutoAt &&
    now.getTime() - new Date(cfg.lastAutoAt).getTime() < THROTTLE_MS
  )
    return { changed: false }

  const { input } = await loadEvidenceInput(userId, '12m', now)
  const est = resolveWith(input, existing, cfg?.manual)
  if (!hasData(est)) return { changed: false }

  const prev: Record<Key, number | null> = cfg?.current ?? baseline(existing)
  const next: RowingThresholds = { ...est }
  // HR mode (see header): apply measured, hold previous measured, or follow max HR (estimated).
  const prevHrMeasured = !!cfg?.current && !cfg.current.hrEstimated && cfg.current.lt2Hr != null
  const hrPinned = cfg?.manual?.lt1Hr != null || cfg?.manual?.lt2Hr != null
  const hrOk = hrPinned || (!est.hrEstimated && (est.hrConfidence ?? 0) >= 0.5)
  const hrMode = hrOk ? 'measured' : prevHrMeasured ? 'hold' : 'estimated'
  const parts: string[] = []
  const held = new Set<string>()
  for (const { key, name, unit, target } of KEYS) {
    const pinned = cfg?.manual?.[key]
    const isHr = key === 'lt1Hr' || key === 'lt2Hr'
    let estimate = est[key]
    if (isHr && hrMode === 'estimated')
      estimate =
        next.maxHr != null ? next.maxHr * (key === 'lt1Hr' ? LT1_HR_PCT : LT2_HR_PCT) : null
    const days = daysSinceKeyChange(cfg?.history, key, now)
    const p0 = prev[key]
    const value =
      pinned ??
      (isHr
        ? hrMode === 'hold'
          ? p0
          : hrMode === 'estimated' ||
              !prevHrMeasured ||
              p0 == null ||
              estimate == null ||
              Math.abs(estimate - p0) >= 2
            ? estimate
            : p0
        : opts.ungated && key !== 'maxHr' && estimate != null
          ? estimate
          : gate(key, p0, estimate, est.confidence, days))
    next[key] = value
    if (pinned == null && value !== estimate) held.add(target)
    if (value == null || (prev[key] != null && Math.abs(value - prev[key]!) < 0.5)) continue
    const top = est.sources
      .filter((s) => s.target === target)
      .sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0))[0]
    const from =
      pinned != null
        ? ' (entered by you)'
        : isHr && hrMode === 'estimated'
          ? ' (from max HR)'
          : top
            ? ` (${top.label})`
            : ''
    const p = prev[key]
    parts.push(
      p == null
        ? `${name} set to ${Math.round(value)} ${unit}${from}`
        : `${name} ${value > p ? 'up' : 'down'} ${Math.abs(Math.round(value) - Math.round(p))} ${unit} to ${Math.round(value)} ${unit}${from}`
    )
  }
  if (hrMode === 'hold') {
    next.hrEstimated = false
    next.hrConfidence = cfg!.current!.hrConfidence
  } else if (hrMode === 'estimated') {
    next.hrEstimated = next.lt1Hr != null
    next.hrConfidence = next.maxHr != null ? 0.3 : 0
    // Unconfident measured HR wasn't written: don't keep its sources.
    if (!est.hrEstimated) held.add('lt1Hr').add('lt2Hr')
  }
  // ponytail: LT1/LT2 are gated independently, so their ratio can drift outside 0.80–0.92 for a while.
  if (held.size) {
    const prevSources = cfg?.current?.sources ?? []
    next.sources = [
      ...est.sources.filter((s) => !held.has(s.target)),
      ...prevSources.filter((s) => held.has(s.target))
    ]
    next.confidence = Math.min(cfg?.current?.confidence ?? est.confidence, est.confidence)
  }

  if (!parts.length) {
    if (existing) {
      await prisma.sportSettings.update({
        where: { id: existing.id },
        data: {
          zoneConfiguration: {
            ...zoneConfig(existing),
            rowingThresholds: {
              ...(cfg ?? { model: 'six', current: null }),
              lastAutoAt: now.toISOString()
            }
          } as any
        }
      })
    }
    return { changed: false }
  }

  const summary = parts.join('; ')
  const profile = existing ?? (await ensureRowingProfile(userId))
  // The 2k moves with LT2, or fills a missing one (e.g. after its test was deleted).
  const lt2Moved =
    prev.lt2Watts == null ||
    next.lt2Watts !== prev.lt2Watts ||
    typeof zoneConfig(existing).rowing2kSec !== 'number'
  await writeThresholds(
    profile,
    { ...(cfg ?? {}), model: cfg?.model ?? 'six', current: next, lastAutoAt: now.toISOString() },
    next,
    `${reason}: ${summary}`,
    lt2Moved ? twoKToWrite(est, existing, input) : null
  )
  return { changed: true, summary }
}
