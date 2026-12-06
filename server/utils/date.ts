import { toZonedTime, fromZonedTime, format } from 'date-fns-tz'
import { addDays, startOfDay, endOfDay, subDays, startOfYear, differenceInYears } from 'date-fns'
import { prisma } from './db'

export const DEFAULT_TIMEZONE = 'UTC'
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const WEEKDAY_INDEX: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
  // Swedish
  söndag: 0,
  måndag: 1,
  tisdag: 2,
  onsdag: 3,
  torsdag: 4,
  fredag: 5,
  lördag: 6
}
const WEEKDAY_RE = Object.keys(WEEKDAY_INDEX).join('|')
const MONTH_NAMES = [
  ['january', 'januari'],
  ['february', 'februari'],
  ['march', 'mars'],
  ['april'],
  ['may', 'maj'],
  ['june', 'juni'],
  ['july', 'juli'],
  ['august', 'augusti'],
  ['september'],
  ['october', 'oktober'],
  ['november'],
  ['december']
]
// "nov", "sept", "november", "okt" ... -> 0-based month. At least 3 letters.
const monthIndex = (word: string) =>
  word.length < 3 ? -1 : MONTH_NAMES.findIndex((names) => names.some((n) => n.startsWith(word)))

// Fixed day offsets (EN + SV), value = [days, assumedTimeOfDay?]
const DAY_OFFSETS: Record<string, [number, string?]> = {
  today: [0],
  tomorrow: [1],
  yesterday: [-1],
  'last night': [-1, 'evening'],
  'day before yesterday': [-2],
  tonight: [0, 'evening'],
  'this morning': [0, 'morning'],
  'this afternoon': [0, 'afternoon'],
  'this evening': [0, 'evening'],
  idag: [0],
  'i dag': [0],
  imorgon: [1],
  'i morgon': [1],
  igår: [-1],
  'i går': [-1],
  'i går kväll': [-1, 'evening'],
  igårkväll: [-1, 'evening'],
  'i förrgår': [-2],
  ikväll: [0, 'evening'],
  'i kväll': [0, 'evening'],
  'i morse': [0, 'morning'],
  'i eftermiddag': [0, 'afternoon']
}

const WEEK_OFFSETS: Record<string, number> = {
  'this week': 0,
  'last week': -1,
  'next week': 1,
  'denna vecka': 0,
  'denna veckan': 0,
  'den här veckan': 0,
  'i veckan': 0,
  'förra veckan': -1,
  'förra vecka': -1,
  'nästa vecka': 1,
  'nästa veckan': 1
}

/**
 * Calculate age from Date of Birth
 */
export function calculateAge(dob: Date | null | undefined): number | null {
  if (!dob) return null
  return differenceInYears(new Date(), new Date(dob))
}

/**
 * Fetch a user's timezone, defaulting to UTC
 */
export async function getUserTimezone(userId: string): Promise<string> {
  if (!userId) return DEFAULT_TIMEZONE

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { timezone: true }
  })
  return user?.timezone || DEFAULT_TIMEZONE
}

/**
 * Get the start of the day in UTC for a specific timezone.
 * Useful for DB queries: "Give me all records that happened 'today' in Tokyo"
 *
 * Example:
 * If it's 10:00 AM UTC (19:00 Tokyo), getting start of day for Tokyo
 * will return 15:00 UTC previous day (00:00 Tokyo).
 */
export function getStartOfDayUTC(timezone: string, date: Date = new Date()): Date {
  try {
    // Convert UTC date to Zoned Time
    const zonedDate = toZonedTime(date, timezone)
    // Get start of day in that zone (keeps the "face value" time but is just a Date struct)
    const zonedStart = startOfDay(zonedDate)
    // Convert that "face value" start time back to a real UTC timestamp
    return fromZonedTime(zonedStart, timezone)
  } catch (e) {
    console.warn(`[DateUtil] Invalid timezone '${timezone}', falling back to UTC`)
    return startOfDay(date)
  }
}

/**
 * Get the end of the day in UTC for a specific timezone.
 */
