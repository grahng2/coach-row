import { describe, expect, it } from 'vitest'
import {
  buildDetectedIntervalCandidate,
  getActualIntervalsSourceForAnalysis
} from '../../../../server/utils/workout-analysis-facts'

describe('buildDetectedIntervalCandidate metric', () => {
  const time = Array.from({ length: 1200 }, (_, i) => i)
  const heartrate = time.map((t) => (Math.floor(t / 200) % 2 ? 165 : 120))

  it('skips a mostly-zero watts stream (treadmill wrist power) and uses HR', () => {
    const watts = time.map((t) => (t < 200 ? 150 : 0))
    const c = buildDetectedIntervalCandidate({ type: 'Run', streams: { time, watts, heartrate } })
    expect(c.metric).toBe('heartrate')
  })

  it('still uses a real watts stream', () => {
    const watts = time.map((t) => (Math.floor(t / 200) % 2 ? 300 : 150))
    const c = buildDetectedIntervalCandidate({ type: 'Ride', streams: { time, watts, heartrate } })
    expect(c.metric).toBe('power')
  })
})

describe('manual laps', () => {
  it('win over plan-seeded detection', () => {
    const time = Array.from({ length: 1200 }, (_, i) => i)
    const heartrate = time.map((t) => (Math.floor(t / 200) % 2 ? 165 : 120))
    const plannedWorkout = {
      structuredWorkout: {
        steps: [
          {
            type: 'Warmup',
            durationSeconds: 400,
            heartRate: { range: { start: 0.6, end: 0.65 }, units: 'LTHR' }
          },
          {
            type: 'Active',
            durationSeconds: 200,
            heartRate: { range: { start: 0.9, end: 0.95 }, units: 'LTHR' }
          },
          {
            type: 'Rest',
            durationSeconds: 200,
            heartRate: { range: { start: 0.6, end: 0.65 }, units: 'LTHR' }
          },
          {
            type: 'Active',
            durationSeconds: 200,
            heartRate: { range: { start: 0.9, end: 0.95 }, units: 'LTHR' }
          },
          {
            type: 'Cooldown',
            durationSeconds: 200,
            heartRate: { range: { start: 0.6, end: 0.65 }, units: 'LTHR' }
          }
        ]
      }
    }
    const lap = (type: string, s: number, e: number) => ({
      type,
      start_time: s,
      end_time: e,
      manual: true
    })
    const workout = {
      type: 'Run',
      streams: { time, heartrate },
      rawJson: {
        intervals: [
          lap('WARMUP', 0, 200),
          lap('WORK', 200, 400),
          lap('RECOVERY', 400, 600),
          lap('WORK', 600, 800),
          lap('COOLDOWN', 800, 1200)
        ]
      }
    }
    expect(getActualIntervalsSourceForAnalysis(workout, plannedWorkout)).toBe('raw')
  })
})
