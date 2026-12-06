import { describe, expect, it } from 'vitest'

import { formatGoalDate, formatGoalForPrompt } from '../../../../server/utils/goal-context'

describe('formatGoalForPrompt', () => {
  it('prints rowing goals with split and watts, date and progress', () => {
    expect(
      formatGoalForPrompt({
        metric: 'ROWING_TEST_2K',
        startValue: 435,
        currentValue: 425,
        targetValue: 415,
        targetDate: new Date('2027-03-01T23:59:59Z')
      })
    ).toBe(
      '2k test: current 7:05.0 (1:46.3 /500m · 292 W) → target 6:55.0 (1:43.8 /500m · 313 W) by 2027-03-01 [50% progress]'
    )
  })

  it('prints the target date in the user timezone', () => {
    // Local 23:59:59 on Mar 1 in New York is Mar 2 in UTC
    const goal = {
      metric: 'ROWING_METERS_WEEK',
      targetValue: 60000,
      targetDate: new Date('2027-03-02T04:59:59Z')
    }
    expect(formatGoalForPrompt(goal, 'America/New_York')).toContain('by 2027-03-01')
    expect(formatGoalForPrompt(goal)).toContain('by 2027-03-02')
  })

  it('keeps date-only (UTC midnight) target dates on their calendar day', () => {
    expect(formatGoalDate(new Date('2027-03-01T00:00:00Z'), 'America/New_York')).toBe('2027-03-01')
  })

  it('prints volume goals without a pace, with progress against the target', () => {
    expect(
      formatGoalForPrompt({ metric: 'ROWING_METERS_WEEK', currentValue: 30000, targetValue: 60000 })
    ).toBe('Metres per week: current 30,000 m → target 60,000 m [50% progress]')
  })

  it('keeps the legacy style for other goals', () => {
    expect(
      formatGoalForPrompt({
        metric: 'FTP (Watts)',
        targetValue: 260,
        currentValue: 250,
        startValue: 240
      })
    ).toBe('FTP (Watts) = 260 (Current: 250, Start: 240)')
    expect(formatGoalForPrompt({ metric: 'weight_kg', targetValue: 70 })).toBe('weight_kg = 70')
    expect(formatGoalForPrompt({ metric: null, targetValue: null })).toBe('')
  })
})
