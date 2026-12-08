import { createError } from 'h3'
import { z } from 'zod/v3'
import { prisma } from './db'
import { eventRepository } from './repositories/eventRepository'
import { syncEventToIntervals } from './intervals-sync'

/**
 * Event (race) create/update/delete shared by the events API routes and the chat event tools.
 * Errors are thrown as h3 errors (statusCode + message).
 */

export const eventSchema = z.object({
  title: z.string().min(1),
  description: z.string().optional(),
  date: z.string(),
  startTime: z.string().optional(),
  type: z.string().optional(),
  subType: z.string().optional(),
  priority: z.enum(['A', 'B', 'C']).or(z.literal('')).nullable().optional(),
  isVirtual: z.boolean().default(false),
  isPublic: z.boolean().default(false),
  country: z.string().optional(),
  city: z.string().optional(),
  location: z.string().optional(),
  websiteUrl: z.string().url().optional().or(z.literal('')),
  distance: z.number().nullable().optional(),
  elevation: z.number().nullable().optional(),
  expectedDuration: z.number().nullable().optional(),
  terrain: z.string().optional(),
  goalIds: z.array(z.string()).optional()
})

export type EventInput = z.infer<typeof eventSchema>

const parseDate = (date: string) => {
  const d = new Date(date)
  if (Number.isNaN(d.getTime())) throw createError({ statusCode: 400, message: 'Invalid date' })
  return d
}

async function assertOwnGoals(userId: string, goalIds?: string[]) {
  if (!goalIds?.length) return
  const owned = await prisma.goal.count({ where: { id: { in: goalIds }, userId } })
  if (owned !== new Set(goalIds).size)
    throw createError({ statusCode: 404, message: 'Goal not found' })
}

async function requireOwnEvent(userId: string, id: string) {
  const existing = await prisma.event.findFirst({ where: { id, userId } })
  if (!existing) throw createError({ statusCode: 404, message: 'Event not found' })
  return existing
}

const hasIntervals = (userId: string) =>
  prisma.integration.findFirst({ where: { userId, provider: 'intervals' } })

export async function createRaceEvent(userId: string, data: EventInput) {
  await assertOwnGoals(userId, data.goalIds)
  const integration = await hasIntervals(userId)

  const newEvent = await eventRepository.create(userId, {
    ...data,
    priority: data.priority || null,
    date: parseDate(data.date),
    syncStatus: integration ? 'PENDING' : 'LOCAL_ONLY'
  })

  if (!integration) return newEvent
  const syncResult = await syncEventToIntervals('CREATE', newEvent, userId)
  if (syncResult.synced && syncResult.result?.id) {
    return eventRepository.update(newEvent.id, userId, {
      externalId: String(syncResult.result.id),
      source: 'intervals',
      syncStatus: 'SYNCED'
    })
  }
  return newEvent
}

/** Partial update: only fields present in `data` change. */
export async function updateRaceEvent(userId: string, id: string, data: Partial<EventInput>) {
  await requireOwnEvent(userId, id)
  await assertOwnGoals(userId, data.goalIds)
  const integration = await hasIntervals(userId)

  const { date, priority, ...rest } = data
  const updated = await eventRepository.update(id, userId, {
    ...rest,
    ...(date !== undefined && { date: parseDate(date) }),
    ...(priority !== undefined && { priority: priority || null }),
    syncStatus: integration ? 'PENDING' : 'LOCAL_ONLY'
  })

  if (integration && updated.externalId && updated.source === 'intervals') {
    const syncResult = await syncEventToIntervals('UPDATE', updated, userId)
    if (syncResult.synced) return eventRepository.update(id, userId, { syncStatus: 'SYNCED' })
  }
  return updated
}

export async function deleteRaceEvent(userId: string, id: string) {
  const existing = await requireOwnEvent(userId, id)
  if (existing.externalId && existing.source === 'intervals') {
    await syncEventToIntervals('DELETE', existing, userId)
  }
  await eventRepository.delete(id, userId)
}