export function getEndOfDayUTC(timezone: string, date: Date = new Date()): Date {
  try {
    const zonedDate = toZonedTime(date, timezone)
    const zonedEnd = endOfDay(zonedDate)
    return fromZonedTime(zonedEnd, timezone)
  } catch (e) {
    console.warn(`[DateUtil] Invalid timezone '${timezone}', falling back to UTC`)
    return endOfDay(date)
  }
}

/**
 * Get the start of the day N days ago in UTC for a specific timezone.
 */
export function getStartOfDaysAgoUTC(
  timezone: string,
  days: number,
  date: Date = new Date()
): Date {
  try {
    const zonedDate = toZonedTime(date, timezone)
    const pastDate = subDays(zonedDate, days)
    const zonedStart = startOfDay(pastDate)
    return fromZonedTime(zonedStart, timezone)
  } catch (e) {
    return startOfDay(subDays(date, days))
  }
}

/**
 * Get the start of the current year in UTC for a specific timezone.
 */
export function getStartOfYearUTC(timezone: string, date: Date = new Date()): Date {
  try {
    const zonedDate = toZonedTime(date, timezone)
    const zonedStart = startOfYear(zonedDate)
    return fromZonedTime(zonedStart, timezone)
  } catch (e) {
    return startOfYear(date)
  }
}

/**
 * Format a date in the user's timezone
 */
export function formatUserTime(date: Date, timezone: string, formatStr: string = 'HH:mm'): string {
  try {
    return format(toZonedTime(date, timezone), formatStr)
  } catch (e) {
    return format(date, formatStr)
  }
}

const NAIVE_LOCAL_DATETIME_RE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/
const TIME_ONLY_RE = /^\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/

/**
 * Parse a datetime value that may be:
 * - an absolute ISO timestamp
 * - a naive local datetime string (e.g. "2026-03-24 12:15:56")
 * - a local HH:mm string anchored to a UTC-midnight calendar date
 */
export function parseDateTimeInTimezone(
  value: string | Date | null | undefined,
  timezone: string,
  fallbackDate?: Date
): Date | null {
  if (!value) return null

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value
  }

  const trimmed = value.trim()
  if (!trimmed) return null

  if (TIME_ONLY_RE.test(trimmed) && fallbackDate) {
    return buildZonedDateTimeFromUtcDate(fallbackDate, trimmed, timezone)
  }

  if (NAIVE_LOCAL_DATETIME_RE.test(trimmed) && !/[zZ]|[+-]\d{2}:\d{2}$/.test(trimmed)) {
    try {
      return fromZonedTime(trimmed.replace(' ', 'T'), timezone)
    } catch (e) {
      return null
    }
  }

  const parsed = new Date(trimmed)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

/**
 * Format a full date in the user's timezone
 */
export function formatUserDate(
  date: Date,
  timezone: string,
  formatStr: string = 'yyyy-MM-dd'
): string {
  try {
    return format(toZonedTime(date, timezone), formatStr)
  } catch (e) {
    return format(date, formatStr)
  }
}

/**
 * Get the local calendar day key for a timestamped record.
 * Timestamped entities like completed workouts should be grouped by the user's local day.
 */
export function getTimestampDateKey(date: Date, timezone: string): string {
  return formatUserDate(date, timezone, 'yyyy-MM-dd')
}

/**
 * Format a date in UTC.
 * Useful for displaying dates that are stored as UTC Midnight (e.g. PlannedWorkout.date)
 * without shifting them to the user's timezone.
 */
export function formatDateUTC(date: Date, formatStr: string = 'yyyy-MM-dd'): string {
  return format(date, formatStr, { timeZone: 'UTC' })
}

