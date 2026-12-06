import { inflateRawSync } from 'node:zlib'
import type { Integration } from '@prisma/client'
import { prisma } from './db'

// Garmin Connect Personal API (self-service key, single user, pull-only).
// Endpoints mirror Garmin's reference client: github.com/garmin/connect-personal-api-python
const BASE_URL = 'https://personal.connectapi.garmin.com'
const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token'

export class GarminPersonalApiError extends Error {
  constructor(
    message: string,
    readonly statusCode: number
  ) {
    super(message)
  }
}

export interface GarminPersonalActivity {
  activityId: number
  activityName?: string
  startTimeGMT?: string
  activityType?: { typeKey?: string }
}

/** Exchanges a personal API key for a bearer JWT (valid ~24h; no refresh tokens). */
export async function exchangeGarminPersonalApiKey(apiKey: string) {
  const res = await fetch(`${BASE_URL}${TOKEN_PATH}`, {
    method: 'POST',
    headers: { Accept: '*/*', Authorization: `ApiKey ${apiKey}` }
  })
  if (!res.ok) {
    throw new GarminPersonalApiError(
      `Garmin token exchange failed (${res.status}): ${(await res.text()).slice(0, 200)}`,
      res.status
    )
  }
  const accessToken = (await res.text()).trim()
  return { accessToken, expiresAt: jwtExpiry(accessToken) }
}

function jwtExpiry(token: string): Date {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8'))
    return new Date(Number(payload.exp) * 1000)
  } catch {
    throw new GarminPersonalApiError('Garmin token endpoint did not return a JWT', 502)
  }
}

/** The API key lives in refreshToken; the bearer JWT in accessToken. Re-exchanges within 1h of expiry. */
export async function ensureGarminPersonalToken(integration: Integration): Promise<string> {
  const oneHour = 60 * 60 * 1000
  if (integration.expiresAt && integration.expiresAt.getTime() - Date.now() > oneHour) {
    return integration.accessToken
  }
  if (!integration.refreshToken) {
    throw new GarminPersonalApiError('Garmin personal API key missing; reconnect Garmin', 401)
  }
  const { accessToken, expiresAt } = await exchangeGarminPersonalApiKey(integration.refreshToken)
  await prisma.integration.update({
    where: { id: integration.id },
    data: { accessToken, expiresAt }
  })
  return accessToken
}

async function garminGet(token: string, path: string, accept = 'application/json') {
  const res = await fetch(`${BASE_URL}${path}`, {
    headers: { Accept: accept, Authorization: `Bearer ${token}` }
  })
  if (!res.ok) {
    throw new GarminPersonalApiError(
      `Garmin GET ${path.split('?')[0]} failed (${res.status}): ${(await res.text()).slice(0, 200)}`,
      res.status
    )
  }
  return res
}

/** Lists activities that started on/after startDate (YYYY-MM-DD), newest first, paging until exhausted. */
export async function fetchGarminPersonalActivities(
  token: string,
  startDate: string
): Promise<GarminPersonalActivity[]> {
  const all: GarminPersonalActivity[] = []
  const limit = 100
  for (let start = 0; ; start += limit) {
    const qs = new URLSearchParams({ start: String(start), limit: String(limit), startDate })
    const res = await garminGet(token, `/activitylist-service/activities/search/activities?${qs}`)
    const page = ((await res.json()) || []) as GarminPersonalActivity[]
    all.push(...page)
    if (page.length < limit) return all
  }
}

/** Downloads the original activity file (a ZIP) and returns the .fit inside it. */
export async function fetchGarminPersonalFitFile(token: string, activityId: number | string) {
  const res = await garminGet(
    token,
    `/download-service/files/activity/${activityId}`,
    'application/zip, application/x-zip-compressed, application/octet-stream'
  )
  return extractFitFromZip(Buffer.from(await res.arrayBuffer()))
}

/**
 * Minimal ZIP reader: finds the first .fit entry via the central directory and inflates it.
 * ponytail: stored/deflate only, no ZIP64 — Garmin activity ZIPs are a single small FIT file.
 */
