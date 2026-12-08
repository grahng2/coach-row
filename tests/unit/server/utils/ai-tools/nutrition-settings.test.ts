import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  nutritionSettingsTools,
  toCamel,
  toSnake
} from '../../../../../server/utils/ai-tools/nutrition-settings'
import { nutritionSettingsFields } from '../../../../../server/utils/nutrition-settings'
import { prisma } from '../../../../../server/utils/db'
import { nutritionSettingsRepository } from '../../../../../server/utils/repositories/nutritionSettingsRepository'
import { nutritionRepository } from '../../../../../server/utils/repositories/nutritionRepository'
import { metabolicService } from '../../../../../server/utils/services/metabolicService'

vi.mock('../../../../../server/utils/db', () => ({
  prisma: { user: { update: vi.fn(), findUnique: vi.fn() } }
}))
vi.mock('../../../../../server/utils/repositories/nutritionSettingsRepository', () => ({
  nutritionSettingsRepository: { getByUserId: vi.fn(), upsert: vi.fn() }
}))
vi.mock('../../../../../server/utils/repositories/nutritionRepository', () => ({
  nutritionRepository: { getByDate: vi.fn(), getById: vi.fn(), update: vi.fn(), create: vi.fn() }
}))
vi.mock('../../../../../server/utils/services/metabolicService', () => ({
  metabolicService: { calculateFuelingPlanForDate: vi.fn() }
}))
vi.mock('../../../../../server/utils/nutrition/feature', () => ({
  isNutritionTrackingEnabled: vi.fn(async () => false)
}))
vi.mock('../../../../../server/utils/date', async (orig) => ({
  ...(await orig<any>()),
  getUserTimezone: vi.fn(async () => 'UTC')
}))

const opts = { toolCallId: '1', messages: [] } as any
const tools = nutritionSettingsTools('u1', 'UTC', { aiRequireToolApproval: true } as any)

describe('nutrition settings chat tools', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(nutritionSettingsRepository.getByUserId).mockResolvedValue(null)
    vi.mocked(nutritionSettingsRepository.upsert).mockImplementation(
      async (_u, data) => data as any
    )
  })

  it('maps every settings field to snake_case and back', () => {
    expect(toSnake('fuelState1Trigger')).toBe('fuel_state_1_trigger')
    for (const k of Object.keys(nutritionSettingsFields.shape)) expect(toCamel(toSnake(k))).toBe(k)
  })

  it('get_nutrition_settings returns defaults plus the tracking flag', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ nutritionTrackingEnabled: false } as any)
    const res: any = await tools.get_nutrition_settings.execute!({}, opts)
    expect(res.settings).toMatchObject({ nutritionTrackingEnabled: false, bmr: 1600 })
    expect(res.settings.userId).toBeUndefined()
  })

  it('update_nutrition_settings turns tracking on, saves a partial update and replans 14 days', async () => {
    const res: any = await tools.update_nutrition_settings.execute!(
      { nutrition_tracking_enabled: true, base_protein_per_kg: 2 },
      opts
    )
    expect(res.success).toBe(true)
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { nutritionTrackingEnabled: true }
    })
    expect(nutritionSettingsRepository.upsert).toHaveBeenCalledWith('u1', { baseProteinPerKg: 2 })
    expect(metabolicService.calculateFuelingPlanForDate).toHaveBeenCalledTimes(14)
  })

  it('update_nutrition_settings returns validation errors instead of throwing', async () => {
    const res: any = await tools.update_nutrition_settings.execute!(
      { base_calories_mode: 'MANUAL_NON_EXERCISE' },
      opts
    )
    expect(res.error).toMatch(/nonExerciseBaseCalories is required/)
    expect(nutritionSettingsRepository.upsert).not.toHaveBeenCalled()
    expect((await tools.update_nutrition_settings.execute!({}, opts)) as any).toHaveProperty(
      'error'
    )
  })

  it('update_nutrition_notes updates an existing day or creates it', async () => {
    vi.mocked(nutritionRepository.getByDate).mockResolvedValueOnce({ id: 'n1' } as any)
    vi.mocked(nutritionRepository.update).mockResolvedValue({ notes: 'tired' } as any)
    const res: any = await tools.update_nutrition_notes.execute!(
      { date: '2026-12-07', notes: 'tired' },
      opts
    )
    expect(res).toMatchObject({ success: true, date: '2026-12-07', notes: 'tired' })
    expect(nutritionRepository.update).toHaveBeenCalledWith(
      'n1',
      expect.objectContaining({ notes: 'tired' })
    )

    vi.mocked(nutritionRepository.getByDate).mockResolvedValueOnce(null)
    vi.mocked(nutritionRepository.create).mockResolvedValue({ notes: 'x' } as any)
    await tools.update_nutrition_notes.execute!({ date: '2026-12-08', notes: 'x' }, opts)
    expect(nutritionRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u1', date: new Date('2026-12-08T00:00:00Z'), notes: 'x' })
    )
  })
})
