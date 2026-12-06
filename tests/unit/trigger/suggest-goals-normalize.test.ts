import { describe, expect, it } from 'vitest'

import { normalizeRowingGoalSuggestion } from '../../../server/utils/rowing-goal-context'

describe('normalizeRowingGoalSuggestion', () => {
  it('parses clock strings into seconds and appends split · watts to the description', () => {
    const goal = normalizeRowingGoalSuggestion({
      title: '2k PB',
      description: 'Lower your 2k.',
      metric: 'rowing_test_2k',
      currentValue: '7:05.0' as unknown as number,
      targetValue: 415
    })
    expect(goal.metric).toBe('ROWING_TEST_2K')
    expect(goal.currentValue).toBe(425)
    expect(goal.targetValue).toBe(415)
    expect(goal.description).toContain('6:55.0 (1:43.8 /500m · 313 W)')
    expect(goal.description).toContain('7:05.0 (1:46.3 /500m')
  })

  it('handles metre metrics and leaves non-rowing goals untouched', () => {
    const goal = normalizeRowingGoalSuggestion({
      description: '',
      metric: 'ROWING_TEST_30MIN',
      currentValue: '7,600 m' as unknown as number,
      targetValue: 8000
    })
    expect(goal.currentValue).toBe(7600)
    expect(goal.description).toContain('8,000 m (1:52.5 /500m')

    const ftp = { description: 'x', metric: 'ftp_watts', currentValue: 250, targetValue: 260 }
    expect(normalizeRowingGoalSuggestion(ftp)).toBe(ftp)
  })

  it('does not duplicate the formatted values on re-normalization', () => {
    const once = normalizeRowingGoalSuggestion({
      description: 'd',
      metric: 'ROWING_TEST_6K',
      targetValue: 1320
    })
    expect(normalizeRowingGoalSuggestion(once).description).toBe(once.description)
  })
})