export function extractFitFromZip(zip: Buffer): Buffer {
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (eocd < 0) throw new Error('Not a ZIP file')
  const entries = zip.readUInt16LE(eocd + 10)
  let p = zip.readUInt32LE(eocd + 16)
  for (let i = 0; i < entries; i++) {
    if (zip.readUInt32LE(p) !== 0x02014b50) throw new Error('Corrupt ZIP central directory')
    const method = zip.readUInt16LE(p + 10)
    const compressedSize = zip.readUInt32LE(p + 20)
    const nameLen = zip.readUInt16LE(p + 28)
    const extraLen = zip.readUInt16LE(p + 30)
    const commentLen = zip.readUInt16LE(p + 32)
    const localOffset = zip.readUInt32LE(p + 42)
    const name = zip.toString('utf8', p + 46, p + 46 + nameLen)
    p += 46 + nameLen + extraLen + commentLen

    if (!name.toLowerCase().endsWith('.fit')) continue
    const dataStart =
      localOffset + 30 + zip.readUInt16LE(localOffset + 26) + zip.readUInt16LE(localOffset + 28)
    const data = zip.subarray(dataStart, dataStart + compressedSize)
    if (method === 0) return Buffer.from(data)
    if (method === 8) return inflateRawSync(data)
    throw new Error(`Unsupported ZIP compression method ${method}`)
  }
  throw new Error('No .fit file in Garmin activity ZIP')
}

// ---------------------------------------------------------------------------
// Wellness (sleep, HRV, resting HR, steps, stress, body battery, VO2 max, all-day HR)
// Response shapes follow Garmin Connect's own JSON (same endpoints as the `garth` client).
// Unknown/missing fields map to null; the raw payloads are kept in rawJson.
// ---------------------------------------------------------------------------

