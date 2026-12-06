import { describe, expect, it } from 'vitest'
import { buildPlanAdherencePrompt } from '../../../trigger/analyze-plan-adherence'

describe('buildPlanAdherencePrompt', () => {
  it('uses detected intervals when synced intervals are missing', () => {
    const prompt = buildPlanAdherencePrompt(
      {
        durationSec: 3606,
        tss: 41,
        averageWatts: 129,
        averageCadence: 85,
        normalizedPower: 135,
        averageHr: 126,
        ftp: 212,
        user: {
          ftp: 212,
          language: 'English'
        },
        streams: {
          time: Array.from({ length: 3609 }, (_, i) => i),
          watts: [
            ...Array.from({ length: 1200 }, () => 127),
            ...Array.from({ length: 480 }, () => 153),
            ...Array.from({ length: 120 }, () => 113),
            ...Array.from({ length: 480 }, () => 153),
            ...Array.from({ length: 120 }, () => 113),
            ...Array.from({ length: 480 }, () => 153),
            ...Array.from({ length: 729 }, () => 89)
          ],
          heartrate: Array.from({ length: 3609 }, () => 126),
          cadence: [
            ...Array.from({ length: 1200 }, () => 90),
            ...Array.from({ length: 480 }, () => 92),
            ...Array.from({ length: 120 }, () => 80),
            ...Array.from({ length: 480 }, () => 92),
            ...Array.from({ length: 120 }, () => 80),
            ...Array.from({ length: 480 }, () => 92),
            ...Array.from({ length: 729 }, () => 75)
          ]
        },
        rawJson: {}
      },
      {
        title: 'Baseline Soloist & Cadence',
        type: 'Ride',
        durationSec: 3600,
        structuredWorkout: {
          steps: [
            {
              type: 'Warmup',
              duration: 1200,
              power: { range: { start: 0.5, end: 0.7 }, unit: 'percentFtp' },
              cadence: 90
            },
            {
              reps: 3,
              steps: [
                {
                  type: 'Active',
                  duration: 480,
                  power: { value: 0.72, unit: 'percentFtp' },
                  cadence: 92
                },
                {
                  type: 'Rest',
                  duration: 120,
                  power: { value: 0.52, unit: 'percentFtp' },
                  cadence: 80
                }
              ]
            },
            {
              type: 'Cooldown',
              duration: 600,
              power: { range: { start: 0.5, end: 0.3 }, unit: 'percentFtp' },
              cadence: 75,
              ramp: true
            }
          ]
        }
      }
    )

    expect(prompt).toContain(
      'Source: stream-detected intervals (fallback because synced interval blocks were missing or weak)'
    )
    expect(prompt).toContain('Int 2:')
    expect(prompt).toContain('| WORK | 153W |')
    expect(prompt).toContain('cadence 92rpm')
    expect(prompt).toContain('| 92rpm |')
    expect(prompt).toContain('Cadence Hit Rate:')
    expect(prompt).not.toContain('ACTUAL INTERVALS:\n      - Source: none\n      N/A')
    expect(prompt).toContain(
      'If actual intervals come from stream-detected fallback, treat them as the best available execution evidence'
    )
  })
})

const SAVED_ROWING_ZONES = [
  { name: 'Recovery', min: 0, max: 99 },
  { name: 'UT2', min: 100, max: 150 },
  { name: 'UT1', min: 151, max: 200 },
  { name: 'AT', min: 201, max: 250 },
  { name: 'TR', min: 251, max: 299 },
  { name: 'AN', min: 300, max: 2000 }
]

describe('buildPlanAdherencePrompt (rowing)', () => {
  it('expresses rowing intensity as split and watts with stroke rate in spm', () => {
    const prompt = buildPlanAdherencePrompt(
      {
        type: 'Rowing',
        trainer: true,
        durationSec: 1800,
        distanceMeters: 7200, // 2:05.0 /500m
        averageWatts: 180,
        averageCadence: 20,
        user: { ftp: 200, language: 'English' },
        rawJson: {}
      },
      { title: 'UT2 30min', type: 'Rowing', durationSec: 1800, structuredWorkout: null },
      {
        types: ['Rowing'],
        zoneConfiguration: { rowing2kSec: 420 },
        powerZones: SAVED_ROWING_ZONES
      }
    )

    expect(prompt).toContain('Average Split: 2:05.0 /500m')
    expect(prompt).toContain('Average Power: 180 W')
    expect(prompt).toContain('Avg Cadence: 20spm')
    expect(prompt).toContain('Athlete 2k Test: 7:00.0')
    expect(prompt).toContain('+/- 2 spm')
    expect(prompt).toContain("Athlete's Rowing Zones** (saved power zones;")
    expect(prompt).toMatch(/Recovery: slower than \d:\d\d\.\d \/500m · under 100 W · ≤18 spm/)
    expect(prompt).toContain('How to write (plain coach)')
    expect(prompt).toContain('at most 3')
    expect(prompt).toMatch(/AN: faster than \d:\d\d\.\d \/500m · over 299 W · 30\+ spm/)
  })

  it('derives power zones from the 2k when none are saved and keeps non-rowing HR zones', () => {
    const prompt = buildPlanAdherencePrompt(
      { type: 'Rowing', durationSec: 1800, user: { language: 'English' }, rawJson: {} },
      { title: 'UT2 30min', type: 'Rowing', durationSec: 1800, structuredWorkout: null },
      {
        types: ['Rowing'],
        zoneConfiguration: { rowing2kSec: 420 },
        powerZones: [],
        hrZones: [{ name: 'Z1', min: 0, max: 130 }]
      }
    )

    expect(prompt).toContain("Athlete's Rowing Zones** (power derived from the 2k;")
    expect(prompt).toMatch(/UT2: \d:\d\d\.\d–\d:\d\d\.\d \/500m · \d+–\d+ W · 18–20 spm/)
    expect(prompt).toContain('- Z1: 0-130 bpm')
    expect(prompt).not.toContain('**Power Zones**')
  })

  it('omits the rowing block when there is no 2k, no max HR and no saved zones', () => {
    const prompt = buildPlanAdherencePrompt(
      { type: 'Rowing', durationSec: 1800, user: { language: 'English' }, rawJson: {} },
      { title: 'UT2 30min', type: 'Rowing', durationSec: 1800, structuredWorkout: null },
      { types: ['Rowing'], powerZones: [], hrZones: [] }
    )

    expect(prompt).not.toContain("Athlete's Rowing Zones")
  })
})