export function parseCalendarDate(dateStr: string): Date | null {
  if (!ISO_DATE_RE.test(dateStr)) return null

  const parsed = new Date(`${dateStr}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return null

  return formatDateUTC(parsed, 'yyyy-MM-dd') === dateStr ? parsed : null
}

export function isValidCalendarDate(dateStr: string): boolean {
  return parseCalendarDate(dateStr) !== null
}

export function buildInvalidCalendarDateResult(
  field: string,
  value: string,
  attemptedInput?: Record<string, unknown>
) {
  return {
    success: false,
    error_code: 'INVALID_CALENDAR_DATE',
    error: `Invalid calendar date for ${field}: ${value}. Expected YYYY-MM-DD and a real calendar day.`,
    invalid_payload: attemptedInput || { [field]: value }
  }
}

const shiftUtcCalendarDate = (date: Date, days: number) => {
  const next = new Date(date)
  next.setUTCDate(next.getUTCDate() + days)
  return next
}

const resolveWeekdayReference = (
  baseDate: Date,
  weekday: string,
  qualifier: 'this' | 'next' | 'last'
) => {
  const targetDay = WEEKDAY_INDEX[weekday.toLowerCase()]
  if (targetDay === undefined) return null

  const currentDay = baseDate.getUTCDay()
  let delta = targetDay - currentDay

  if (qualifier === 'next') {
    if (delta <= 0) delta += 7
  } else if (qualifier === 'last') {
    if (delta >= 0) delta -= 7
  }

  return shiftUtcCalendarDate(baseDate, delta)
}

const resolveBareWeekdayReference = (baseDate: Date, weekday: string) => {
  const targetDay = WEEKDAY_INDEX[weekday.toLowerCase()]
  if (targetDay === undefined) return null

  const currentDay = baseDate.getUTCDay()
  let delta = targetDay - currentDay

  // Bare weekday names are interpreted as the next upcoming occurrence,
  // including today when it already matches.
  if (delta < 0) delta += 7

  return shiftUtcCalendarDate(baseDate, delta)
}

const shiftUtcCalendarMonths = (date: Date, months: number) => {
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1))
  const daysInMonth = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)
  ).getUTCDate()
  target.setUTCDate(Math.min(date.getUTCDate(), daysInMonth))
  return target
}

// Monday of ISO week `week` in ISO year `year` (Jan 4 is always in week 1).
const isoWeekMonday = (year: number, week: number) => {
  const jan4 = new Date(Date.UTC(year, 0, 4))
  return shiftUtcCalendarDate(jan4, -((jan4.getUTCDay() + 6) % 7) + (week - 1) * 7)
}

// "30 november" / "nov 30": explicit year wins; next/nästa/på → on/after baseDate,
// last/förra → on/before it; no qualifier → the nearest occurrence.
const resolveDayMonth = (
  baseDate: Date,
  day: number,
  monthWord: string,
  yearStr: string | undefined,
  qualifier: string | undefined
) => {
  const month = monthIndex(monthWord)
  if (month < 0) return null
  const build = (year: number) =>
    parseCalendarDate(
      `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    )
  if (yearStr) return build(Number(yearStr))

  const year = baseDate.getUTCFullYear()
  const future = qualifier === 'next' || qualifier === 'nästa' || qualifier === 'på'
  const past = qualifier === 'last' || qualifier === 'förra'
  const candidate = build(year)
  if (future) return candidate && candidate >= baseDate ? candidate : build(year + 1)
  // Feb 29 in a non-leap year: fall back to the previous year (which may also be invalid → null).
  if (past) return candidate && candidate <= baseDate ? candidate : build(year - 1)
  // No qualifier/year: nearest occurrence (ties go to the future), so "December 20" on Dec 6 is this year.
  let best: Date | null = null
  for (const d of [build(year), build(year + 1), build(year - 1)]) {
    if (
      d &&
      (!best ||
        Math.abs(d.getTime() - baseDate.getTime()) < Math.abs(best.getTime() - baseDate.getTime()))
    )
      best = d
  }
  return best
}

