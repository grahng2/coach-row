import { describe, expect, it } from 'vitest'
import {
  averageSplit,
  formatDurationClock,
  formatRowingGoalValue,
  formatRowingPace,
  formatRowingPbDetail,
  formatRowingPower,
  getRowingGoalMetric,
  parseRowingGoalInput,
  ROWING_GOAL_METRICS,
  rowingGoalProgress,
  formatSplit,
  isRowingSportProfile,
  isRowingWorkoutType,
  parseDuration,
  rowingTestSplit,
  rowingHrZones,
  rowingPowerZones,
  rowingThresholdWatts,
  rowingZoneLine,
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

describe('rowing goal formatting', () => {
  it('formats power and pace as split + watts', () => {
    expect(formatRowingPace(105)).toBe(`1:45.0 /500m · ${Math.round(splitToWatts(105)!)} W`)
    expect(formatRowingPower(302)).toMatch(/^1:45\.\d \/500m · 302 W$/)
    expect(formatRowingPower(null)).toBe('—')
    expect(formatRowingPace(0)).toBe('—')
  })

  it('formats clock durations', () => {
    expect(formatDurationClock(415)).toBe('6:55.0')
    expect(formatDurationClock(3930)).toBe('1:05:30.0')
    expect(formatDurationClock(undefined)).toBe('—')
  })

  it('has a goal metric per test plus volume metrics', () => {
    expect(getRowingGoalMetric('ROWING_TEST_2K')).toMatchObject({
      kind: 'time',
      lowerIsBetter: true
    })
    expect(getRowingGoalMetric('ROWING_TEST_30MIN')).toMatchObject({
      kind: 'distance',
      lowerIsBetter: false
    })
    expect(ROWING_GOAL_METRICS.map((m) => m.id)).toEqual(
      expect.arrayContaining(['ROWING_2K_WATTS', 'ROWING_METERS_TOTAL', 'ROWING_SESSIONS_WEEK'])
    )
  })

  it('formats goal values', () => {
    expect(formatRowingGoalValue('ROWING_TEST_2K', 415)).toBe(
      `6:55.0 (${formatRowingPace(103.75)})`
    )
    expect(formatRowingGoalValue('ROWING_TEST_30MIN', 8200)).toMatch(
      /^8,200 m \(1:49\.\d \/500m · \d+ W\)$/
    )
    expect(formatRowingGoalValue('ROWING_2K_WATTS', 327)).toMatch(/^327 W \(1:4\d\.\d \/500m\)$/)
    expect(formatRowingGoalValue('ROWING_METERS_MONTH', 120000)).toBe('120,000 m')
    expect(formatRowingGoalValue('ROWING_SESSIONS_WEEK', 4)).toBe('4 sessions')
    expect(formatRowingGoalValue('UNKNOWN', 5)).toBe('5')
  })

  it('computes progress respecting direction', () => {
    expect(rowingGoalProgress('ROWING_TEST_2K', 420, 415, 410)).toBe(50)
    expect(rowingGoalProgress('ROWING_TEST_2K', 420, 430, 410)).toBe(0)
    expect(rowingGoalProgress('ROWING_METERS_WEEK', 0, 150000, 100000)).toBe(100)
    expect(rowingGoalProgress('ROWING_2K_WATTS', 300, null, 320)).toBeNull()
    // Periodic/total volume: current/target, start ignored (even when start > target).
    expect(rowingGoalProgress('ROWING_METERS_WEEK', 60000, 40000, 50000)).toBe(80)
    expect(rowingGoalProgress('ROWING_METERS_WEEK', null, 40000, 50000)).toBe(80)
    expect(rowingGoalProgress('ROWING_METERS_MONTH', 60000, 0, 50000)).toBe(0)
    expect(rowingGoalProgress('ROWING_METERS_TOTAL', 10000, 250000, 1000000)).toBe(25)
    expect(rowingGoalProgress('ROWING_SESSIONS_WEEK', 5, 2, 4)).toBe(50)
    // Start already better than target: 0 until met, then 100.
    expect(rowingGoalProgress('ROWING_TEST_2K', 400, 420, 415)).toBe(0)
    expect(rowingGoalProgress('ROWING_TEST_2K', 400, 412, 415)).toBe(100)
    expect(rowingGoalProgress('ROWING_2K_WATTS', 330, 310, 320)).toBe(0)
    expect(rowingGoalProgress('ROWING_2K_WATTS', 300, 325, 320)).toBe(100)
  })

  it('parses goal input', () => {
    expect(parseRowingGoalInput('ROWING_TEST_2K', '6:55.0')).toBe(415)
    expect(parseRowingGoalInput('ROWING_METERS_TOTAL', '1,000,000')).toBe(1000000)
    expect(parseRowingGoalInput('ROWING_2K_WATTS', 'abc')).toBeNull()
  })
})

describe('rowingThresholdWatts', () => {
  it('prefers the rowing profile FTP, else 80% of 2k watts', () => {
    expect(rowingThresholdWatts({ ftp: 220 })).toBe(220)
    // 7:00 2k = 1:45/500m = 2.8 / 0.21^3 W ~ 302 W -> 80% ~ 242 W
    expect(rowingThresholdWatts({ ftp: null, zoneConfiguration: { rowing2kSec: 420 } })).toBe(242)
    expect(rowingThresholdWatts(null)).toBeNull()
  })
})

describe('rowingZoneLine', () => {
  it('shows split + watts with open-ended bottom and top bands', () => {
    expect(rowingZoneLine({ name: 'UT2', min: 0, max: 302 })).toBe(
      'UT2: slower than 1:45.0 /500m · 302 W'
    )
    expect(rowingZoneLine({ name: 'AN', min: 302, max: 2000 })).toBe(
      'AN: faster than 1:45.0 /500m · 302 W'
    )
    expect(rowingZoneLine({ name: 'AT', min: 242, max: 302 })).toMatch(
      /^AT: \d:\d\d\.\d \/500m · 242 W to 1:45\.0 \/500m · 302 W$/
    )
  })
})

describe('formatRowingPbDetail', () => {
  it('formats distance, timed and watts PBs like the old component logic', () => {
    expect(formatRowingPbDetail('ROW_2K', 420, 's')).toBe('1:45.0 /500m · 302 W')
    expect(formatRowingPbDetail('ROW_30MIN', 8000, 'm')).toBe('1:52.5 /500m · 246 W')
    expect(formatRowingPbDetail('ROW_POWER_1M', 302.4, 'W')).toBe('1:45.0 /500m')
  })

  it('returns null for unknown types or invalid values', () => {
    expect(formatRowingPbDetail('ROW_FOO', 420, 's')).toBeNull()
    expect(formatRowingPbDetail('ROW_2K', 0, 's')).toBeNull()
    expect(formatRowingPbDetail('ROW_POWER_1M', 0, 'W')).toBe('N/A')
  })
})
