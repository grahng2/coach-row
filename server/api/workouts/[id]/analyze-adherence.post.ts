import { getServerSession } from '../../../utils/session'
import { startAdherenceAnalysis } from '../../../utils/workout-ops'

export default defineEventHandler(async (event) => {
  const session = await getServerSession(event)

  if (!session?.user) {
    throw createError({ statusCode: 401, message: 'Unauthorized' })
  }

  const workoutId = getRouterParam(event, 'id')
  if (!workoutId) {
    throw createError({ statusCode: 400, message: 'Workout ID is required' })
  }

  return startAdherenceAnalysis((session.user as any).id, workoutId)
})
