import { z } from 'zod/v3'
import { requireAuth } from '../../../../utils/auth-guard'
import { requireCoachAccessToAthlete } from '../../../../utils/coaching-auth'
import { applyLibraryPlan } from '../../../../utils/plan-lifecycle'

const applyPlanSchema = z.object({
  startDate: z.string(),
  athleteId: z.string().optional(),
  replaceFutureWorkouts: z.boolean().optional()
})

export default defineEventHandler(async (event) => {
  const coach = await requireAuth(event, ['coaching:write'])

  const planId = getRouterParam(event, 'id')
  if (!planId) {
    throw createError({ statusCode: 400, message: 'Plan ID is required.' })
  }

  const body = applyPlanSchema.parse(await readBody(event))
  const targetUserId = body.athleteId || coach.id

  if (targetUserId !== coach.id) {
    await requireCoachAccessToAthlete(event, targetUserId, ['coaching:write'])
  }

  return applyLibraryPlan(coach.id, planId, {
    startDate: body.startDate,
    targetUserId,
    replaceFutureWorkouts: body.replaceFutureWorkouts
  })
})