export interface GarminPersonalWellnessDay {
  hrv?: number | null
  restingHr?: number | null
  avgSleepingHr?: number | null
  sleepSecs?: number | null
  sleepScore?: number | null
  sleepDeepSecs?: number | null
  sleepRemSecs?: number | null
  sleepLightSecs?: number | null
  sleepAwakeSecs?: number | null
  respiration?: number | null
  spO2?: number | null
  steps?: number | null
  distanceMeters?: number | null
  stressLevel?: number | null
  bodyBattery?: number | null
  vo2max?: number | null
  raw: Record<string, unknown>
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** Merges per-endpoint results into one record per calendar date (YYYY-MM-DD). */
export function mergeGarminPersonalWellness(parts: {
  hrv?: any
  steps?: any
  stress?: any
  sleeps?: Record<string, any>
  heartRates?: Record<string, any>
  bodyBattery?: any[]
  vo2max?: any[]
}): Map<string, GarminPersonalWellnessDay> {
  const days = new Map<string, GarminPersonalWellnessDay>()
  const day = (date: string) => {
    if (!days.has(date)) days.set(date, { raw: {} })
    return days.get(date)!
  }

  for (const s of parts.hrv?.hrvSummaries ?? []) {
    if (!s?.calendarDate) continue
    const d = day(s.calendarDate)
    d.hrv = num(s.lastNightAvg)
    d.raw.hrv = s
  }
  for (const s of Array.isArray(parts.steps) ? parts.steps : []) {
    if (!s?.calendarDate) continue
    const d = day(s.calendarDate)
    d.steps = num(s.totalSteps)
    d.distanceMeters = num(s.totalDistance)
    d.raw.steps = s
  }
  for (const s of Array.isArray(parts.stress) ? parts.stress : []) {
    if (!s?.calendarDate) continue
    const d = day(s.calendarDate)
    const level = num(s.values?.overallStressLevel)
    d.stressLevel = level !== null && level >= 0 ? level : null // Garmin uses -1 for "no data"
    d.raw.stress = s
  }
  for (const [date, r] of Object.entries(parts.sleeps ?? {})) {
    const dto = r?.dailySleepDTO ?? r
    if (!dto || num(dto.sleepTimeSeconds) === null) continue
    const d = day(date)
    d.sleepSecs = num(dto.sleepTimeSeconds)
    d.sleepDeepSecs = num(dto.deepSleepSeconds)
    d.sleepRemSecs = num(dto.remSleepSeconds)
    d.sleepLightSecs = num(dto.lightSleepSeconds)
    d.sleepAwakeSecs = num(dto.awakeSleepSeconds)
    d.sleepScore = num(dto.sleepScores?.overall?.value)
    d.avgSleepingHr = num(dto.avgHeartRate)
    d.respiration = num(dto.averageRespirationValue)
    d.spO2 = num(dto.averageSpO2Value)
    d.restingHr ??= num(r?.restingHeartRate)
    d.hrv ??= num(r?.avgOvernightHrv)
    d.raw.sleep = dto
  }
  for (const [date, r] of Object.entries(parts.heartRates ?? {})) {
    const rhr = num(r?.restingHeartRate)
    if (rhr === null) continue
    const d = day(date)
    d.restingHr = rhr
    // All-day HR as [epochMs, bpm] pairs (~2 min resolution); split day/night with raw.sleep timestamps.
    const values = (r?.heartRateValues ?? []).filter((v: any) => num(v?.[1]) !== null)
    if (values.length)
      d.raw.heartRate = { min: num(r.minHeartRate), max: num(r.maxHeartRate), values }
  }
  for (const b of Array.isArray(parts.bodyBattery) ? parts.bodyBattery : []) {
    const levels = (b?.bodyBatteryValuesArray ?? [])
      .map((v: any) => num(v?.[1]))
      .filter((v: any) => v !== null)
    if (!b?.date || !levels.length) continue
    const d = day(b.date)
    d.bodyBattery = Math.max(...levels) // daily peak, as the partner Garmin integration stores it
    d.raw.bodyBattery = b
  }
  for (const m of Array.isArray(parts.vo2max) ? parts.vo2max : []) {
    const v = m?.generic ?? m?.cycling
    if (!v?.calendarDate) continue
    const d = day(v.calendarDate)
    d.vo2max = num(v.vo2MaxPreciseValue) ?? num(v.vo2MaxValue)
    d.raw.vo2max = m
  }
  // Drop days where Garmin returned only placeholders (e.g. watch not worn).
  for (const [date, d] of days) {
    const { raw: _raw, ...values } = d
    if (Object.values(values).every((v) => v === null || v === undefined)) days.delete(date)
  }
  return days
}

/** Fetches wellness for [startDate, endDate] (YYYY-MM-DD, inclusive). Per-day endpoints run sequentially. */
export async function fetchGarminPersonalWellness(
  token: string,
  startDate: string,
  endDate: string
) {
  const json = async (path: string) => (await garminGet(token, path)).json().catch(() => null)
  // One failing endpoint (e.g. a metric the device doesn't record) shouldn't sink the rest.
  const safe = <T>(p: Promise<T>) =>
    p.catch((error) => {
      if (error instanceof GarminPersonalApiError && error.statusCode === 401) throw error
      console.warn('[GarminPersonal] wellness endpoint failed', error?.message)
      return null
    })

  // Range endpoints: 28-day chunks (the window Garmin's own clients use).
  const hrv = { hrvSummaries: [] as any[] }
  const steps: any[] = []
  const stress: any[] = []
  const bodyBattery: any[] = []
  const vo2max: any[] = []
  for (let from = startDate; from <= endDate;) {
    const chunkEnd = new Date(`${from}T00:00:00Z`)
    chunkEnd.setUTCDate(chunkEnd.getUTCDate() + 27)
    const to = [chunkEnd.toISOString().slice(0, 10), endDate].sort()[0]!
    const [h, st, sr, bb, vo] = await Promise.all([
      safe(json(`/hrv-service/hrv/daily/${from}/${to}`)),
      safe(json(`/usersummary-service/stats/steps/daily/${from}/${to}`)),
      safe(json(`/usersummary-service/stats/stress/daily/${from}/${to}`)),
      safe(
        json(`/wellness-service/wellness/bodyBattery/reports/daily?startDate=${from}&endDate=${to}`)
      ),
      safe(json(`/metrics-service/metrics/maxmet/daily/${from}/${to}`))
    ])
    if (Array.isArray(bb)) bodyBattery.push(...bb)
    if (Array.isArray(vo)) vo2max.push(...vo)
    hrv.hrvSummaries.push(...((h as any)?.hrvSummaries ?? []))
    if (Array.isArray(st)) steps.push(...st)
    if (Array.isArray(sr)) stress.push(...sr)
    chunkEnd.setUTCDate(chunkEnd.getUTCDate() + 1)
    from = chunkEnd.toISOString().slice(0, 10)
  }

  const sleeps: Record<string, any> = {}
  const heartRates: Record<string, any> = {}
  for (
    let d = new Date(`${startDate}T00:00:00Z`);
    d <= new Date(`${endDate}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1)
  ) {
    const date = d.toISOString().slice(0, 10)
    sleeps[date] = await safe(json(`/sleep-service/sleep/dailySleep?date=${date}`))
    heartRates[date] = await safe(json(`/wellness-service/wellness/dailyHeartRate?date=${date}`))
  }

  return mergeGarminPersonalWellness({
    hrv,
    steps,
    stress,
    sleeps,
    heartRates,
    bodyBattery,
    vo2max
  })
}
