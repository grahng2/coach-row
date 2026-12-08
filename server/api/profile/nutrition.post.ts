import { requireAuth } from '../../utils/auth-guard'
import {
  invalidNutritionSettings,
  nutritionSettingsFields,
  updateNutritionSettings
} from '../../utils/nutrition-settings'

defineRouteMeta({
  openAPI: {
    tags: ['Profile'],
    summary: 'Update nutrition settings',
    description:
      'Upserts nutrition calibration settings. When tracking is on, recalculates fueling plans for today and the next 13 days.',
    security: [{ bearerAuth: [] }],
    responses: {
      200: { description: 'Updated nutrition settings' },
      400: { description: 'Invalid input' },
      401: { description: 'Unauthorized' }
    }
  }
})

// The settings form always sends the carb fields; the chat tool may send any subset.
const updateSchema = nutritionSettingsFields.required({
  currentCarbMax: true,
  ultimateCarbGoal: true
})

export default defineEventHandler(async (event) => {
  const user = await requireAuth(event, ['nutrition:write'])

  const result = updateSchema.safeParse(await readBody(event))
  if (!result.success) {
    throw invalidNutritionSettings(result.error.issues)
  }

  return { settings: await updateNutritionSettings(user.id, result.data) }
})
