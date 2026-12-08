import { describe, expect, it } from 'vitest'
import { formatRowingZoneLines, resolveRowingZones } from '../../../../shared/rowing'
import type { RowingThresholds } from '../../../../shared/rowing-thresholds'
import {
  buildRowingAthleteContext,
  buildRowingMetricsSection,
  buildRowingPlanningContext,
  predictSplitFrom2k,
  rowingBandForPower,
  rowingEnvironment,
  rowingZoneContextLines
} from '../../../../server/utils/rowing-coach-context'

const names = ['Recovery', 'UT2', 'UT1', 'AT', 'TR', 'AN']
const savedPower = names.map((name, i) => ({ name, min: i ? 100 + i * 50 : 0, max: 149 + i * 50 }))
const savedHr = names.map((name, i) => ({ name, min: 100 + i * 10, max: 109 + i * 10 }))

describe('rowing coach context', () => {
  it('detects erg vs water', () => {
    expect(rowingEnvironment('VirtualRow')).toBe('erg')
    expect(rowingEnvironment('Rowing', true)).toBe('erg')
    expect(rowingEnvironment('Rowing', false)).toBe('water')
    expect(rowingEnvironment('Rowing')).toBe('unknown')
  })

  it("applies Paul's Law and band lookup", () => {
    expect(predictSplitFrom2k(105, 2000)).toBe(105)
    expect(predictSplitFrom2k(105, 4000)).toBe(110)
    expect(predictSplitFrom2k(105, 6000)).toBeCloseTo(112.92, 2)
    // 2k 300 W ≈ 1:45.6: UT2 ≈ 174–206 W, AT ≈ 236–268 W, AN > 309 W
    expect(rowingBandForPower(150, 300)).toBe('Recovery')
    expect(rowingBandForPower(190, 300)).toBe('UT2')
    expect(rowingBandForPower(250, 300)).toBe('AT')
    expect(rowingBandForPower(330, 300)).toBe('AN')
  })

  it('builds the erg metrics section relative to the 2k', () => {
    // 10k erg in 42:00 at 20 spm, 2k test 7:00.0
    const section = buildRowingMetricsSection({
      workoutType: 'VirtualRow',
      durationSec: 2520,
      distanceM: 10000,
      avgStrokeRate: 20,
      twoKSec: 420
    })
    expect(section).toContain('Indoor erg')
    expect(section).toContain('Average Split: 2:06.0 /500m')
    expect(section).toContain('Average Stroke Rate: 20 spm')
    expect(section).toContain('Distance per Stroke: 11.9 m')
    expect(section).toContain('Athlete 2k Test: 7:00.0 (1:45.0 /500m, 302 W)')
    expect(section).toContain('Predicted 6k Split')
    expect(section).toMatch(/Session Power vs 2k: \d+% of 2k watts → UT2 band/)
  })

  it('skips power-vs-2k on water and returns nothing for non-rowing', () => {
    const water = buildRowingMetricsSection({
      workoutType: 'Rowing',
      trainer: false,
      durationSec: 3600,
      distanceM: 12000,
      twoKSec: 420
    })
    expect(water).toContain('On water')
    expect(water).not.toContain('Session Power vs 2k')
    expect(buildRowingMetricsSection({ workoutType: 'Ride', durationSec: 3600 })).toBe('')
  })
})

describe('buildRowingAthleteContext', () => {
  it('shows the 2k reference and latest result per test', () => {
    const ctx = buildRowingAthleteContext({
      twoKSec: 373,
      tests: [
        { type: 'ROWING_TEST_2K', value: 380, date: '2026-09-01' },
        { type: 'ROWING_TEST_2K', value: 373, date: '2026-11-20', notes: 'r32' },
        { type: 'ROWING_TEST_30MIN', value: 8200, date: '2026-10-01' }
      ]
    })
    expect(ctx).toContain('primary sport on Coach Row')
    expect(ctx).toContain('2k reference: 6:13.0 (1:33.3 /500m')
    expect(ctx).toContain('2k (2026-11-20): 6:13.0, 1:33.3 /500m')
    expect(ctx).toContain('[r32]')
    expect(ctx).not.toContain('2026-09-01')
    expect(ctx).toContain('30 min (2026-10-01): 8200 m')
  })

  it('lists training zones from stored rowing zones, else from the 2k / max HR', () => {
    const fromTwoK = buildRowingAthleteContext({ twoKSec: 388, tests: [] })
    expect(fromTwoK).toContain(
      '- Training zones (power from the 2k; HR zones unknown) — prescribe rowing intensities with these:'
    )
    expect(fromTwoK).toContain('  - UT2: 1:51.0–1:58.0 /500m · 213–256 W · 18–20 spm')

    const withMaxHr = buildRowingAthleteContext({ twoKSec: 388, maxHr: 190, tests: [] })
    expect(withMaxHr).toContain('(power from the 2k; HR from max HR)')
    expect(withMaxHr).toMatch(/UT2: .* W · 18–20 spm · HR \d+–\d+ bpm/)

    const stored = buildRowingAthleteContext({
      tests: [],
      powerZones: savedPower,
      hrZones: savedHr
    })
    expect(stored).toContain(
      "Athlete's saved training zones (split /500m · watts · stroke rate · HR) — prescribe rowing intensities with these:"
    )
    expect(stored).toContain('UT2: 2:00.7–2:12.6 /500m · 150–199 W · 18–20 spm · HR 110–119 bpm')

    const powerOnly = buildRowingAthleteContext({ tests: [], powerZones: savedPower, hrZones: [] })
    expect(powerOnly).toContain('(power from saved zones; HR zones unknown)')
    expect(buildRowingAthleteContext({ tests: [] })).not.toContain('raining zones')
  })

  it('ignores cycling zones on a rowing profile and falls back to the 2k', () => {
    const ctx = buildRowingAthleteContext({
      twoKSec: 388,
      tests: [],
      powerZones: [1, 2, 3, 4, 5, 6, 7].map((i) => ({
        name: `Z${i}`,
        min: i * 50,
        max: i * 50 + 49
      })),
      hrZones: []
    })
    expect(ctx).not.toContain('saved training zones')
    expect(ctx).toContain('(power from the 2k; HR zones unknown)')
    expect(ctx).toContain('  - UT2: 1:51.0–1:58.0 /500m · 213–256 W · 18–20 spm')
    expect(ctx).not.toContain('Z1')

    // Cycling zones and no 2k: no zone block at all
    expect(
      buildRowingAthleteContext({ tests: [], powerZones: [{ name: 'Z1', min: 0, max: 100 }] })
    ).not.toContain('raining zones')
  })

  it('asks for a 2k when none is set', () => {
    const ctx = buildRowingAthleteContext({ tests: [] })
    expect(ctx).toContain('2k reference: not set')
    expect(ctx).toContain('none recorded yet')
  })
})

