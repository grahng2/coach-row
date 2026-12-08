import { requireAuth } from '../../../utils/auth-guard'
import { startWorkoutAnalysis } from '../../../utils/workout-ops'
import { assertQuotaAllowed } from '../../../utils/quotas/http'

defineRouteMeta({
  openAPI: {
    tags: ['Workouts'],
    summary: 'Analyze workout',
    description: 'Triggers AI analysis for a specific workout.',
    inputSchema: [
      {
        name: 'id',
        in: 'path',
        required: true,
        schema: { type: 'string' }
      }
    ],
    responses: {
      200: {
        description: 'Success',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                success: { type: 'boolean' },
                workoutId: { type: 'string' },
                jobId: { type: 'string' },
                status: { type: 'string' },
                message: { type: 'string' }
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
  const user = await requireAuth(event, ['workout:write'])

  const id = getRouterParam(event, 'id')
  if (!id) {
    throw createError({ statusCode: 400, message: 'Workout ID is required' })
  }

  await assertQuotaAllowed(user.id, 'workout_analysis', undefined, event)
  return startWorkoutAnalysis(user.id, id)
})
