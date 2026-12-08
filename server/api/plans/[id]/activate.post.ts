import { requireAuth } from '../../../utils/auth-guard'
import { activateTrainingPlan } from '../../../utils/plan-lifecycle'

export default defineEventHandler(async (event) => {
  const authUser = await requireAuth(event, ['plan:write'])
  const planId = getRouterParam(event, 'id')
  if (!planId) throw createError({ statusCode: 400, message: 'Plan ID required' })

  const body = await readBody(event).catch(() => ({}))
  return activateTrainingPlan(authUser.id, planId, {
    startDate: body?.startDate,
    anchorWorkoutIds: body?.anchorWorkoutIds
  })
})
