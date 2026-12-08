import { createError } from 'h3'
import { z } from 'zod/v3'
import { prisma } from './db'
import { nutritionSettingsRepository } from './repositories/nutritionSettingsRepository'
import { nutritionRepository } from './repositories/nutritionRepository'
import { metabolicService } from './services/metabolicService'
import { getUserLocalDate, getUserTimezone } from './date'
import { isNutritionTrackingEnabled } from './nutrition/feature'
import { getUserNutritionSettings } from './nutrition/settings'
import {
  validateFuelStates,
  validateMealPattern,
  type SettingsIssue
} from './nutrition/settings-validation'

/**
 * Nutrition settings + day-notes writes shared by the API routes and the chat tools.
 * Errors are thrown as h3 errors (statusCode + message, issues in `data`).
 */

const SETTINGS_RECALC_DAYS = 14

/** Every field is optional; the settings form route additionally requires the carb fields. */
export const nutritionSettingsFields = z.object({
  nutritionTrackingEnabled: z.boolean().optional(),
  bmr: z.number().min(500).max(5000).optional(),
  activityLevel: z
    .enum([
      'SEDENTARY',
      'LIGHTLY_ACTIVE',
      'ACTIVE',
      'MODERATELY_ACTIVE',
      'VERY_ACTIVE',
      'EXTRA_ACTIVE'
    ])
    .optional(),
  baseCaloriesMode: z.enum(['AUTO', 'MANUAL_NON_EXERCISE']).optional(),
  nonExerciseBaseCalories: z.number().min(800).max(6000).optional().nullable(),
  currentCarbMax: z.number().min(0).max(150).optional(),
  ultimateCarbGoal: z.number().min(0).max(150).optional(),
  baseProteinPerKg: z.number().min(0.5).max(3.0).optional(),
  baseFatPerKg: z.number().min(0.2).max(2.5).optional(),
  sweatRate: z.number().min(0).max(5).optional(),
  sodiumTarget: z.number().min(0).max(2000).optional(),
  quickAddVolumes: z.array(z.number().int().min(50).max(2000)).length(3).optional(),
  preWorkoutWindow: z.number().min(0).max(240).optional(),
  postWorkoutWindow: z.number().min(0).max(240).optional(),
  carbsPerHourLow: z.number().min(0).max(120).optional(),
  carbsPerHourMedium: z.number().min(0).max(120).optional(),
  carbsPerHourHigh: z.number().min(0).max(150).optional(),
  carbScalingFactor: z.number().min(0.5).max(2.0).optional(),
  fuelingSensitivity: z.number().min(0.5).max(1.5).optional(),
  fuelState1Trigger: z.number().min(0).max(1.0).optional(),
  fuelState1Min: z.number().min(0).max(20).optional(),
  fuelState1Max: z.number().min(0).max(20).optional(),
  fuelState2Trigger: z.number().min(0).max(1.0).optional(),
  fuelState2Min: z.number().min(0).max(20).optional(),
  fuelState2Max: z.number().min(0).max(20).optional(),
  fuelState3Min: z.number().min(0).max(25).optional(),
  fuelState3Max: z.number().min(0).max(25).optional(),
  metabolicFloor: z.number().min(0.1).max(0.95).optional(),
  enabledSupplements: z.array(z.string()).optional(),
  goalProfile: z.enum(['LOSE', 'MAINTAIN', 'GAIN']).optional(),
  targetAdjustmentPercent: z.number().min(-50).max(50).optional(),
  mealPattern: z.array(z.object({ name: z.string(), time: z.string() })).optional(),
  dietaryProfile: z.array(z.string()).optional(),
  foodAllergies: z.array(z.string()).optional(),
  foodIntolerances: z.array(z.string()).optional(),
  lifestyleExclusions: z.array(z.string()).optional()
})

export type NutritionSettingsUpdate = z.infer<typeof nutritionSettingsFields>

/**
 * `message` is what the settings form shows the athlete - it reads `err.data.message` - so the
 * first issue has to be readable prose, not just a machine-shaped path.
 */
export function invalidNutritionSettings(issues: Array<{ path: PropertyKey[]; message: string }>) {
  return createError({
    statusCode: 400,
    statusMessage: 'Invalid input',
    message: issues[0]?.message || 'Invalid input',
    data: issues
  })
}

