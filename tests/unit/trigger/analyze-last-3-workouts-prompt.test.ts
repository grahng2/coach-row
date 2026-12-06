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
        powerZones: [{ name: 'UT2', min: 100, max: 150 }]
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
    expect(prompt).toMatch(/UT2: 100-150 W \(\d:\d\d\.\d–\d:\d\d\.\d \/500m\)/)
  })
})
