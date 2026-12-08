import { z } from 'zod'
import { defineEventHandler } from 'h3'
import { getServerSession } from '../../utils/session'
import { startDeduplication } from '../../utils/workout-ops'

defineRouteMeta({
  openAPI: {
    tags: ['Workouts'],
    summary: 'Deduplicate workouts',
    description: 'Triggers a background job to identify and merge duplicate workouts.',
    responses: {
      200: {
        description: 'Success',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                success: { type: 'boolean' },
                taskId: { type: 'string' }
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

  if (!session || !session.user?.email) {
    throw createError({ statusCode: 401, message: 'Unauthorized' })
  }

  const body = await readBody(event)
  const { dryRun, targetBestWorkoutIds } = body || {}
  const userId = (session.user as any).id || session.user.email
  return startDeduplication(userId, { dryRun, targetBestWorkoutIds })
})