/** Settings + tracking flag as the settings page shows them (defaults when never saved). */
export async function getNutritionSettingsView(userId: string) {
  const [settings, user] = await Promise.all([
    getUserNutritionSettings(userId),
    prisma.user.findUnique({ where: { id: userId }, select: { nutritionTrackingEnabled: true } })
  ])
  return { ...settings, nutritionTrackingEnabled: user?.nutritionTrackingEnabled ?? false }
}

/** Partial update of the user's nutrition settings; refreshes the next 14 days' fueling plans. */
export async function updateNutritionSettings(userId: string, data: NutritionSettingsUpdate) {
  const stored = await nutritionSettingsRepository.getByUserId(userId)

  const mode = data.baseCaloriesMode
  const nonExercise =
    data.nonExerciseBaseCalories !== undefined
      ? data.nonExerciseBaseCalories
      : stored?.nonExerciseBaseCalories
  if (mode === 'MANUAL_NON_EXERCISE' && (nonExercise === null || nonExercise === undefined)) {
    throw invalidNutritionSettings([
      {
        path: ['nonExerciseBaseCalories'],
        message: 'nonExerciseBaseCalories is required when baseCaloriesMode is MANUAL_NON_EXERCISE'
      }
    ])
  }

  // Relational checks. These settings only make sense as a set - a fuel-state trigger is legal on
  // its own and nonsensical against its neighbour - so they are validated against the *effective*
  // settings: a partial update can invert a pair by moving only one half of it. See docs/issues/379.
  const relationalIssues: SettingsIssue[] = [
    ...(data.mealPattern ? validateMealPattern(data.mealPattern) : []),
    ...validateFuelStates({
      fuelState1Trigger: data.fuelState1Trigger ?? stored?.fuelState1Trigger,
      fuelState2Trigger: data.fuelState2Trigger ?? stored?.fuelState2Trigger,
      fuelState1Min: data.fuelState1Min ?? stored?.fuelState1Min,
      fuelState1Max: data.fuelState1Max ?? stored?.fuelState1Max,
      fuelState2Min: data.fuelState2Min ?? stored?.fuelState2Min,
      fuelState2Max: data.fuelState2Max ?? stored?.fuelState2Max,
      fuelState3Min: data.fuelState3Min ?? stored?.fuelState3Min,
      fuelState3Max: data.fuelState3Max ?? stored?.fuelState3Max
    })
  ]
  if (relationalIssues.length > 0) throw invalidNutritionSettings(relationalIssues)

  const { nutritionTrackingEnabled, ...fields } = data

  if (nutritionTrackingEnabled !== undefined) {
    await prisma.user.update({ where: { id: userId }, data: { nutritionTrackingEnabled } })
  }

  const settings = await nutritionSettingsRepository.upsert(userId, fields)

  // REACTIVE: regenerate fueling plans so saved settings are reflected consistently.
  // calculateFuelingPlanForDate already skips records with manual lock enabled.
  try {
    const shouldRunNutrition =
      nutritionTrackingEnabled !== undefined
        ? nutritionTrackingEnabled
        : await isNutritionTrackingEnabled(userId)
    if (shouldRunNutrition) {
      const today = getUserLocalDate(await getUserTimezone(userId))
      for (let offset = 0; offset < SETTINGS_RECALC_DAYS; offset++) {
        const targetDate = new Date(today)
        targetDate.setUTCDate(today.getUTCDate() + offset)
        await metabolicService.calculateFuelingPlanForDate(userId, targetDate, { persist: true })
      }
    }
  } catch (err) {
    console.error('[NutritionSettings] Failed to trigger plan regeneration:', err)
  }

  return settings
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** Set a day's nutrition notes. `idOrDate` is a Nutrition id or YYYY-MM-DD (row created if missing). */
export async function updateNutritionNotes(userId: string, idOrDate: string, notes: string | null) {
  const isDate = DATE_RE.test(idOrDate)
  const date = isDate ? new Date(`${idOrDate}T00:00:00Z`) : null
  const nutrition = date
    ? await nutritionRepository.getByDate(userId, date)
    : await nutritionRepository.getById(idOrDate, userId)

  if (nutrition) {
    return nutritionRepository.update(nutrition.id, { notes, notesUpdatedAt: new Date() })
  }
  if (!date) throw createError({ statusCode: 404, message: 'Nutrition entry not found' })

  return nutritionRepository.create({
    userId,
    date,
    calories: 0,
    protein: 0,
    carbs: 0,
    fat: 0,
    breakfast: [],
    lunch: [],
    dinner: [],
    snacks: [],
    notes,
    notesUpdatedAt: new Date()
  })
}
