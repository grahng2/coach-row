import { describe, expect, it } from 'vitest'
import { rowingSplitProgress } from '../../../../../app/components/FTPEvolutionChart.vue'

const r = (type: string, value: number, date: string) => ({ type, value, date })

describe('rowingSplitProgress', () => {
  it('uses 2k results in the period, oldest to newest', () => {
    const p = rowingSplitProgress(
      [
        r('ROWING_TEST_2K', 435.2, '2026-09-01'), // 1:48.8
        r('ROWING_TEST_2K', 448, '2026-03-10'), // 1:52.0
        r('ROWING_TEST_2K', 470, '2025-06-01'), // before period
        r('ROWING_TEST_6K', 1400, '2026-05-01'),
        r('ROWING_TEST_6K', 1390, '2026-06-01'),
        r('ROWING_TEST_6K', 1380, '2026-07-01')
      ],
      new Date('2026-01-01')
    )!
    expect(p.type).toBe('ROWING_TEST_2K')
    expect(p.points.map((x) => x.split)).toEqual([112, 108.8])
    expect(p.deltaSec).toBeCloseTo(3.2)
  })

  it('falls back to the most-tested type when the 2k has fewer than two results', () => {
    const p = rowingSplitProgress(
      [
        r('ROWING_TEST_2K', 448, '2026-03-10'),
        r('ROWING_TEST_30MIN', 7500, '2026-04-01'),
        r('ROWING_TEST_30MIN', 7400, '2026-05-01') // slower: 30 min metres dropped
      ],
      null
    )!
    expect(p.label).toBe('30 min')
    expect(p.deltaSec).toBeLessThan(0)
  })

  it('returns null without results in the period', () => {
    expect(
      rowingSplitProgress([r('ROWING_TEST_2K', 448, '2025-01-01')], new Date('2026-01-01'))
    ).toBeNull()
    expect(rowingSplitProgress([], null)).toBeNull()
  })
})
