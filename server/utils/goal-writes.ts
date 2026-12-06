import { createError } from 'h3'
import { z as zv3 } from 'zod/v3'
import { z } from 'zod'
import { prisma } from './db'
import { getUserTimezone } from './date'
import { computeRowingGoalValue } from './services/rowingGoalService'
import { getRowingGoalMetric } from '../../shared/rowing'

/**
 * Goal create/update/delete shared by the goals API routes and the chat goal tools.
 * Errors are thrown as h3 errors (statusCode + message).
 */

export const createGoalSchema = zv3.object({
  type: zv3.enum(['BODY_COMPOSITION', 'EVENT', 'PERFORMANCE', 'CONSISTENCY']),
  title: zv3.string(),
  description: zv3.string().optional(),
  targetDate: zv3.string().optional(), // ISO string
  eventDate: zv3.string().optional(),
  eventType: zv3.string().optional(),
  metric: zv3.string().max(100).optional(),
  targetValue: zv3.number().positive().optional(),
  startValue: zv3.number().nonnegative().optional(),
  currentValue: zv3.number().nonnegative().optional(),
  priority: zv3.enum(['LOW', 'MEDIUM', 'HIGH']).default('MEDIUM'),
  aiContext: zv3.string().optional(),
  distance: zv3.number().optional(),
  elevation: zv3.number().optional(),
  duration: zv3.number().optional(),
  terrain: zv3.string().optional(),
  phase: zv3.string().optional(),
  eventIds: zv3.array(zv3.string()).optional(), // Multiple events
  eventId: zv3.string().optional(), // Single event (backward compat)
  eventData: zv3
    .object({
      externalId: zv3.string().optional(),
      source: zv3.string().optional(),
      title: zv3.string(),
      date: zv3.string(),
      type: zv3.string().optional(),
      subType: zv3.string().optional(),
      distance: zv3.number().optional(),
      elevation: zv3.number().optional(),
      expectedDuration: zv3.number().optional(),
      terrain: zv3.string().optional()
    })
    .optional()
})

// Empty form fields arrive as '' — treat them as cleared.
const num = (schema: z.ZodNumber) =>
  z.preprocess((v) => (v === '' ? null : v), schema.nullable().optional())
const str = z.string().max(5000).nullable().optional()
const date = z.string().nullable().optional()

// Unknown keys are stripped so arbitrary columns (userId, createdAt, ...) can't be written.
export const updateGoalSchema = z.object({
  type: z.enum(['BODY_COMPOSITION', 'EVENT', 'PERFORMANCE', 'CONSISTENCY']).optional(),
  title: z.string().min(1).max(500).optional(),
  description: str,
  status: z.enum(['ACTIVE', 'COMPLETED', 'ARCHIVED']).optional(),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH']).optional(),
  metric: z.string().max(100).nullable().optional(),
  targetValue: num(z.number().positive()),
  startValue: num(z.number().nonnegative()),
  currentValue: num(z.number().nonnegative()),
  targetDate: date,
  eventDate: date,
  eventType: str,
  aiContext: str,
  distance: num(z.number()),
  elevation: num(z.number().int()),
  duration: num(z.number()),
  terrain: str,
  phase: str,
  eventId: z.string().nullable().optional(),
  eventIds: z.array(z.string()).nullable().optional(),
  eventData: z.record(z.string(), z.any()).nullable().optional()
})

/** Prevent IDOR: only the caller's events may be linked to their goal. */
async function assertOwnedEvents(userId: string, ids: string[]) {
  const unique = [...new Set(ids)]
  if (!unique.length) return
  const owned = await prisma.event.findMany({
    where: { id: { in: unique }, userId },
    select: { id: true }
  })
  if (owned.length !== unique.length) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Not authorized to link one or more events',
      message: 'Not authorized to link one or more events'
    })
  }
}

function eventFields(d: Record<string, any>) {
  return {
    title: d.title,
    date: new Date(d.date),
    type: d.type,
    subType: d.subType,
    distance: d.distance,
    elevation: d.elevation,
    expectedDuration: d.expectedDuration,
    terrain: d.terrain
  }
}

/** Upserts by (source, externalId) when given; else null so the caller decides. */
async function upsertExternalEvent(userId: string, d: Record<string, any>) {
  const { externalId, source } = d
  if (!externalId || !source) return null
  const fields = eventFields(d)
  return prisma.event.upsert({
    where: { userId_source_externalId: { userId, source, externalId } },
    update: fields,
    create: { userId, externalId, source, ...fields }
  })
}

