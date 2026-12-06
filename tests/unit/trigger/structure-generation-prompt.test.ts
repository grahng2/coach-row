import { describe, expect, it } from 'vitest'

import { assertRenderableStructure } from '../../../server/utils/structured-workout-validation'
import { clampRowingStrokeRate } from '../../../trigger/utils/cadence'
import {
  buildCompactZoneDefinitions,
  buildCorrectiveStructureRetryPrompt,
  buildPowerReferenceLine,
  buildRowingBandTable,
  buildLegacyStructureInstructions,
  buildLegacyStructureJsonRules,
  buildSportSpecificInstructions,
  buildStructureAiCallOptions,
  filterZonesForWorkout,
  formatAiContextForStructureGen,
  isStrengthWorkoutType,
  looksLikeSteadyStateWorkout,
  resolveStructureContextProfile
} from '../../../trigger/utils/structure-generation-prompt'
import { strengthWorkoutStructureSchema } from '../../../trigger/utils/structure-generation-schemas'
import { formatCompactTargetingBlock } from '../../../trigger/utils/workout-targeting'
import { normalizeTargetFormatPolicy } from '../../../server/utils/workout-target-format-policy'
import { normalizeTargetPolicy } from '../../../server/utils/workout-target-policy'

describe('structure generation prompt helpers', () => {
  it('caps aiContext and skips when description is long enough', () => {
    const longContext = 'x'.repeat(800)
    expect(
      formatAiContextForStructureGen({ aiContext: longContext, profile: 'standard' })
    ).toContain('…')

    expect(
      formatAiContextForStructureGen({
        aiContext: 'Prefer cadence 85-90 on endurance rides.',
        workoutDescription: 'A'.repeat(150),
        profile: 'standard'
      })
    ).toBe('')

    expect(
      formatAiContextForStructureGen({
        aiContext: 'Prefer cadence 85-90.',
        profile: 'minimal'
      })
    ).toBe('')
  })

  it('builds a compact targeting block once', () => {
    const targetPolicy = normalizeTargetPolicy({
      primaryMetric: 'power',
      fallbackOrder: ['power', 'heartRate', 'rpe'],
      strictPrimary: false,
      allowMixedTargetsPerStep: false,
      defaultTargetStyle: 'value'
    })
    const targetFormatPolicy = normalizeTargetFormatPolicy(null)
    const block = formatCompactTargetingBlock(targetPolicy, targetFormatPolicy, 'POWER > HR > RPE')

    expect(block).toContain('primary=Power')
    expect(block).toContain('order=POWER > HR > RPE')
    expect(block).not.toContain('TARGET POLICY (source')
  })

  it('resolves context profiles from workout metadata', () => {
    expect(
      resolveStructureContextProfile({
        workout: { title: 'Zone 2 Endurance Ride', description: 'Easy aerobic session' }
      })
    ).toBe('minimal')

    expect(
      resolveStructureContextProfile({
        workout: { title: 'VO2 Intervals', description: '5x3min hard' }
      })
    ).toBe('standard')

    expect(
      resolveStructureContextProfile({
        workout: { title: 'Long Ride', description: 'Steady' },
        preserveExistingStructure: true
      })
    ).toBe('rich')

    expect(looksLikeSteadyStateWorkout({ title: 'Threshold repeats', description: '' })).toBe(false)
  })

  it('filters zones to workout-relevant bands', () => {
    const zones = [
      { name: 'Z1 Recovery', min: 100, max: 120 },
      { name: 'Z2 Endurance', min: 121, max: 150 },
      { name: 'Z3 Tempo', min: 151, max: 170 },
      { name: 'Z4 Threshold', min: 171, max: 185 }
    ]

    const filtered = filterZonesForWorkout(
      zones,
      { title: 'Zone 2 ride', description: 'Aerobic endurance' },
      3
    )

    expect(filtered.some((zone) => String(zone.name).includes('Z2'))).toBe(true)
    expect(filtered.length).toBeLessThanOrEqual(3)
  })

  it('builds lightweight corrective retry prompts with previous draft', () => {
    const prompt = buildCorrectiveStructureRetryPrompt({
      workout: { title: 'Z2 Ride', type: 'Ride', durationSec: 3600 },
      reason: 'duration undershoot too low',
      previousDraft: { steps: [{ type: 'Warmup', name: 'Easy', durationSeconds: 600 }] },
      generatorMode: 'draft_json_v1'
    })

    expect(prompt).toContain('FAILURE: duration undershoot too low')
    expect(prompt).toContain('PREVIOUS DRAFT')
    expect(prompt.length).toBeLessThan(2000)
  })

  it('disables thinking on first attempt and uses low thinking on retry', () => {
    const first = buildStructureAiCallOptions({
      attempt: 1,
      userId: 'user-1',
      operation: 'generate_structured_workout',
      entityType: 'PlannedWorkout',
      entityId: 'pw-1',
      timeoutMs: 45_000
    })
    const second = buildStructureAiCallOptions({
      attempt: 2,
      userId: 'user-1',
      operation: 'generate_structured_workout',
      entityType: 'PlannedWorkout',
      entityId: 'pw-1',
      timeoutMs: 45_000
    })

    expect(first.disableThinking).toBe(true)
    expect(second.thinkingLevelOverride).toBe('low')
  })

  it('detects strength workout types', () => {
    expect(isStrengthWorkoutType('WeightTraining')).toBe(true)
    expect(isStrengthWorkoutType('Gym')).toBe(true)
    expect(isStrengthWorkoutType('Ride')).toBe(false)
  })

  it('builds strength legacy instructions for blocks and setRows', () => {
    const instructions = buildLegacyStructureInstructions({
      workoutType: 'WeightTraining',
      durationMinutes: 60,
      mode: 'generate',
      persona: 'direct'
    })
    const jsonRules = buildLegacyStructureJsonRules('WeightTraining')
    const sportRules = buildSportSpecificInstructions({
      workoutType: 'WeightTraining',
      targetFormatPolicy: normalizeTargetFormatPolicy(null),
      steadyTargetStyleRule: 'Prefer metric ranges'
    })

    expect(instructions).toContain("native strength 'blocks'")
    expect(instructions).toContain('setRows')
    expect(instructions).not.toContain('Warmup, Intervals, Rest, Cooldown')
    expect(jsonRules).toContain("'blocks'")
    expect(jsonRules).not.toContain('durationSeconds')
    expect(sportRules).toContain('setRows')
  })

  it('keeps endurance legacy instructions on interval-style steps', () => {
    const instructions = buildLegacyStructureInstructions({
      workoutType: 'Ride',
      durationMinutes: 90,
      mode: 'generate',
      persona: 'direct'
    })
    const jsonRules = buildLegacyStructureJsonRules('Ride')

    expect(instructions).toContain('Warmup, Intervals, Rest, Cooldown')
    expect(instructions).not.toContain("native strength 'blocks'")
    expect(jsonRules).toContain('durationSeconds')
  })

  it('requires blocks and omits top-level steps in the strength schema', () => {
    expect(strengthWorkoutStructureSchema.required).toEqual(
      expect.arrayContaining(['coachInstructions', 'blocks'])
    )
    expect(strengthWorkoutStructureSchema.properties).toHaveProperty('blocks')
    expect(strengthWorkoutStructureSchema.properties).not.toHaveProperty('steps')
    expect(strengthWorkoutStructureSchema.properties).not.toHaveProperty('exercises')
  })
})

