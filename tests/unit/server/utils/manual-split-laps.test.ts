import { describe, expect, it } from 'vitest'
import { manualSplitLaps } from '../../../../server/utils/concept2'

describe('manualSplitLaps', () => {
  it('turns PM5 2k splits into laps with split-derived watts and speed', () => {
    const laps = manualSplitLaps(
      [
        { time_sec: 105, distance_m: 500, stroke_rate_spm: 32 },
        { split_sec_per_500m: 107, distance_m: 500 },
        { time_sec: 108, split_sec_per_500m: 108 },
        { time_sec: 104, distance_m: 500, watts: 320, heart_rate: 182 }
      ],
      true
    )
    expect(laps).toHaveLength(4)
    expect(laps.map((l) => l.start_time)).toEqual([0, 105, 212, 320])
    expect(laps[0]).toMatchObject({
      type: 'WORK',
      label: 'Split 1',
      duration: 105,
      distance: 500,
      average_watts: 302, // 2.8 / (105/500)^3
      average_cadence: 32
    })
    expect(laps[0].average_speed).toBeCloseTo(500 / 105)
    expect(laps[1].duration).toBe(107) // time from split × distance
    expect(laps[2].distance).toBe(500) // distance from time / split
    expect(laps[3]).toMatchObject({ average_watts: 320, average_heartrate: 182 })
  })

  it('keeps rest rows as RECOVERY laps on the time axis and drops empty rows', () => {
    const laps = manualSplitLaps(
      [
        { time_sec: 240, distance_m: 1000 },
        { time_sec: 60, is_rest: true },
        { distance_m: 500 },
        { time_sec: 240, distance_m: 1000 }
      ],
      true
    )
    expect(laps.map((l) => [l.type, l.label, l.start_time])).toEqual([
      ['WORK', 'Split 1', 0],
      ['RECOVERY', 'Rest 1', 240],
      ['WORK', 'Split 2', 300]
    ])
  })

  it('derives watts only for erg pace', () => {
    const [lap] = manualSplitLaps([{ time_sec: 300, distance_m: 1000 }], false)
    expect(lap.average_watts).toBeUndefined()
    expect(lap.average_speed).toBeCloseTo(1000 / 300)
  })
})
