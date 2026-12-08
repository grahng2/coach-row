import { getServerSession } from '../../../utils/session'
import { unlinkWorkoutFromPlanned } from '../../../utils/workout-link'

defineRouteMeta({
  openAPI: {
    tags: ['Workouts'],
    summary: 'Unlink workout from planned workout',
    description:
      'Removes the link between a completed workout and a planned workout, marking the planned workout as pending.',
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
      401: { description: 'Unauthorized' },
      404: { description: 'Workout not found' }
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

  try {
    await unlinkWorkoutFromPlanned(userId, workoutId)
    return { success: true }
  } catch (error: any) {
    if (error?.statusCode) throw error
    console.error('Error unlinking workouts:', error)
    throw createError({ statusCode: 500, message: 'Failed to unlink workouts' })
  }
})
