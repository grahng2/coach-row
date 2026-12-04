import { describe, it, expect, vi } from 'vitest'
import { summarizeWellness } from '../../../../../server/utils/ai-tools/wellness'

vi.mock('../../../../../server/utils/db', () => ({ prisma: {} }))

const day = (d: number) => new Date(Date.UTC(2026, 10, d))

describe('summarizeWellness', () => {
  it('computes avg/min/max and recent-vs-older trend regardless of input order', () => {
    const summary = summarizeWellness([
      { date: day(4), hrv: 60, steps: null },
      { date: day(1), hrv: 50, steps: 8000 },
      { date: day(3), hrv: 58 },
      { date: day(2), hrv: 52, steps: 12000 }
    ]) as any

    expect(summary.hrv).toEqual({
      avg: 55,
      min: 50,
      max: 60,
      days_with_data: 4,
      trend: { older_half_avg: 51, recent_half_avg: 59, delta: 8, direction: 'up' }
    })
    expect(summary.steps.days_with_data).toBe(2)
    expect(summary.steps.trend.direction).toBe('up')
    expect(summary.restingHr).toBeUndefined()
  })

  it('omits trend with a single data point', () => {
    const summary = summarizeWellness([{ date: day(1), sleepHours: 7.25 }]) as any
    expect(summary.sleepHours).toEqual({ avg: 7.3, min: 7.3, max: 7.3, days_with_data: 1 })
  })
})
