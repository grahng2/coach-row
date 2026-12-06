import { describe, expect, it } from 'vitest'
import { buildRowingWeekTotals } from '../../../trigger/generate-weekly-report'

describe('buildRowingWeekTotals', () => {
  it('sums rowing metres and averages split, watts and rate over rowing sessions only', () => {
    const totals = buildRowingWeekTotals([
      {
        type: 'Rowing',
        durationSec: 1800,
        distanceMeters: 7200,
        averageWatts: 180,
        averageCadence: 20
      },
      {
        type: 'Rowing',
        durationSec: 600,
        distanceMeters: 2400,
        averageWatts: 220,
        averageCadence: 24
      },
      {
        type: 'Ride',
        durationSec: 3600,
        distanceMeters: 30000,
        averageWatts: 200,
        averageCadence: 90
      }
    ])
    expect(totals).toContain('Sessions: 2, 40 min')
    expect(totals).toContain('Total Distance: 9600 m')
    expect(totals).toContain('Average Split: 2:05.0 /500m')
    expect(totals).toContain('Average Power (time-weighted): 190 W')
    expect(totals).toContain('Average Stroke Rate (time-weighted): 21 spm')
  })

  it('says so when there was no rowing', () => {
    expect(buildRowingWeekTotals([{ type: 'Run', durationSec: 1800 }])).toBe(
      'No rowing sessions this period.'
    )
  })
})
