import { requireAuth } from '../../utils/auth-guard'
import { startTodayRecommendation } from '../../utils/profile-extras'

defineRouteMeta({
  openAPI: {
    tags: ['Recommendations'],
    summary: 'Generate recommendation',
    description: 'Triggers AI generation of a daily activity recommendation.',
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
                recommendationId: { type: 'string' },
                message: { type: 'string' }
              }
            }
          }
        }
      },
      401: { description: 'Unauthorized' }
    }
  }
})

export default defineEventHandler(async (event) => {
  try {
    // Same scope as accept — generate is a companion write under recommendation:read.
    const user = await requireAuth(event, ['recommendation:read'])
    const body = await readBody(event)
    return await startTodayRecommendation(user.id, body?.userFeedback)
  } catch (error: any) {
    console.error('Error in /api/recommendations/today:', error)

    if (error?.name === 'PrismaClientValidationError') {
      throw createError({
        statusCode: 500,
        message: 'Failed to create recommendation record. Please try again.'
      })
    }

    throw error
  }
})
