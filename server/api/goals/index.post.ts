import { requireAuth } from '../../utils/auth-guard'
import { createGoal } from '../../utils/goal-writes'

defineRouteMeta({
  // ... (omitting openAPI for brevity)
  openAPI: {
    tags: ['Goals'],
    summary: 'Create goal',
    description: 'Creates a new goal for the authenticated user.',
    requestBody: {
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['type', 'title'],
            properties: {
              type: {
                type: 'string',
                enum: ['BODY_COMPOSITION', 'EVENT', 'PERFORMANCE', 'CONSISTENCY']
              },
              title: { type: 'string' },
              description: { type: 'string' },
              targetDate: { type: 'string', format: 'date-time' },
              eventDate: { type: 'string', format: 'date-time' },
              eventType: { type: 'string' },
              metric: { type: 'string' },
              targetValue: { type: 'number' },
              startValue: { type: 'number' },
              currentValue: { type: 'number' },
              priority: { type: 'string', enum: ['LOW', 'MEDIUM', 'HIGH'], default: 'MEDIUM' },
              aiContext: { type: 'string' },
              distance: { type: 'number' },
              elevation: { type: 'number' },
              duration: { type: 'number' },
              terrain: { type: 'string' },
              phase: { type: 'string' }
            }
          }
        }
      }
    },
    responses: {
      200: {
        description: 'Success',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                success: { type: 'boolean' },
                goal: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    title: { type: 'string' }
                  }
                }
              }
            }
          }
        }
      },
      400: { description: 'Invalid input' },
      401: { description: 'Unauthorized' }
    }
  }
})

export default defineEventHandler(async (event) => {
  const user = await requireAuth(event, ['goal:write'])

  try {
    const goal = await createGoal(user.id, await readBody(event))
    return { success: true, goal: { id: goal.id, title: goal.title } }
  } catch (error: any) {
    console.error('Error creating goal:', error)
    throw createError({
      statusCode: error.statusCode || 500,
      statusMessage: error.statusMessage || 'Internal Server Error',
      data: error.data
    })
  }
})
