import { getServerSession } from '../../../utils/session'
import { linkWorkoutToPlanned } from '../../../utils/workout-link'

defineRouteMeta({
  openAPI: {
    tags: ['Workouts'],
    summary: 'Link workout to planned workout',
    description:
      'Links an existing completed workout to a planned workout, marking the planned workout as completed.',
    requestBody: {
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['plannedWorkoutId'],
            properties: {
              plannedWorkoutId: { type: 'string' }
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
                success: { type: 'boolean' }
              }
            }
          }
        }
      },
      400: { description: 'Invalid input' },
      401: { description: 'Unauthorized' },
      404: { description: 'Workout or planned workout not found' }
    }
  }
})

export default defineEventHandler(async (event) => {
  const session = await getServerSession(event)
  if (!session?.user) {
    throw createError({ statusCode: 401, message: 'Unauthorized' })
  }

  const userId = (session.user as any).id
  const workoutId = getRouterParam(event, 'id')
  if (!workoutId) {
    throw createError({ statusCode: 400, message: 'Workout ID is required' })
  }

  const { plannedWorkoutId } = await readBody(event)
  if (!plannedWorkoutId) {
    throw createError({ statusCode: 400, message: 'Planned workout ID is required' })
  }

  try {
    await linkWorkoutToPlanned(userId, workoutId, plannedWorkoutId)
    return { success: true }
  } catch (error: any) {
    if (error?.statusCode) throw error
    console.error('Error linking workouts:', error)
    throw createError({ statusCode: 500, message: 'Failed to link workouts' })
  }
})
