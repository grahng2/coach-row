import { requireAuth } from '../../../../utils/auth-guard'
import { detectSportSettingsFromWorkouts } from '../../../../utils/profile-extras'

export default defineEventHandler(async (event) => {
  const user = await requireAuth(event, ['profile:write'])

  const sportSettingId = getRouterParam(event, 'id')
  if (!sportSettingId) {
    throw createError({ statusCode: 400, statusMessage: 'Sport setting ID is required' })
  }

  return detectSportSettingsFromWorkouts(
    user.id,
    sportSettingId,
    Number(getQuery(event).lookbackDays)
  )
})
