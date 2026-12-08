import { requireAuth } from '../../../utils/auth-guard'
import { abandonTrainingPlan } from '../../../utils/plan-lifecycle'

export default defineEventHandler(async (event) => {
  const authUser = await requireAuth(event, ['plan:write'])
  const planId = getRouterParam(event, 'id')
  if (!planId) throw createError({ statusCode: 400, message: 'Plan ID required' })

  return abandonTrainingPlan(authUser.id, planId)
})
