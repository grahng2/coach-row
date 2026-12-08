import { requireAuth } from '../../utils/auth-guard'
import { createRaceEvent, eventSchema } from '../../utils/event-writes'

defineRouteMeta({
  openAPI: {
    tags: ['Events'],
    summary: 'Create a new racing event',
    description: 'Creates an event for the authenticated user (session or Bearer with goal:write).',
    requestBody: {
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['title', 'date'],
            properties: {
              title: { type: 'string' },
              date: { type: 'string', format: 'date-time' },
              priority: { type: 'string', enum: ['A', 'B', 'C'] },
              isVirtual: { type: 'boolean' },
              isPublic: { type: 'boolean' }
            }
          }
        }
      }
    }
  }
})

export default defineEventHandler(async (event) => {
  const user = await requireAuth(event, ['goal:write'])

  const body = await readBody(event)
  const result = eventSchema.safeParse(body)

  if (!result.success) {
    throw createError({ statusCode: 400, message: 'Invalid input', data: result.error.issues })
  }

  try {
    return { success: true, event: await createRaceEvent(user.id, result.data) }
  } catch (error: any) {
    throw createError({ statusCode: error.statusCode || 500, message: error.message })
  }
})
