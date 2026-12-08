import { describe, it, expect, vi, beforeEach } from 'vitest'
import { wellnessWriteTools } from '../../../../../server/utils/ai-tools/wellness-write'
import { wellnessRepository } from '../../../../../server/utils/repositories/wellnessRepository'
import { bodyMeasurementService } from '../../../../../server/utils/services/bodyMeasurementService'

vi.mock('../../../../../server/utils/repositories/wellnessRepository', () => ({
  wellnessRepository: { upsert: vi.fn() }
}))
vi.mock('../../../../../server/utils/services/bodyMeasurementService', () => ({
  bodyMeasurementService: { recordEntry: vi.fn(), recordWellnessMetrics: vi.fn() }
}))

const opts = { toolCallId: '1', messages: [] } as any

describe('wellness write chat tools', () => {
  const tools = wellnessWriteTools('user-1', 'Europe/Stockholm', {
    aiRequireToolApproval: false
  } as any)

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(wellnessRepository.upsert).mockImplementation(
      async (_u: any, date: any, create: any) =>
        ({
          record: { id: 'w1', date, weight: null, bodyFat: null, ...create },
          isNew: false
        }) as any
    )
  })

  it('merges only the given fields into the day and mirrors weight', async () => {
    const res: any = await tools.log_wellness.execute!(
      { date: '2026-12-07', sleep_hours: 7.5, stress: 4, weight: 72.4 },
      opts
    )
    expect(res).toMatchObject({
      success: true,
      date: '2026-12-07',
      saved: { sleep_hours: 7.5, stress: 4, weight: 72.4 }
    })
    const [userId, date, create, update, source] = vi.mocked(wellnessRepository.upsert).mock
      .calls[0] as any[]
    expect(userId).toBe('user-1')
    expect(date.toISOString()).toBe('2026-12-07T00:00:00.000Z')
    expect(update).toEqual({ sleepHours: 7.5, stress: 4, weight: 72.4, rawJson: null })
    expect(create).toMatchObject({ userId: 'user-1', sleepHours: 7.5 })
    expect(source).toBe('manual')
    expect(bodyMeasurementService.recordWellnessMetrics).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ id: 'w1', weight: 72.4 }),
      'manual'
    )
  })

  it('rejects bad dates and empty payloads', async () => {
    expect(await tools.log_wellness.execute!({ date: '2026-13-40', mood: 5 }, opts)).toHaveProperty(
      'error'
    )
    expect(await tools.log_wellness.execute!({ date: '2026-12-07' }, opts)).toHaveProperty('error')
    expect(wellnessRepository.upsert).not.toHaveBeenCalled()
  })

  it('logs a body measurement', async () => {
    vi.mocked(bodyMeasurementService.recordEntry).mockResolvedValue({
      id: 'b1',
      metricKey: 'waist',
      value: 82,
      unit: 'cm',
      recordedAt: new Date('2026-12-07T00:00:00Z')
    } as any)
    const res: any = await tools.log_body_measurement.execute!(
      { recorded_at: '2026-12-07', metric_key: 'waist', value: 82, unit: 'cm' },
      opts
    )
    expect(res).toMatchObject({ success: true, id: 'b1', metric_key: 'waist' })
    expect(bodyMeasurementService.recordEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        metricKey: 'waist',
        value: 82,
        unit: 'cm',
        source: 'manual_measurement',
        // Date-only = noon in the user's timezone (Stockholm, UTC+1).
        recordedAt: new Date('2026-12-07T11:00:00Z')
      })
    )
    expect(
      await tools.log_body_measurement.execute!(
        { recorded_at: 'nope', metric_key: 'waist', value: 1, unit: 'cm' },
        opts
      )
    ).toHaveProperty('error')
  })

  it('keeps a date-only measurement on the local day west of UTC', async () => {
    vi.mocked(bodyMeasurementService.recordEntry).mockImplementation(
      async (input: any) => ({ id: 'b2', ...input }) as any
    )
    const west = wellnessWriteTools('user-1', 'America/Los_Angeles', {
      aiRequireToolApproval: false
    } as any)
    const res: any = await west.log_body_measurement.execute!(
      { recorded_at: '2026-12-07', metric_key: 'weight', value: 72, unit: 'kg' },
      opts
    )
    expect(res.recorded_at).toBe('2026-12-07T20:00:00.000Z')
  })
})
