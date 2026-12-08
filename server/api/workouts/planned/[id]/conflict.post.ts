import { getServerSession } from '../../../../utils/session'
import {
  resolvePlannedWorkoutConflict,
  type ConflictResolution
} from '../../../../utils/planned-workout-status'

/** Resolves a persisted Intervals/local structure conflict without discarding audit data. */
export default defineEventHandler(async (event) => {
  const session = await getServerSession(event)
  if (!session?.user?.id) throw createError({ statusCode: 401, message: 'Unauthorized' })
  const id = getRouterParam(event, 'id')
  if (!id) throw createError({ statusCode: 400, message: 'Workout ID is required' })
  const body = await readBody<{ resolution?: ConflictResolution }>(event)
  return resolvePlannedWorkoutConflict(session.user.id, id, body?.resolution as ConflictResolution)
})
