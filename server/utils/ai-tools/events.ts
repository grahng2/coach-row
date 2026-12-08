import { tool } from 'ai'
import { z } from 'zod/v3'
import { prisma } from '../db'
import type { AiSettings } from '../ai-user-settings'
import { createRaceEvent, deleteRaceEvent, updateRaceEvent, type EventInput } from '../event-writes'

const errorMessage = (e: any) => e?.message || e?.statusMessage || 'Failed'

const ymd = (d: Date) => d.toISOString().slice(0, 10)

// Events are date-only (stored as UTC midnight), like the events page.
const formatEvent = (e: any) => ({
  id: e.id,
  title: e.title,
  date: ymd(e.date),
  start_time: e.startTime ?? null,
  type: e.type ?? null,
  sub_type: e.subType ?? null,
  priority: e.priority ?? null,
  distance_km: e.distance ?? null,
  elevation_m: e.elevation ?? null,
  expected_duration_h: e.expectedDuration ?? null,
  location: e.location ?? null,
  city: e.city ?? null,
  country: e.country ?? null,
  is_virtual: e.isVirtual,
  website_url: e.websiteUrl ?? null,
  description: e.description ?? null,
  source: e.source ?? null,
  goals: (e.goals ?? []).map((g: any) => ({ id: g.id, title: g.title }))
})

const optionalFields = z
  .object({
    start_time: z.string().describe('Start time HH:mm'),
    type: z.string().describe('Sport, e.g. Rowing, Ride, Run'),
    sub_type: z.string().describe('e.g. Race, Regatta, Time trial'),
    priority: z.enum(['A', 'B', 'C']).describe('A = main race, B = important, C = training race'),
    distance: z.number().describe('Distance in km'),
    elevation: z.number().int().describe('Elevation gain in metres'),
    expected_duration: z.number().describe('Expected duration in hours'),
    location: z.string(),
    city: z.string(),
    country: z.string(),
    is_virtual: z.boolean(),
    website_url: z.string().url(),
    description: z.string().max(5000),
    goal_ids: z
      .array(z.string())
      .describe('IDs of existing goals to link (replaces links on update)')
  })
  .partial()

type ToolArgs = Record<string, unknown>

/** Tool args (snake_case) → event-writes input (camelCase); only fields that were given. */
const toInput = (a: ToolArgs): Partial<EventInput> => {
  const map: Record<string, keyof EventInput> = {
    title: 'title',
    date: 'date',
    start_time: 'startTime',
    type: 'type',
    sub_type: 'subType',
    priority: 'priority',
    distance: 'distance',
    elevation: 'elevation',
    expected_duration: 'expectedDuration',
    location: 'location',
    city: 'city',
    country: 'country',
    is_virtual: 'isVirtual',
    website_url: 'websiteUrl',
    description: 'description',
    goal_ids: 'goalIds'
  }
  return Object.fromEntries(
    Object.entries(a)
      .filter(([k, v]) => v !== undefined && map[k])
      .map(([k, v]) => [map[k], v])
  )
}

const loadEvent = (userId: string, id: string) =>
  prisma.event.findFirst({
    where: { id, userId },
    include: { goals: { select: { id: true, title: true } } }
  })

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD')

export const eventTools = (userId: string, _timezone: string, aiSettings: AiSettings) => ({
  get_events: tool({
    description:
      "List the athlete's races/events (title, date, priority A/B/C, sport, distance, location, linked goals), oldest first. Defaults to all events.",
    inputSchema: z.object({
      start_date: DATE.optional().describe('Only events on/after this date (YYYY-MM-DD)'),
      end_date: DATE.optional().describe('Only events on/before this date (YYYY-MM-DD)')
    }),
    execute: async ({ start_date, end_date }) => {
      const date =
        start_date || end_date
          ? {
              ...(start_date && { gte: new Date(`${start_date}T00:00:00Z`) }),
              ...(end_date && { lte: new Date(`${end_date}T23:59:59.999Z`) })
            }
          : undefined
      const events = await prisma.event.findMany({
        where: { userId, ...(date && { date }) },
        orderBy: { date: 'asc' },
        include: { goals: { select: { id: true, title: true } } }
      })
      return { count: events.length, events: events.map(formatEvent) }
    }
  }),

  create_event: tool({
    description:
      'Create a race/event for the athlete (shown on the Events page and synced to Intervals.icu if connected).',
    inputSchema: optionalFields.extend({
      title: z.string().min(1).max(500),
      date: DATE.describe('Event date YYYY-MM-DD')
    }),
    needsApproval: async () => aiSettings.aiRequireToolApproval,
    execute: async (args) => {
      try {
        const input = { isVirtual: false, isPublic: false, ...toInput(args) } as EventInput
        const event = await createRaceEvent(userId, input)
        return { success: true, event: formatEvent((await loadEvent(userId, event.id)) ?? event) }
      } catch (e) {
        return { error: errorMessage(e) }
      }
    }
  }),

  update_event: tool({
    description:
      "Update one of the athlete's races/events. Only pass fields to change. Use get_events to find the id.",
    inputSchema: optionalFields.extend({
      event_id: z.string(),
      title: z.string().min(1).max(500).optional(),
      date: DATE.optional().describe('YYYY-MM-DD')
    }),
    needsApproval: async () => aiSettings.aiRequireToolApproval,
    execute: async ({ event_id, ...args }) => {
      const input = toInput(args)
      if (!Object.keys(input).length) return { error: 'Nothing to update' }
      try {
        const event = await updateRaceEvent(userId, event_id, input)
        return { success: true, event: formatEvent((await loadEvent(userId, event.id)) ?? event) }
      } catch (e) {
        return { error: errorMessage(e) }
      }
    }
  }),

  delete_event: tool({
    description: "Permanently delete one of the athlete's races/events (also from Intervals.icu).",
    inputSchema: z.object({ event_id: z.string() }),
    needsApproval: async () => aiSettings.aiRequireToolApproval,
    execute: async ({ event_id }) => {
      try {
        await deleteRaceEvent(userId, event_id)
        return { success: true, deleted_event_id: event_id }
      } catch (e) {
        return { error: errorMessage(e) }
      }
    }
  })
})