export function resolveRelativeDateReference(
  reference: string,
  timezone: string,
  baseDateInput?: string
) {
  const baseDate =
    typeof baseDateInput === 'string' && baseDateInput.trim()
      ? parseCalendarDate(baseDateInput)
      : getUserLocalDate(timezone)

  if (!baseDate) {
    return {
      success: false as const,
      error_code: 'INVALID_BASE_DATE',
      error: `Invalid base_date: ${baseDateInput}. Expected YYYY-MM-DD and a real calendar day.`
    }
  }

  const normalized = reference
    .trim()
    .toLowerCase()
    .replace(/[.,!?]+$/, '')
    .replace(/\s+/g, ' ')
  let resolvedDate: Date | null = null
  let rangeEnd: Date | undefined
  let assumedTimeOfDay: string | undefined
  let match: RegExpMatchArray | null

  const fixed = DAY_OFFSETS[normalized]
  const weekOffset = WEEK_OFFSETS[normalized]
  if (fixed) {
    resolvedDate = shiftUtcCalendarDate(baseDate, fixed[0])
    assumedTimeOfDay = fixed[1]
  } else if (ISO_DATE_RE.test(normalized)) {
    resolvedDate = parseCalendarDate(normalized)
  } else if (weekOffset !== undefined) {
    // Monday–Sunday range of the current / previous / next ISO week.
    resolvedDate = shiftUtcCalendarDate(
      baseDate,
      -((baseDate.getUTCDay() + 6) % 7) + weekOffset * 7
    )
    rangeEnd = shiftUtcCalendarDate(resolvedDate, 6)
  } else if ((match = normalized.match(/^(?:week|vecka|v\.?) ?(\d{1,2})(?: (\d{4}))?$/))) {
    const week = Number(match[1])
    if (week >= 1 && week <= 53) {
      // Without a year: the current year's week N, or last year's if that is more
      // than 4 weeks in the future ("week 49" said in January means last December).
      const year = match[2] ? Number(match[2]) : baseDate.getUTCFullYear()
      resolvedDate = isoWeekMonday(year, week)
      if (!match[2] && resolvedDate.getTime() - baseDate.getTime() > 28 * 86_400_000) {
        resolvedDate = isoWeekMonday(year - 1, week)
      }
      rangeEnd = shiftUtcCalendarDate(resolvedDate, 6)
    }
  } else if (
    (match =
      normalized.match(/^(\d+|an?|one) (day|week|month)s? ago$/) ||
      normalized.match(/^för (\d+|en|ett) (dag|vecka|veckor|månad|månader|dagar) sedan$/))
  ) {
    const n = /^\d+$/.test(match[1]!) ? Number(match[1]) : 1
    const unit = match[2]!
    if (unit.startsWith('d')) resolvedDate = shiftUtcCalendarDate(baseDate, -n)
    else if (unit.startsWith('w') || unit.startsWith('v'))
      resolvedDate = shiftUtcCalendarDate(baseDate, -7 * n)
    else resolvedDate = shiftUtcCalendarMonths(baseDate, -n)
  } else if (
    (match = normalized.match(
      /^(?:(next|nästa|last|förra|on|den|på) )?(\d{1,2})(?:st|nd|rd|th|:e|:a)?(?: of)? ([a-zåäö]+)\.?(?: (\d{4}))?$/
    ))
  ) {
    resolvedDate = resolveDayMonth(baseDate, Number(match[2]), match[3]!, match[4], match[1])
  } else if (
    (match = normalized.match(
      /^(?:(next|nästa|last|förra|on|den|på) )?([a-zåäö]+)\.? (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?$/
    ))
  ) {
    resolvedDate = resolveDayMonth(baseDate, Number(match[3]), match[2]!, match[4], match[1])
  } else if (
    (match = normalized.match(new RegExp(`^(this|next|last|nästa|förra) (${WEEKDAY_RE})$`)))
  ) {
    const qualifier =
      ({ nästa: 'next', förra: 'last' } as Record<string, string>)[match[1]!] ?? match[1]!
    resolvedDate = resolveWeekdayReference(
      baseDate,
      match[2]!,
      qualifier as 'this' | 'next' | 'last'
    )
  } else if ((match = normalized.match(new RegExp(`^i (${WEEKDAY_RE})s$`)))) {
    // "i måndags" = the most recent past Monday
    resolvedDate = resolveWeekdayReference(baseDate, match[1]!, 'last')
  } else if ((match = normalized.match(new RegExp(`^på (${WEEKDAY_RE})$`)))) {
    // "på måndag" = the coming Monday
    resolvedDate = resolveWeekdayReference(baseDate, match[1]!, 'next')
  } else if (WEEKDAY_INDEX[normalized] !== undefined) {
    resolvedDate = resolveBareWeekdayReference(baseDate, normalized)
  }

  if (!resolvedDate) {
    return {
      success: false as const,
      error_code: 'UNSUPPORTED_TEMPORAL_REFERENCE',
      error: `Unsupported temporal reference: "${reference}".`
    }
  }

  return {
    success: true as const,
    resolvedDate,
    resolvedDateString: formatDateUTC(resolvedDate, 'yyyy-MM-dd'),
    baseDate,
    baseDateString: formatDateUTC(baseDate, 'yyyy-MM-dd'),
    rangeEndDateString: rangeEnd ? formatDateUTC(rangeEnd, 'yyyy-MM-dd') : undefined,
    assumedTimeOfDay
  }
}

export function adjustCalendarDate(baseDateInput: string, amount: number) {
  const baseDate = parseCalendarDate(baseDateInput)
  if (!baseDate) {
    return {
      success: false as const,
      error_code: 'INVALID_BASE_DATE',
      error: `Invalid base_date: ${baseDateInput}. Expected YYYY-MM-DD and a real calendar day.`
    }
  }

  const resolvedDate = addDays(baseDate, amount)
  return {
    success: true as const,
    resolvedDate,
    resolvedDateString: formatDateUTC(resolvedDate, 'yyyy-MM-dd'),
    baseDate,
    baseDateString: formatDateUTC(baseDate, 'yyyy-MM-dd')
  }
}

/**
 * Build a UTC Date from a stored UTC-midnight date and a local HH:mm time.
 * This preserves the user's intended local clock time across timezones.
 */
export function buildZonedDateTimeFromUtcDate(
  date: Date,
  time: string | null | undefined,
  timezone: string,
  fallbackHour: number = 10,
  fallbackMinute: number = 0
): Date {
  let hour = fallbackHour
  let minute = fallbackMinute

  if (time && time.includes(':')) {
    const [h, m] = time.split(':').map(Number)
    if (typeof h === 'number' && Number.isFinite(h)) hour = h
    if (typeof m === 'number' && Number.isFinite(m)) minute = m
  }

  const dateStr = formatDateUTC(date, 'yyyy-MM-dd')
  const hh = String(hour).padStart(2, '0')
  const mm = String(minute).padStart(2, '0')
  const localDate = new Date(`${dateStr}T${hh}:${mm}:00`)

  try {
    return fromZonedTime(localDate, timezone)
  } catch (e) {
    return localDate
  }
}

/**
 * Get the user's current local date as a Date object set to UTC midnight.
 * This is useful for querying Prisma @db.Date columns.
 */
export function getUserLocalDate(timezone: string = 'UTC', date: Date = new Date()): Date {
  try {
    const dateStr = format(toZonedTime(date, timezone), 'yyyy-MM-dd')
    return new Date(`${dateStr}T00:00:00Z`)
  } catch (e) {
    // Fallback using provided date or now
    const d = date || new Date()
    return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()))
  }
}

/**
 * Convert a calendar date string (YYYY-MM-DD) to a UTC timestamp
 * representing the start of that day in the user's timezone.
 */
export function getStartOfLocalDateUTC(timezone: string, dateStr: string): Date {
  try {
    return fromZonedTime(`${dateStr}T00:00:00`, timezone)
  } catch (e) {
    return new Date(`${dateStr}T00:00:00Z`)
  }
}

/**
 * Convert a calendar date string (YYYY-MM-DD) to a UTC timestamp
 * representing the end of that day in the user's timezone.
 */
export function getEndOfLocalDateUTC(timezone: string, dateStr: string): Date {
  try {
    return fromZonedTime(`${dateStr}T23:59:59.999`, timezone)
  } catch (e) {
    return new Date(`${dateStr}T23:59:59.999Z`)
  }
}
