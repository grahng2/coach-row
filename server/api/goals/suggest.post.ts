import { getServerSession } from '../../utils/session'
import { startGoalSuggestions } from '../../utils/profile-extras'

defineRouteMeta({
  openAPI: {
    tags: ['Goals'],
    summary: 'Suggest goals',
    description: 'Triggers AI generation of personalized goal suggestions.',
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

  return startGoalSuggestions((session.user as any).id)
})
