import { describe, expect, it, vi } from 'vitest'

import { pbDetectionService } from '../../../../../server/utils/services/pbDetectionService'

vi.mock('../../../../../server/utils/db', () => ({ prisma: {} }))

// Steady 2:00 /500m (4.1667 m/s), 1 Hz.
function steadyRow(seconds: number) {
  const time = Array.from({ length: seconds + 1 }, (_, i) => i)
  const distance = time.map((t) => (t * 500) / 120)
  return { time, distance }
}

describe('pbDetectionService rowing', () => {
  it('detects Concept2 distance bests and 30min distance for a rowing workout', async () => {
    const { time, distance } = steadyRow(35 * 60) // 8750 m
    const created: any[] = []
    const prisma = {
      personalBest: {
        findUnique: vi.fn().mockResolvedValue(null),
        upsert: vi.fn(({ create }) => created.push(create))
      },
      metricHistory: { create: vi.fn() }
    }

    const achievements = await pbDetectionService.detectPBs(
      {
        id: 'w1',
        userId: 'u1',
        type: 'Rowing',
        date: new Date(),
        elevationGain: 12,
        streams: { time, distance, watts: time.map(() => 203) }
      },
      prisma
    )

    const byType = Object.fromEntries((achievements as any[]).map((a) => [a.type, a]))
    expect(byType.ROW_2K).toMatchObject({ category: 'ROW', unit: 's' })
    expect(byType.ROW_2K.value).toBeCloseTo(480, 0)
    expect(byType.ROW_5K.value).toBeCloseTo(1200, 0)
    expect(byType.ROW_6K.value).toBeCloseTo(1440, 0)
    expect(byType.ROW_10K).toBeUndefined()
    expect(byType.ROW_30MIN).toMatchObject({ category: 'ROW', unit: 'm', value: 7500 })
    expect(byType.ROW_60MIN).toBeUndefined()
    // Erg power never overwrites cycling POWER_* bests, and no elevation PB for rowing.
    expect(Object.keys(byType).some((t) => t.startsWith('POWER_'))).toBe(false)
    expect(Object.keys(byType).some((t) => t.startsWith('ROW_POWER_'))).toBe(true)
    expect(byType.ELEVATION_GAIN).toBeUndefined()
    expect(created.every((c) => c.category === 'ROW')).toBe(true)
  })
})
