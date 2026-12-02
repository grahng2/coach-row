import { describe, expect, it } from 'vitest'
import {
  averageSplit,
  formatSplit,
  isRowingSportProfile,
  isRowingWorkoutType,
  parseDuration,
  rowingTestSplit,
  rowingHrZones,
  rowingPowerZones,
  speedToSplit,
  splitToWatts,
  wattsToSplit
} from './rowing'

describe('rowing units', () => {
  it('detects rowing workout types', () => {
    for (const t of ['Rowing', 'rowing', 'INDOOR_ROWING', 'VirtualRowing']) {
      expect(isRowingWorkoutType(t)).toBe(true)
    }
    for (const t of ['Ride', 'Run', 'Swim', null, 'Throwing']) {
      expect(isRowingWorkoutType(t)).toBe(false)
    }
  })

  it('matches the Concept2 pace/watts calculator', () => {
    // Concept2: 2:00.0 /500m = 202.5 W, 1:45.0 = 302.3 W
    expect(splitToWatts(120)).toBeCloseTo(202.5, 1)
    expect(splitToWatts(105)).toBeCloseTo(302.3, 1)
    expect(wattsToSplit(202.5)).toBeCloseTo(120, 1)
    expect(wattsToSplit(splitToWatts(97.3))).toBeCloseTo(97.3, 6)
  })

  it('converts speed and pieces to splits and formats them like a PM5', () => {
    expect(speedToSplit(4)).toBe(125)
    expect(speedToSplit(0)).toBeNull()
    expect(averageSplit(420, 2000)).toBe(105) // 2k in 7:00 -> 1:45.0
    expect(formatSplit(105)).toBe('1:45.0 /500m')
    expect(formatSplit(119.96, false)).toBe('2:00.0')
    expect(formatSplit(65.04)).toBe('1:05.0 /500m')
    expect(formatSplit(null)).toBe('N/A')
  })
})

describe('rowing zones', () => {
  it('builds contiguous power bands from 2k watts', () => {
    // 2k in 7:00 (1:45.0 /500m) ≈ 302 W
    const zones = rowingPowerZones(300)
    expect(zones.map((z) => z.name)).toEqual(['Recovery', 'UT2', 'UT1', 'AT', 'TR', 'AN'])
    expect(zones[1]).toEqual({ name: 'UT2', min: 136, max: 180 }) // 45–60%
    expect(zones[3]).toEqual({ name: 'AT', min: 211, max: 240 }) // 70–80%
    expect(zones[4]).toEqual({ name: 'TR', min: 241, max: 315 }) // 80–105%
    expect(zones[5]).toEqual({ name: 'AN', min: 316, max: 2000 })
    for (let i = 1; i < zones.length; i++) expect(zones[i]!.min).toBe(zones[i - 1]!.max + 1)
  })

  it('builds Karvonen HR bands from max and resting HR', () => {
    // reserve 140: UT2 tops at 50 + 0.70*140 = 148
    const zones = rowingHrZones(190, 50)
    expect(zones[0]).toEqual({ name: 'Recovery', min: 0, max: 141 })
    expect(zones[1]).toEqual({ name: 'UT2', min: 142, max: 148 })
    expect(zones[4]).toEqual({ name: 'TR', min: 170, max: 183 })
    expect(zones[5]).toEqual({ name: 'AN', min: 184, max: 190 })
  })

  it('recognises rowing sport profiles', () => {
    expect(isRowingSportProfile(['Ride', 'Rowing'])).toBe(true)
    expect(isRowingSportProfile(['Ride'])).toBe(false)
    expect(isRowingSportProfile(null)).toBe(false)
  })
})

describe('rowing tests', () => {
  it('computes splits for distance and timed tests', () => {
    expect(rowingTestSplit('ROWING_TEST_2K', 420)).toBe(105)
    expect(rowingTestSplit('ROWING_TEST_30MIN', 7500)).toBe(120) // 7.5k in 30 min = 2:00.0
    expect(rowingTestSplit('NOPE', 420)).toBeNull()
  })

  it('parses durations', () => {
    expect(parseDuration('7:00.0')).toBe(420)
    expect(parseDuration('1:05:30')).toBe(3930)
    expect(parseDuration('95.5')).toBe(95.5)
    expect(parseDuration('abc')).toBeNull()
    expect(parseDuration('')).toBeNull()
  })
})
