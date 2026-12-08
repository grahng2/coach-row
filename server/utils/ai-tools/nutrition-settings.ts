import { tool } from 'ai'
import { z } from 'zod/v3'
import type { AiSettings } from '../ai-user-settings'
import { getUserLocalDate } from '../date'
import {
  getNutritionSettingsView,
  nutritionSettingsFields,
  updateNutritionNotes,
  updateNutritionSettings
} from '../nutrition-settings'

export const toSnake = (k: string) => k.replace(/[A-Z]|\d+/g, (m) => `_${m.toLowerCase()}`)
export const toCamel = (k: string) => k.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase())

const HINTS: Record<string, string> = {
  nutritionTrackingEnabled: 'Turn nutrition tracking (meal logging, fueling plans) on/off',
  bmr: 'Basal metabolic rate, kcal/day',
  baseCaloriesMode:
    'AUTO (BMR × activity) or MANUAL_NON_EXERCISE (needs non_exercise_base_calories)',
  nonExerciseBaseCalories: 'kcal/day excluding training; null clears',
  currentCarbMax: 'Carbs per hour the gut tolerates today (g/h)',
  ultimateCarbGoal: 'Target gut-training carbs per hour (g/h)',
  baseProteinPerKg: 'Protein g/kg/day',
  baseFatPerKg: 'Fat g/kg/day',
  sweatRate: 'Litres per hour',
  sodiumTarget: 'mg sodium per litre of fluid',
  quickAddVolumes: 'Exactly 3 water quick-add volumes in ml',
  goalProfile: 'Weight goal',
  targetAdjustmentPercent: 'Calorie adjustment %, e.g. -10 for a deficit',
  mealPattern: 'Meals with times HH:mm',
  fuelState1Trigger:
    'Intensity factor (0–1) where fuel state 2 starts; fuel-state ranges are carbs g/kg'
}

// Same fields/limits as the settings page, in snake_case.
const inputSchema = z.object(
  Object.fromEntries(
    Object.entries(nutritionSettingsFields.shape).map(([k, s]) => [
      toSnake(k),
      HINTS[k] ? s.describe(HINTS[k]) : s
    ])
  )
) as z.ZodObject<Record<string, z.ZodTypeAny>>

const errorMessage = (e: any) => {
  const issues = Array.isArray(e?.data)
    ? e.data.map((i: any) => `${i.path?.join('.')}: ${i.message}`)
    : []
  return [e?.message || e?.statusMessage || 'Failed', ...issues].join(' — ')
}

/** Works whether or not nutrition tracking is on, so the athlete can turn it on from chat. */
export const nutritionSettingsTools = (userId: string, timezone: string, settings: AiSettings) => ({
  get_nutrition_settings: tool({
    description:
      "Get the athlete's nutrition settings: whether nutrition tracking is on, BMR/activity level, calorie mode, macros per kg, gut-training carbs/h, hydration, fueling windows and fuel states, weight goal, meal pattern, diet/allergies/supplements.",
    inputSchema: z.object({}),
    execute: async () => {
      try {
        const {
          id,
          userId: _u,
          createdAt,
          ...rest
        } = (await getNutritionSettingsView(userId)) as any
        return { settings: rest }
      } catch (e) {
        return { error: errorMessage(e) }
      }
    }
  }),

  update_nutrition_settings: tool({
    description:
      "Change the athlete's nutrition settings, including turning nutrition tracking on/off. Only pass fields to change. Recalculates the next 14 days' fueling plans when tracking is on.",
    inputSchema,
    needsApproval: async () => settings.aiRequireToolApproval,
    execute: async (args) => {
      const data = Object.fromEntries(
        Object.entries(args)
          .filter(([, v]) => v !== undefined)
          .map(([k, v]) => [toCamel(k), v])
      )
      if (Object.keys(data).length === 0) return { error: 'No settings to change were given.' }
      try {
        const saved = await updateNutritionSettings(userId, data)
        return { success: true, changed: Object.keys(data).map(toSnake), settings: saved }
      } catch (e) {
        return { error: errorMessage(e) }
      }
    }
  }),

  update_nutrition_notes: tool({
    description:
      "Set the athlete's nutrition notes for a day (free text shown on that day's nutrition page). Replaces existing notes; pass null to clear.",
    inputSchema: z.object({
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe(`Day YYYY-MM-DD (default: today in ${timezone})`),
      notes: z.string().max(5000).nullable()
    }),
    needsApproval: async () => settings.aiRequireToolApproval,
    execute: async ({ date, notes }) => {
      const day = date ?? getUserLocalDate(timezone).toISOString().slice(0, 10)
      try {
        const n = await updateNutritionNotes(userId, day, notes)
        return { success: true, date: day, notes: n.notes }
      } catch (e) {
        return { error: errorMessage(e) }
      }
    }
  })
})
