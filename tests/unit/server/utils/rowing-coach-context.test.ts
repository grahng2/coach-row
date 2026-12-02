import { describe, expect, it } from 'vitest'
import {
  buildRowingMetricsSection,
  predictSplitFrom2k,
  rowingBandForPower,
  rowingEnvironment
} from '../../../../server/utils/rowing-coach-context'

describe('rowing coach context', () => {
  it('detects erg vs water', () => {
    expect(rowingEnvironment('VirtualRow')).toBe('erg')
    expect(rowingEnvironment('Rowing', true)).toBe('erg')
    expect(rowingEnvironment('Rowing', false)).toBe('water')
    expect(rowingEnvironment('Rowing')).toBe('unknown')
  })

  it("applies Paul's Law and band lookup", () => {
    expect(predictSplitFrom2k(105, 2000)).toBe(105)
    expect(predictSplitFrom2k(105, 4000)).toBe(110)
    expect(predictSplitFrom2k(105, 6000)).toBeCloseTo(112.92, 2)
    expect(rowingBandForPower(150, 300)).toBe('UT2') // 50%
    expect(rowingBandForPower(225, 300)).toBe('AT') // 75%
    expect(rowingBandForPower(330, 300)).toBe('AN') // 110%
  })

  it('builds the erg metrics section relative to the 2k', () => {
    // 10k erg in 42:00 at 20 spm, 2k test 7:00.0
    const section = buildRowingMetricsSection({
      workoutType: 'VirtualRow',
      durationSec: 2520,
      distanceM: 10000,
      avgStrokeRate: 20,
      twoKSec: 420
    })
    expect(section).toContain('Indoor erg')
    expect(section).toContain('Average Split: 2:06.0 /500m')
    expect(section).toContain('Average Stroke Rate: 20 spm')
    expect(section).toContain('Distance per Stroke: 11.9 m')
    expect(section).toContain('Athlete 2k Test: 7:00.0 (1:45.0 /500m, 302 W)')
    expect(section).toContain('Predicted 6k Split')
    expect(section).toMatch(/Session Power vs 2k: \d+% of 2k watts → UT2 band/)
  })

  it('skips power-vs-2k on water and returns nothing for non-rowing', () => {
    const water = buildRowingMetricsSection({
      workoutType: 'Rowing',
      trainer: false,
      durationSec: 3600,
      distanceM: 12000,
      twoKSec: 420
    })
    expect(water).toContain('On water')
    expect(water).not.toContain('Session Power vs 2k')
    expect(buildRowingMetricsSection({ workoutType: 'Ride', durationSec: 3600 })).toBe('')
  })
})
