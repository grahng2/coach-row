import { getServerSession } from '../../../utils/session'
import { promoteWorkout } from '../../../utils/workout-ops'

defineRouteMeta({
  openAPI: {
    tags: ['Workouts'],
    summary: 'Promote workout',
    description:
      'Promotes a duplicate workout to be the primary version, swapping roles with the current primary.',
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
      400: { description: 'Workout is not a duplicate' },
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

  const id = getRouterParam(event, 'id')
  if (!id) {
    throw createError({ statusCode: 400, message: 'Workout ID is required' })
  }

  await promoteWorkout((session.user as any).id, id)
  return { success: true }
})
