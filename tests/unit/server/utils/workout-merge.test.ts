import { describe, expect, it } from 'vitest'
import {
  alignHeartRate,
  appendStreams,
  backToBackGap,
  combineSummaries,
  appendLaps,
  fillHeartRateGaps,
  heartRateSummary,
  isDateOnly
} from '../../../../server/utils/workout-merge'

describe('alignHeartRate', () => {
  it('fills between readings of a sparse (~12 s) recording instead of dropping to 0', () => {
    const srcTime = [0, 1, 11, 23, 35]
    const srcHr = [91, 91, 100, 110, 120]
    expect(alignHeartRate([0, 2, 4, 6, 17, 29, 60], srcTime, srcHr, 0)).toEqual([
      91, 91, 91, 100, 110, 120, 0
    ])
  })

  it('does not bridge a long dropout', () => {
    expect(alignHeartRate([50], [0, 100], [90, 95], 0)).toEqual([0])
  })
})

describe('fillHeartRateGaps', () => {
  it("keeps the target's own readings and fills only its gaps", () => {
    expect(fillHeartRateGaps([129, 0, 140, 0], [91, 92, 93, 0])).toEqual([129, 92, 140, 0])
  })

  it('uses the copy when the target has no HR stream', () => {
    expect(fillHeartRateGaps(null, [91, 0])).toEqual([91, 0])
    expect(fillHeartRateGaps([], [91, 0])).toEqual([91, 0])
  })
})

describe('heartRateSummary', () => {
  it('ignores zeros', () => {
    expect(heartRateSummary([0, 120, 130, 0, 140])).toEqual({ averageHr: 130, maxHr: 140 })
    expect(heartRateSummary([0, 0])).toBeNull()
  })
})

describe('appendStreams', () => {
  const warmup = {
    time: [0, 10, 20],
    heartrate: [90, 100, 110],
    distance: [0, 50, 100],
    altitude: [10, 11, 12],
    latlng: [
      [57.6, 12.0],
      [57.7, 12.1],
      [57.8, 12.2]
    ]
  }
  const indoor = {
    time: [0, 2],
    heartrate: [120, 130],
    distance: [0, 0],
    watts: [150, 160],
    moving: [true, true]
  }

  it('puts the later part at its real offset and pads every column instead of dropping it', () => {
    const out = appendStreams(warmup, indoor, 423)
    expect(Object.keys(out).sort()).toEqual(
      ['time', 'heartrate', 'distance', 'altitude', 'latlng', 'watts', 'moving'].sort()
    )
    expect(out.time).toEqual([0, 10, 20, 423, 425])
    expect(out.heartrate).toEqual([90, 100, 110, 120, 130])
    expect(out.distance).toEqual([0, 50, 100, 100, 100]) // holds the last cumulative value
    expect(out.watts).toEqual([0, 0, 0, 150, 160]) // 0 = no reading
    expect(out.moving).toEqual([false, false, false, true, true])
    expect(out.altitude).toEqual([10, 11, 12, 12, 12]) // nearest value, not 0 m
    expect(out.latlng).toEqual([...warmup.latlng, [57.8, 12.2], [57.8, 12.2]])
    for (const v of Object.values(out)) expect((v as unknown[]).length).toBe(5)
  })

  it('pads the earlier part from the later one (distance starts at 0)', () => {
    const out = appendStreams(indoor, warmup, 60)
    expect(out.altitude).toEqual([10, 10, 10, 11, 12])
    expect(out.distance).toEqual([0, 0, 0, 50, 100])
  })

  it('passes the other part through unchanged when one part has no samples', () => {
    for (const empty of [null, { time: [] }]) {
      const out = appendStreams(empty, warmup, 60)
      expect(Object.keys(out).sort()).toEqual(Object.keys(warmup).sort())
      expect(out).toEqual({ ...warmup, time: [60, 70, 80] })
      expect(appendStreams(warmup, empty, 60)).toEqual(warmup)
    }
  })

  it('keeps GPS that does not line up with time (null points skipped) for the map', () => {
    const gappy = { ...warmup, latlng: [[57.6, 12.0]] }
    expect(appendStreams(gappy, indoor, 423).latlng).toEqual([[57.6, 12.0]])
  })
})

describe('appendLaps', () => {
  it("shifts the later part's laps by the gap (times) and sample count (indices)", () => {
    const early = [{ start_time: 0, end_time: 300, start_index: 0, end_index: 27 }]
    const late = [{ label: 'L1', start_time: 0, end_time: 60, start_index: 0, end_index: 30 }]
    expect(appendLaps(early, late, 423, 28)).toEqual([
      early[0],
      { label: 'L1', start_time: 423, end_time: 483, start_index: 28, end_index: 58 }
    ])
    expect(appendLaps(null, [{ start_time: 5 }], 10, 3)).toEqual([
      { start_time: 15, end_time: undefined, start_index: undefined, end_index: undefined }
    ])
  })
})

describe('isDateOnly', () => {
  it('flags UTC or local midnight only', () => {
    expect(isDateOnly(new Date('2026-12-07T00:00:00Z'), 'Europe/Stockholm')).toBe(true)
    expect(isDateOnly(new Date('2026-12-06T23:00:00Z'), 'Europe/Stockholm')).toBe(true)
    expect(isDateOnly(new Date('2026-12-07T15:29:27Z'), 'Europe/Stockholm')).toBe(false)
  })
})

describe('combineSummaries / backToBackGap', () => {
  const warmup = {
    date: new Date('2026-12-07T15:29:27Z'),
    durationSec: 329,
    distanceMeters: 1.09,
    averageHr: 118,
    maxHr: 125,
    tss: 4,
    calories: 69
  }
  const indoor = {
    date: new Date('2026-12-07T15:36:30Z'),
    durationSec: 3568,
    distanceMeters: 0,
    averageHr: 129,
    maxHr: 140,
    normalizedPower: 160,
    tss: 53,
    calories: 751,
    averageWatts: 150
  }

  it('starts at the earlier start, sums load, weights averages by duration (either order)', () => {
    for (const [a, b] of [
      [indoor, warmup],
      [warmup, indoor]
    ]) {
      expect(combineSummaries(a!, b!)).toMatchObject({
        date: warmup.date,
        durationSec: 3897,
        distanceMeters: 1.09,
        averageSpeed: 1.09 / 3897,
        normalizedPower: null, // can't be combined from two summaries
        intensity: null,
        averageHr: 128,
        maxHr: 140,
        tss: 57,
        calories: 820,
        averageWatts: 150, // only the indoor part has power
        kilojoules: null,
        elapsedTimeSec: null
      })
    }
  })

  it('detects back-to-back vs overlapping', () => {
    expect(backToBackGap(indoor, warmup)).toMatchObject({
      first: warmup,
      gapSec: 423,
      overlaps: false
    })
    // after an append the primary starts at the warm-up's start and covers it: refused
    const combined = { ...indoor, ...combineSummaries(indoor, warmup) }
    expect(backToBackGap(combined, warmup).overlaps).toBe(true)
  })
})
