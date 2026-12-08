import { describe, expect, it } from 'vitest'
import { fitManualLapIntervals } from '../../../../server/utils/fit'

const T0 = Date.parse('2026-12-08T06:27:47Z')
// 2026-12-08 treadmill 4x5': [start s, duration s, avg HR, junk wrist speed]
const LAPS: [number, number, number, number][] = [
  [0, 568, 138, 0.64],
  [568, 296, 159, 0.59],
  [864, 120, 121, 0.287],
  [984, 301, 157, 0.52],
  [1285, 118, 129, 0.561],
  [1402, 303, 160, 0.602],
  [1705, 117, 134, 0.825],
  [1822, 304, 162, 0.508],
  [2127, 878, 138, 0.554]
]
const fitData = (trigger: string) =>
  ({
    sessions: [{ enhanced_avg_speed: 0.571 }],
    records: Array.from({ length: 3005 }, (_, i) => ({
      timestamp: new Date(T0 + i * 1000).toISOString(),
      power: i < 500 ? 100 : 0
    })),
    laps: LAPS.map(([s, d, hr, v], i) => ({
      start_time: new Date(T0 + s * 1000).toISOString(),
      total_elapsed_time: d,
      avg_heart_rate: hr,
      enhanced_avg_speed: v,
      avg_power: i === 0 ? 92 : 0,
      lap_trigger: i === LAPS.length - 1 ? 'session_end' : trigger
    }))
  }) as any

describe('fitManualLapIntervals', () => {
  it('types lap-button laps by HR when wrist speed/power are junk', () => {
    const laps = fitManualLapIntervals(fitData('manual'))!
    expect(laps.map((l) => l.type)).toEqual([
      'WARMUP',
      'WORK',
      'RECOVERY',
      'WORK',
      'RECOVERY',
      'WORK',
      'RECOVERY',
      'WORK',
      'COOLDOWN'
    ])
    expect(laps[1]).toMatchObject({
      label: 'Interval 1',
      start_time: 568,
      end_time: 864,
      manual: true
    })
    expect(laps[1].average_speed).toBeUndefined()
    expect(laps[1].average_watts).toBeUndefined()
  })

  it('ignores auto-laps', () => {
    expect(fitManualLapIntervals(fitData('distance'))).toBeNull()
  })
})