describe('assertRenderableStructure', () => {
  it('rejects description-only payloads', () => {
    expect(
      assertRenderableStructure(
        { description: 'Easy ride', coachInstructions: 'Stay smooth', steps: [] },
        'Ride'
      ).valid
    ).toBe(false)
  })

  it('accepts steps, exercises, or strength blocks', () => {
    expect(
      assertRenderableStructure(
        { steps: [{ type: 'Warmup', name: 'Easy', durationSeconds: 600 }] },
        'Run'
      ).valid
    ).toBe(true)

    expect(
      assertRenderableStructure(
        {
          blocks: [
            {
              type: 'single_exercise',
              title: 'Squat',
              steps: [{ name: 'Back Squat', setRows: [{ value: 8 }] }]
            }
          ]
        },
        'WeightTraining'
      ).valid
    ).toBe(true)
  })

  describe('rowing', () => {
    // 2k 6:40.0 -> 1:40.0 /500m -> 350 W
    const rowingSettings = { zoneConfiguration: { rowing2kSec: 400 } }

    it('uses split + watts + spm instead of % FTP', () => {
      const rules = buildSportSpecificInstructions({
        workoutType: 'Rowing',
        targetFormatPolicy: normalizeTargetFormatPolicy(null),
        steadyTargetStyleRule: 'Prefer metric ranges'
      })
      expect(rules).toContain('FOR ROWING')
      expect(rules).toContain('power.units="w"')
      expect(rules).toContain('targetSplit')
      expect(rules).toContain('SPM')
      expect(rules).not.toContain('FOR CYCLING')

      expect(buildPowerReferenceLine('Rowing', 250, rowingSettings)).toBe(
        '2K: 6:40.0 (1:40.0 /500m · 350 W)'
      )
      expect(buildPowerReferenceLine('Ride', 250, rowingSettings)).toBe('FTP: 250W')
    })

    it('lists rowing bands with watts, split and stroke rate and hides FTP', () => {
      const table = buildRowingBandTable(rowingSettings)
      expect(table).toContain('Rowing bands (from 2k 6:40.0)')
      expect(table).toContain('UT2: 1:54.0–2:00.9 /500m · 198–236 W · 18–20 spm')
      expect(table).toContain('AN: faster than 1:39.0 /500m · over 361 W · 30+ spm')
      expect(buildRowingBandTable({})).toBe('')

      const names = ['Recovery', 'UT2', 'UT1', 'AT', 'TR', 'AN']
      const saved = buildRowingBandTable({
        powerZones: names.map((name, i) => ({ name, min: i * 100, max: i * 100 + 99 })),
        hrZones: names.map((name, i) => ({ name, min: 100 + i * 10, max: 109 + i * 10 }))
      })
      expect(saved).toContain('Rowing bands (saved training zones)')
      expect(saved).toContain('UT1: ')
      expect(saved).toContain('200–299 W · 20–22 spm · HR 120–129 bpm')

      // Cycling zones on a rowing profile are ignored: power from the 2k, HR from max HR
      const cycling = buildRowingBandTable({
        ...rowingSettings,
        maxHr: 190,
        powerZones: [1, 2, 3, 4, 5, 6, 7].map((i) => ({
          name: `Z${i}`,
          min: i * 50,
          max: i * 50 + 49
        })),
        hrZones: []
      })
      expect(cycling).toContain('Rowing bands (from 2k 6:40.0)')
      expect(cycling).toMatch(
        /UT2: 1:54\.0–2:00\.9 \/500m · 198–236 W · 18–20 spm · HR \d+–\d+ bpm/
      )

      const zones = buildCompactZoneDefinitions({
        workoutType: 'Rowing',
        sportSettings: { ...rowingSettings, powerZones: [{ name: 'Z1', min: 0, max: 100 }] },
        primaryMetric: 'power',
        loadPreference: 'POWER_HR_PACE',
        ftp: 250,
        lthr: 160
      })
      expect(zones).toContain('Rowing bands')
      expect(zones).not.toContain('FTP')
      expect(zones).not.toContain('Z1')
    })

    it('drops bike-RPM cadence on rowing steps', () => {
      const step: any = { cadence: 90, cadenceRange: { start: 22, end: 20 } }
      clampRowingStrokeRate(step)
      expect(step.cadence).toBeUndefined()
      expect(step.cadenceRange).toEqual({ start: 20, end: 22 })
    })
  })
})
