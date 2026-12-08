import { getServerSession } from '../../utils/session'
import { deleteTrainingPlan } from '../../utils/plan-lifecycle'

export default defineEventHandler(async (event) => {
  const session = await getServerSession(event)
  if (!session?.user) {
    throw createError({ statusCode: 401, message: 'Unauthorized' })
  }

  const id = getRouterParam(event, 'id')
  if (!id) throw createError({ statusCode: 400, message: 'Plan ID required' })

  return deleteTrainingPlan((session.user as any).id, id)
})
