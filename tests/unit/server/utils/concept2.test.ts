import { describe, expect, it } from 'vitest'
import { dropPowerSpikes } from '../../../../trigger/ingest-concept2'
import {
  concept2Intervals,
  concept2ResultToWorkout,
  concept2Title
} from '../../../../server/utils/concept2'

describe('concept2ResultToWorkout', () => {
  it('maps a 2k erg result (tenths of a second → seconds, pace → watts)', () => {
    const w = concept2ResultToWorkout(
      {
        id: 745,
        type: 'rower',
        date: '2026-12-01 08:10:00',
        date_utc: '2026-12-01 07:10:00',
        distance: 2000,
        time: 4200, // 7:00.0 → 1:45.0 /500m
        stroke_rate: 30,
        calories_total: 140,
        heart_rate: { average: 175, max: 188 },
        comments: 'test piece'
      },
      'u1'
    )
    expect(w).toMatchObject({
      source: 'concept2',
      externalId: '745',
      type: 'Rowing',
      date: new Date('2026-12-01T07:10:00Z'),
      title: '2000m',
      description: 'test piece',
      durationSec: 420,
      distanceMeters: 2000,
      averageCadence: 30,
      averageHr: 175,
      maxHr: 188,
      averageWatts: 302 // 2.8 / (105/500)^3
    })
    expect(w.averageSpeed).toBeCloseTo(2000 / 420)
  })

  it('does not derive watts for on-water or bike results', () => {
    expect(
      concept2ResultToWorkout(
        { id: 1, type: 'water', date: '2026-12-01 08:00:00', distance: 5000, time: 15000 },
        'u1'
      )
    ).toMatchObject({ type: 'Rowing', averageWatts: null, title: 'On-water 5000m' })
    expect(
      concept2ResultToWorkout(
        { id: 2, type: 'bike', date: '2026-12-01 08:00:00', distance: 10000, time: 9000 },
        'u1'
      ).averageWatts
    ).toBeNull()
  })
})

describe('concept2Intervals', () => {
  it('turns Logbook intervals into work + rest laps on the elapsed-time axis', () => {
    const laps = concept2Intervals({
      type: 'rower',
      workout: {
        intervals: [
          {
            time: 12000,
            distance: 5007,
            rest_time: 1200,
            stroke_rate: 19,
            heart_rate: { average: 131, max: 137 }
          },
          { time: 12000, distance: 5000, rest_time: 1200, stroke_rate: 19 },
          { time: 12000, distance: 4996, rest_time: 1200, stroke_rate: 19 }
        ]
      }
    })
    expect(laps.map((l) => [l.type, l.start_time, l.end_time])).toEqual([
      ['WORK', 0, 1200],
      ['RECOVERY', 1200, 1320],
      ['WORK', 1320, 2520],
      ['RECOVERY', 2520, 2640],
      ['WORK', 2640, 3840] // no trailing rest: stroke data ends here
    ])
    expect(laps[0]).toMatchObject({
      label: 'Interval 1',
      distance: 5007,
      average_cadence: 19,
      average_heartrate: 131,
      max_heartrate: 137,
      average_watts: Math.round(2.8 / (1200 / 5007) ** 3)
    })
  })

  it('turns JustRow splits into back-to-back laps without rests', () => {
    const laps = concept2Intervals({
      type: 'rower',
      workout: {
        splits: [
          { time: 3000, distance: 1238 },
          { time: 3000, distance: 1250 }
        ]
      }
    })
    expect(laps.map((l) => [l.label, l.start_time, l.end_time])).toEqual([
      ['Split 1', 0, 300],
      ['Split 2', 300, 600]
    ])
  })
})

describe('dropPowerSpikes', () => {
  it("replaces Concept2's post-rest power spike with the previous stroke's power", () => {
    const records = [{ power: 200 }, { power: 25831 }, {}, { power: 210 }]
    expect(dropPowerSpikes(records)).toBe(210)
    expect(records.map((r: any) => r.power)).toEqual([200, 200, undefined, 210])
  })
})

describe('concept2Title', () => {
  const iv = (type: string, time: number, distance: number, rest_time = 0, calories_total = 0) => ({
    type,
    time,
    distance,
    rest_time,
    calories_total
  })

  it('names uniform intervals like the PM5', () => {
    expect(
      concept2Title({
        type: 'rower',
        workout: { intervals: [1, 2, 3].map(() => iv('time', 12000, 5000, 1200)) }
      })
    ).toBe('3x20:00/2:00r')
    expect(
      concept2Title({
        type: 'rower',
        // last rest differs: it is after the session and doesn't count
        workout: { intervals: [iv('distance', 900, 500, 600), iv('distance', 905, 500, 0)] }
      })
    ).toBe('2x500m/1:00r')
    expect(
      concept2Title({
        type: 'skierg',
        workout: { intervals: [1, 2].map(() => iv('calorie', 600, 150, 300, 20)) }
      })
    ).toBe('SkiErg 2x20cal/0:30r')
  })

  it('lists variable intervals', () => {
    expect(
      concept2Title({
        type: 'rower',
        workout: {
          intervals: [
            iv('distance', 2000, 1000, 1200),
            iv('distance', 900, 500, 600),
            iv('distance', 400, 250)
          ]
        }
      })
    ).toBe('1000m/2:00r + 500m/1:00r + 250m')
  })

  it('names single pieces by distance, time or calories', () => {
    expect(
      concept2Title({ type: 'rower', workout_type: 'JustRow', distance: 2510, time: 6051 })
    ).toBe('2510m')
    expect(
      concept2Title({ type: 'rower', workout_type: 'FixedTimeSplits', distance: 8000, time: 18000 })
    ).toBe('30:00')
    expect(
      concept2Title({
        type: 'rower',
        workout_type: 'FixedTimeSplits',
        distance: 16000,
        time: 36000
      })
    ).toBe('1:00:00')
    expect(concept2Title({ type: 'bike', workout_type: 'FixedCalorie', calories_total: 300 })).toBe(
      'BikeErg 300cal'
    )
  })
})
