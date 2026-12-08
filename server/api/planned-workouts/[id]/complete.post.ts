import { requireAuth } from '../../../utils/auth-guard'
import { completePlannedWorkout } from '../../../utils/planned-workout-status'

defineRouteMeta({
  openAPI: {
    tags: ['Planned Workouts'],
    summary: 'Complete planned workout',
    description:
      'Marks a planned workout as completed, optionally linking it to an actual workout. Bearer `workout:write`.',
    security: [{ bearerAuth: [] }],
    inputSchema: [
      {
        name: 'id',
        in: 'path',
        required: true,
        schema: { type: 'string' }
      }
    ],
    requestBody: {
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              workoutId: { type: 'string', nullable: true }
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
                plannedWorkout: { type: 'object' },
                workout: { type: 'object', nullable: true }
              }
            }
          }
        }
      },
      400: { description: 'Invalid input' },
      401: { description: 'Unauthorized' },
      404: { description: 'Workout not found' }
    }
  }
})

export default defineEventHandler(async (event) => {
  const user = await requireAuth(event, ['workout:write'])
  const userId = user.id
  const plannedWorkoutId = event.context.params?.id
  let body: Record<string, any>
  try {
    body = (await readBody(event)) || {}
  } catch {
    throw createError({
      statusCode: 400,
      message: 'Invalid request body'
    })
  }

  if (!plannedWorkoutId) {
    throw createError({
      statusCode: 400,
      message: 'Planned workout ID is required'
    })
  }

  try {
    const result = await completePlannedWorkout(userId, plannedWorkoutId, body.workoutId)
    return { success: true, ...result }
  } catch (error: any) {
    if (error.statusCode) {
      throw error
    }
    console.error('Error marking planned workout complete:', error)
    throw createError({
      statusCode: 500,
      message: error.message || 'Failed to mark planned workout complete'
    })
  }
})
