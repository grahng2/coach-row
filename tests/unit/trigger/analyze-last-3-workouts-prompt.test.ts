import { describe, expect, it } from 'vitest'
import {
  buildAnalysisPrompt,
  convertStructuredToMarkdown
} from '../../../trigger/analyze-last-3-workouts'

describe('convertStructuredToMarkdown', () => {
  const baseAnalysis = {
    title: 'Last 3 Rides Review',
    date: 'Mar 1 - Mar 15, 2026',
    executive_summary: 'Solid progression across the last three rides.',
    sections: [],
    recommendations: [],
    metrics_summary: {
      total_duration_minutes: 180,
      total_tss: 250,
      avg_power: 220,
      avg_heart_rate: 145,
      // Stored canonically in kilometers (see schema comment in analyze-last-3-workouts.ts)
      total_distance_km: 100
    }
  }

  it('formats total distance in miles for a Miles-preference athlete', () => {
    const markdown = convertStructuredToMarkdown(baseAnalysis, 'Miles')

    // 100km -> ~62.14 mi
    expect(markdown).toContain('**Total Distance**: 62.14 mi')
    expect(markdown).not.toContain('100.0 km')
  })

  it('formats total distance in kilometers for a metric-preference athlete (unaffected)', () => {
    const markdown = convertStructuredToMarkdown(baseAnalysis, 'Kilometers')

    expect(markdown).toContain('**Total Distance**: 100.00 km')
  })

  it('drops TSS from the markdown', () => {
    expect(convertStructuredToMarkdown(baseAnalysis)).not.toContain('TSS')
  })

  it('shows metres and the average split for rowing', () => {
    const markdown = convertStructuredToMarkdown(
      {
        ...baseAnalysis,
        metrics_summary: { total_duration_minutes: 40, total_distance_km: 9.6 }
      },
      'Miles',
      true
    )
    expect(markdown).toContain('**Total Distance**: 9600 m')
    expect(markdown).toContain('**Average Split**: 2:05.0 /500m')
  })

  it('defaults to kilometers when distanceUnits is not provided', () => {
    const markdown = convertStructuredToMarkdown(baseAnalysis)

    expect(markdown).toContain('**Total Distance**: 100.00 km')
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

describe('buildAnalysisPrompt (rowing)', () => {
  it('uses a rowing coach and lists split, watts and stroke rate per session', () => {
    const workouts = [
      {
        title: 'UT2 erg',
        type: 'Rowing',
        date: new Date('2026-12-03'),
        durationSec: 3600,
        distanceMeters: 14400,
        averageWatts: 180,
        averageCadence: 19,
        trainer: true
      }
    ]
    const prompt = buildAnalysisPrompt(
      workouts,
      { ftp: 200, language: 'English', aiPersona: 'Supportive' },
      'UTC',
      {
        types: ['Rowing'],
        zoneConfiguration: { rowing2kSec: 420 },
        powerZones: SAVED_ROWING_ZONES
      }
    )

    expect(prompt).toContain('rowing coach')
    // Plain-coach style, using the athlete's persona (Supportive by default).
    expect(prompt).toContain('How to write (plain coach)')
    expect(prompt).toContain('Acknowledge the effort first')
    expect(prompt).not.toContain('Be specific with numbers')
    expect(prompt).toContain('Last 3 Rowing Sessions')
    expect(prompt).toContain('Average Split: 2:05.0 /500m')
    expect(prompt).toContain('Average Power: 180 W')
    expect(prompt).toContain('Average Stroke Rate: 19 spm')
    expect(prompt).toContain("Athlete's Rowing Zones (saved power zones;")
    expect(prompt).toMatch(/UT2: \d:\d\d\.\d–\d:\d\d\.\d \/500m · 100–150 W · 18–20 spm/)
  })

  it('derives zones from the 2k for a new rowing profile and keeps non-rowing HR zones', () => {
    const prompt = buildAnalysisPrompt(
      [{ title: 'UT2 erg', type: 'Rowing', date: new Date('2026-12-03'), durationSec: 3600 }],
      { language: 'English', maxHr: 190 },
      'UTC',
      {
        types: ['Rowing'],
        zoneConfiguration: { rowing2kSec: 420 },
        powerZones: [],
        hrZones: [{ name: 'Z1', min: 0, max: 130 }]
      }
    )

    expect(prompt).toContain(
      "Athlete's Rowing Zones (power derived from the 2k, HR derived from max HR;"
    )
    expect(prompt).toMatch(
      /UT2: \d:\d\d\.\d–\d:\d\d\.\d \/500m · \d+–\d+ W · 18–20 spm · HR \d+–\d+ bpm/
    )
    expect(prompt).toContain('Heart Rate Zones:\n- Z1: 0-130 bpm')
  })
})
