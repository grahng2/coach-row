import { getServerSession } from '../../utils/session'
import { startGoalReview } from '../../utils/profile-extras'

defineRouteMeta({
  openAPI: {
    tags: ['Goals'],
    summary: 'Review goals',
    description: 'Triggers an AI review of all active goals.',
    responses: {
      200: {
        description: 'Success',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                success: { type: 'boolean' },
                jobId: { type: 'string' },
                message: { type: 'string' }
              }
            }
          }
        }
      },
      400: { description: 'No active goals' },
      401: { description: 'Unauthorized' }
    }
  }
})

export default defineEventHandler(async (event) => {
  const session = await getServerSession(event)

  if (!session?.user) {
    throw createError({
      statusCode: 401,
      message: 'Unauthorized'
    })
  }

  return startGoalReview((session.user as any).id)
})