describe('buildRowingPlanningContext', () => {
  it('includes zones and the TSS threshold from the 2k', () => {
    const ctx = buildRowingPlanningContext({ twoKSec: 388, tests: [] })
    expect(ctx).toContain('AN: faster than 1:36.0 /500m · over 396 W · 30+ spm')
    expect(ctx).toContain('Rowing threshold power for TSS: 307 W')
  })

  it('uses stored zones without a 2k and only then skips the no-2k hint', () => {
    const ctx = buildRowingPlanningContext({
      tests: [],
      powerZones: savedPower
    })
    expect(ctx).toMatch(/AT: .* \/500m · 250–299 W/)
    expect(ctx).not.toContain('No 2k reference')
    expect(buildRowingPlanningContext({ tests: [] })).toContain('No 2k reference')
    expect(
      buildRowingPlanningContext({ tests: [], powerZones: [{ name: 'Z1', min: 0, max: 100 }] })
    ).toContain('No 2k reference')
  })
})

describe('rowing logging guidance', () => {
  it('tells the chat to log completed sessions from photos as manual workouts', () => {
    const ctx = buildRowingAthleteContext({ tests: [] })
    expect(ctx).toContain('create_manual_workout')
    expect(ctx).toContain('date from the screen, not today')
  })

  it('omits the chat-only tool lines with includeChatTools: false', () => {
    const ctx = buildRowingAthleteContext({ tests: [] }, { includeChatTools: false })
    expect(ctx).not.toContain('create_manual_workout')
    expect(ctx).not.toContain('log_rowing_test')
    expect(ctx).toContain('- 2k reference: not set')
  })
})

describe('rowingZoneContextLines', () => {
  const th: RowingThresholds = {
    lt1Watts: 220,
    lt2Watts: 260,
    lt1Hr: 150,
    lt2Hr: 165,
    maxHr: 195,
    confidence: 0.8,
    hrEstimated: false,
    sources: [],
    computedAt: '2026-12-01T00:00:00.000Z',
    stale: false
  }

  it('without thresholds matches the old saved/derived band lines', () => {
    const settings = { powerZones: savedPower, hrZones: savedHr, maxHr: 190 }
    const old = resolveRowingZones({ ...settings, twoKSec: undefined })
    expect(rowingZoneContextLines(settings)).toEqual(
      formatRowingZoneLines(old.powerZones, old.hrZones)
    )
    const fromTwoK = resolveRowingZones({ twoKSec: 388, maxHr: 190 })
    expect(rowingZoneContextLines({ zoneConfiguration: { rowing2kSec: 388 }, maxHr: 190 })).toEqual(
      formatRowingZoneLines(fromTwoK.powerZones, fromTwoK.hrZones)
    )
    expect(rowingZoneContextLines(null)).toEqual([])
  })

  it('three model: LT1/LT2 + three zones, then the detailed six bands', () => {
    const lines = rowingZoneContextLines({
      powerZones: savedPower,
      hrZones: savedHr,
      zoneConfiguration: { rowingThresholds: { model: 'three', current: th } }
    })
    expect(lines[0]).toMatch(/^LT1 \(aerobic threshold\): .* 220 W · HR 150 bpm/)
    expect(lines.some((l) => l.startsWith('Z2 · LT1–LT2:'))).toBe(true)
    const i = lines.indexOf('Detailed rowing bands:')
    expect(i).toBeGreaterThan(0)
    expect(lines.slice(i + 1)).toEqual(formatRowingZoneLines(savedPower, savedHr))
  })

  it('six model has no detailed header; stale note is included', () => {
    const lines = rowingZoneContextLines({
      zoneConfiguration: {
        rowingThresholds: {
          model: 'six',
          current: { ...th, stale: true, staleReason: 'No test or hard effort recorded yet.' }
        }
      }
    })
    expect(lines).toContain('Note: No test or hard effort recorded yet.')
    expect(lines).not.toContain('Detailed rowing bands:')
    expect(lines.some((l) => l.startsWith('UT2:'))).toBe(true)
  })

  it('athlete context uses thresholds and adds the guidance once', () => {
    const ctx = buildRowingAthleteContext({
      tests: [],
      zoneConfiguration: { rowingThresholds: { model: 'three', current: th } }
    })
    expect(ctx).toContain('Training thresholds and zones (adaptive')
    expect(ctx).toContain('  - LT2 (anaerobic threshold)')
    expect(ctx.split('ROWING THRESHOLDS (LT1/LT2)').length).toBe(2)
  })
})