/** Parses + creates a goal. Throws 400 on invalid input. */
export async function createGoal(userId: string, body: unknown) {
  const result = createGoalSchema.safeParse(body)
  if (!result.success) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Invalid input',
      message: 'Invalid input',
      data: result.error.issues
    })
  }
  const data = result.data

  // Consistency Check: Event driven goals must have at least one event
  const hasEventIds = (data.eventIds && data.eventIds.length > 0) || !!data.eventId
  if (data.type === 'EVENT' && !hasEventIds && !data.eventData) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Event driven goals must have at least one event attached.',
      message: 'Event driven goals must have at least one event attached.'
    })
  }

  const eventsToConnect: { id: string }[] = (data.eventIds ?? []).map((id) => ({ id }))
  if (data.eventId && !eventsToConnect.some((e) => e.id === data.eventId)) {
    eventsToConnect.push({ id: data.eventId })
  }
  await assertOwnedEvents(
    userId,
    eventsToConnect.map((e) => e.id)
  )

  if (data.eventData) {
    const eventRecord =
      (await upsertExternalEvent(userId, data.eventData)) ??
      (await prisma.event.create({ data: { userId, ...eventFields(data.eventData) } }))
    if (!eventsToConnect.some((e) => e.id === eventRecord.id)) {
      eventsToConnect.push({ id: eventRecord.id })
    }
  }

  // Determine targetDate if not set (use latest event date)
  let finalTargetDate = data.targetDate ? new Date(data.targetDate) : null
  if (!finalTargetDate && eventsToConnect.length > 0) {
    const linkedEvents = await prisma.event.findMany({
      where: { id: { in: eventsToConnect.map((e) => e.id) } },
      select: { date: true }
    })
    if (linkedEvents.length > 0 && linkedEvents[0]) {
      finalTargetDate = linkedEvents.reduce(
        (max, e) => (e.date > max ? e.date : max),
        linkedEvents[0].date
      )
    }
  }

  // We strictly avoid duplicating event data for EVENT goals
  const isEventGoal = data.type === 'EVENT'

  // Rowing catalogue metrics: start from (and track) the athlete's current value.
  let startValue = data.startValue
  let currentValue = data.currentValue || data.startValue
  if (data.metric && getRowingGoalMetric(data.metric)) {
    const now = new Date()
    const value = await computeRowingGoalValue(
      userId,
      data.metric,
      now,
      await getUserTimezone(userId),
      now
    )
    if (value !== null) {
      // Volume metrics reset each period (or count from creation): a start value would skew progress.
      if (!getRowingGoalMetric(data.metric)?.period) startValue ??= value
      currentValue = value
    }
  }

  return prisma.goal.create({
    data: {
      userId,
      type: data.type,
      title: data.title,
      description: data.description,
      targetDate: finalTargetDate,

      // For EVENT goals, we do NOT set these redundant fields
      eventDate: isEventGoal ? null : data.eventDate ? new Date(data.eventDate) : null,
      eventType: isEventGoal ? null : data.eventType || null,
      distance: isEventGoal ? null : data.distance || null,
      elevation: isEventGoal ? null : data.elevation || null,
      duration: isEventGoal ? null : data.duration || null,
      terrain: isEventGoal ? null : data.terrain || null,

      metric: data.metric,
      targetValue: data.targetValue,
      startValue,
      currentValue,
      priority: data.priority,
      aiContext: data.aiContext || `Goal: ${data.title}. Type: ${data.type}.`,
      phase: data.phase,

      events: eventsToConnect.length > 0 ? { connect: eventsToConnect } : undefined
    }
  })
}

/** The user's goal, or a 404/403 error. */
async function findOwnedGoal(userId: string, id: string) {
  const goal = await prisma.goal.findUnique({ where: { id }, include: { events: true } })
  if (!goal) throw createError({ statusCode: 404, message: 'Goal not found' })
  if (goal.userId !== userId) {
    throw createError({ statusCode: 403, message: 'Not authorized to edit this goal' })
  }
  return goal
}

/** Ownership check, parse + update. Throws 404/403/400. */
export async function updateGoal(userId: string, id: string, body: unknown) {
  const existingGoal = await findOwnedGoal(userId, id)

  const parsed = updateGoalSchema.safeParse(body)
  if (!parsed.success) {
    throw createError({ statusCode: 400, message: 'Invalid input', data: parsed.error.issues })
  }

  const { eventData, eventId, eventIds, ...goalData } = parsed.data as any
  const data: any = { ...goalData }

  const requestedEventIds: string[] | null =
    eventIds && Array.isArray(eventIds) ? eventIds : eventId ? [eventId] : null
  if (requestedEventIds) {
    await assertOwnedEvents(userId, requestedEventIds)
    data.events = { set: requestedEventIds.map((id) => ({ id })) }
  }

  if (eventData) {
    const external = await upsertExternalEvent(userId, eventData)
    if (external) {
      data.events = { connect: { id: external.id } }
    } else if (eventData.title && eventData.date) {
      const existingEvent = existingGoal.events[0]
      if (existingEvent) {
        await prisma.event.update({
          where: { id: existingEvent.id },
          data: eventFields(eventData)
        })
      } else {
        const eventRecord = await prisma.event.create({
          data: { userId, ...eventFields(eventData) }
        })
        data.events = { connect: { id: eventRecord.id } }
      }
    }
  }

  if (data.targetDate && typeof data.targetDate === 'string') {
    data.targetDate = new Date(data.targetDate)
  }
  if (data.eventDate && typeof data.eventDate === 'string') {
    data.eventDate = new Date(data.eventDate)
  }
  data.updatedAt = new Date()

  return prisma.goal.update({ where: { id }, data })
}

/** Deletes the user's goal; 404 when missing or not theirs. */
export async function deleteGoal(userId: string, id: string) {
  const goal = await prisma.goal.findUnique({ where: { id }, select: { userId: true } })
  if (!goal || goal.userId !== userId) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Goal not found',
      message: 'Goal not found'
    })
  }
  await prisma.goal.delete({ where: { id } })
}
