import type { LlmTrackingContext } from '../../server/utils/gemini'
import type { TargetFormatPolicy } from '../../server/utils/workout-target-format-policy'
import type { TargetPolicy } from '../../server/utils/workout-target-policy'
import { formatCompactTargetingBlock } from './workout-targeting'
import {
  ROWING_BANDS,
  formatRowingPace,
  formatSplit,
  isRowingWorkoutType,
  splitToWatts,
  wattsToSplit
} from '../../shared/rowing'

const AI_CONTEXT_MAX_CHARS = 500
const AI_CONTEXT_SKIP_IF_DESCRIPTION_CHARS = 120
const CORRECTIVE_DRAFT_JSON_MAX_CHARS = 12_000

// Typical stroke-rate caps per band (spm).
const ROWING_BAND_RATES: Record<string, string> = {
  Recovery: '16-18',
  UT2: '18-20',
  UT1: '20-22',
  AT: '22-26',
  TR: '26-32',
  AN: '32+'
}

function rowing2kSec(sportSettings: any): number | null {
  const sec = Number(sportSettings?.zoneConfiguration?.rowing2kSec)
  return Number.isFinite(sec) && sec > 0 ? sec : null
}

/** "2K: 6:40.0 (1:40.0 /500m · 350 W)" for rowing, "FTP: 250W" otherwise. */
export function buildPowerReferenceLine(
  workoutType: unknown,
  ftp: number,
  sportSettings: any
): string {
  if (!isRowingWorkoutType(String(workoutType || ''))) return `FTP: ${ftp}W`
  const twoK = rowing2kSec(sportSettings)
  return twoK
    ? `2K: ${formatSplit(twoK, false)} (${formatRowingPace(twoK / 4)})`
    : '2K: not set (use heart rate/RPE plus stroke rate)'
}

/**
 * Rowing band table from the 2k: watts, split /500m and stroke rate per band.
 * Rowing power targets are absolute watts from this table (not % of FTP).
 */
export function buildRowingBandTable(sportSettings: any): string {
  const twoK = rowing2kSec(sportSettings)
  if (!twoK) return ''
  const twoKWatts = splitToWatts(twoK / 4)!
  const w = (pct: number) => Math.round((twoKWatts * pct) / 100)
  const s = (watts: number) => formatSplit(wattsToSplit(watts), false)
  const rows = ROWING_BANDS.map((band, i) => {
    const lo = i > 0 ? w(ROWING_BANDS[i - 1]!.power!) + 1 : null
    const hi = band.power ? w(band.power) : null
    const range =
      lo === null
        ? `<=${hi} W (${s(hi!)} /500m or slower)`
        : hi === null
          ? `>=${lo} W (${s(lo)} /500m or faster)`
          : `${lo}-${hi} W (${s(lo)}-${s(hi)} /500m)`
    return `- ${band.name}: ${range}, ${ROWING_BAND_RATES[band.name]} spm`
  })
  return `Rowing bands (from 2k ${formatSplit(twoK, false)}, ${Math.round(twoKWatts)} W):\n${rows.join('\n')}`
}

export type StructureContextProfile = 'minimal' | 'standard' | 'rich'

export function looksLikeIntervalWorkout(workout: {
  title?: string | null
  description?: string | null
}): boolean {
  const text = `${workout?.title || ''} ${workout?.description || ''}`.toLowerCase()
  return /\b(vo2|threshold|tempo|interval|repeats?|x\d+|\d+x)\b/.test(text)
}

export function looksLikeSteadyStateWorkout(workout: {
  title?: string | null
  description?: string | null
  workIntensity?: number | null
}): boolean {
  if (looksLikeIntervalWorkout(workout)) return false
  const text = `${workout?.title || ''} ${workout?.description || ''}`.toLowerCase()
  return /\b(zone\s*2|z2|endurance|aerobic|easy|recovery|rest|steady)\b/.test(text)
}

export function resolveStructureContextProfile(params: {
  workout: {
    title?: string | null
    description?: string | null
    workIntensity?: number | null
    trainingWeek?: unknown
  }
  preserveExistingStructure?: boolean
}): StructureContextProfile {
  if (params.preserveExistingStructure) return 'rich'
  if (looksLikeIntervalWorkout(params.workout)) return 'standard'
  if (looksLikeSteadyStateWorkout(params.workout)) return 'minimal'
  if (params.workout.trainingWeek) return 'standard'
  return 'minimal'
}

function zoneNameMatchesPatterns(zoneName: string, patterns: string[]): boolean {
  const normalized = zoneName.toLowerCase()
  return patterns.some((pattern) => normalized.includes(pattern))
}

export function filterZonesForWorkout(
  zones: unknown,
  workout: { title?: string | null; description?: string | null },
  limit: number
): any[] {
  if (!Array.isArray(zones) || zones.length === 0) return []

  const text = `${workout.title || ''} ${workout.description || ''}`.toLowerCase()
  let patterns: string[] | null = null

  if (/\b(zone\s*2|z2|endurance|aerobic|easy|recovery|rest|steady)\b/.test(text)) {
    patterns = ['z1', 'z2', 'z3', 'zone 1', 'zone 2', 'zone 3', 'endurance', 'aerobic', 'easy']
  } else if (/\b(tempo|sweet\s*spot|threshold|ftp)\b/.test(text)) {
    patterns = ['tempo', 'threshold', 'sweet', 'z3', 'z4', 'zone 3', 'zone 4', 'ftp']
  } else if (/\b(vo2|v02|anaerobic|sprint)\b/.test(text)) {
    patterns = ['vo2', 'anaerobic', 'sprint', 'z5', 'zone 5']
  }

  if (!patterns) return zones.slice(0, limit)

  const filtered = zones.filter((zone: any) =>
    zoneNameMatchesPatterns(String(zone?.name || ''), patterns!)
  )
  return (filtered.length > 0 ? filtered : zones).slice(0, limit)
}

export function buildStructureGoalContextBlock(params: {
  profile: StructureContextProfile
  goal: string
  phase: string
  focus: string
  persona: string
}): string {
  if (params.profile === 'minimal') {
    return `- Coach Persona: ${params.persona}`
  }

  return `CONTEXT:
- Goal: ${params.goal}
- Phase: ${params.phase}
- Focus: ${params.focus}
- Coach Persona: ${params.persona}`
}

export function formatAiContextForStructureGen(params: {
  aiContext?: string | null
  workoutDescription?: string | null
  profile?: StructureContextProfile
}): string {
  if (params.profile === 'minimal') return ''

  const raw = String(params.aiContext || '').trim()
  if (!raw) return ''

  const description = String(params.workoutDescription || '').trim()
  if (description.length >= AI_CONTEXT_SKIP_IF_DESCRIPTION_CHARS) {
    return ''
  }

  const maxChars =
    params.profile === 'rich' ? AI_CONTEXT_MAX_CHARS : Math.min(300, AI_CONTEXT_MAX_CHARS)
  const capped = raw.length <= maxChars ? raw : `${raw.slice(0, maxChars)}…`
  return `- User Preferences/Context: ${capped}`
}

export function buildCompactZoneDefinitions(params: {
  workoutType: string
  sportSettings: any
  primaryMetric: string
  loadPreference: string
  ftp: number
  lthr: number
  workout?: { title?: string | null; description?: string | null }
  contextProfile?: StructureContextProfile
}) {
  const {
    workoutType,
    sportSettings,
    primaryMetric,
    loadPreference,
    ftp,
    lthr,
    workout,
    contextProfile = 'standard'
  } = params
  const parts: string[] = []
  const primaryLimit = contextProfile === 'minimal' ? 3 : 5
  const secondaryLimit = contextProfile === 'minimal' ? 2 : 3

  const isRowing = isRowingWorkoutType(workoutType)
  const rowingBandTable = isRowing ? buildRowingBandTable(sportSettings) : ''

  const addZones = (label: string, zones: any[], unit: string, limit: number) => {
    if (!Array.isArray(zones) || zones.length === 0) return
    const scopedZones = workout
      ? filterZonesForWorkout(zones, workout, limit)
      : zones.slice(0, limit)
    const compact = scopedZones.map((z: any) => `${z.name}: ${z.min}-${z.max}${unit}`).join(' | ')
    if (compact) parts.push(`${label}: ${compact}`)
  }

  if (primaryMetric === 'heartRate')
    addZones(`${workoutType} HR Zones`, sportSettings?.hrZones, ' bpm', primaryLimit)
  // The rowing band table replaces the stored power zones when a 2k is known.
  if (primaryMetric === 'power' && !rowingBandTable)
    addZones(`${workoutType} Power Zones`, sportSettings?.powerZones, ' W', primaryLimit)
  if (primaryMetric === 'pace')
    addZones(`${workoutType} Pace Zones`, sportSettings?.paceZones, ' m/s', primaryLimit)

  if (
    primaryMetric !== 'heartRate' &&
    Array.isArray(sportSettings?.hrZones) &&
    sportSettings.hrZones.length > 0
  ) {
    addZones(`${workoutType} HR Zones`, sportSettings.hrZones, ' bpm', secondaryLimit)
  }
  if (
    primaryMetric !== 'power' &&
    !rowingBandTable &&
    Array.isArray(sportSettings?.powerZones) &&
    sportSettings.powerZones.length > 0
  ) {
    addZones(`${workoutType} Power Zones`, sportSettings.powerZones, ' W', secondaryLimit)
  }
  if (
    primaryMetric !== 'pace' &&
    Array.isArray(sportSettings?.paceZones) &&
    sportSettings.paceZones.length > 0
  ) {
    addZones(`${workoutType} Pace Zones`, sportSettings.paceZones, ' m/s', secondaryLimit)
  }

  if (lthr) parts.push(`Reference LTHR: ${lthr} bpm`)
  if (rowingBandTable) parts.push(rowingBandTable)
  if (ftp && !isRowing) parts.push(`Reference FTP: ${ftp} W`)
  if (sportSettings?.thresholdPace) {
    const metersPerSecond = Number(sportSettings.thresholdPace)
    if (metersPerSecond > 0) {
      const secondsPerKm = 1000 / metersPerSecond
      const minutes = Math.floor(secondsPerKm / 60)
      const seconds = Math.round(secondsPerKm % 60)
      parts.push(
        `Reference Threshold Pace: ${metersPerSecond} m/s (${minutes}:${seconds
          .toString()
          .padStart(2, '0')}/km)`
      )
    }
  }
  parts.push(`Preferred Load Metric: ${loadPreference}`)
  if (sportSettings?.warmupTime) parts.push(`Default Warmup: ${sportSettings.warmupTime} min`)
  if (sportSettings?.cooldownTime) parts.push(`Default Cooldown: ${sportSettings.cooldownTime} min`)

  return parts.join('\n')
}

export function buildRunPaceUnitInstruction(targetFormatPolicy: TargetFormatPolicy): string {
  return targetFormatPolicy.pace.mode === 'absolutePace'
    ? 'Use pace.units="/km" with decimal minute values (5.33-5.67 for 5:20-5:40/km) when absolute pace is requested.'
    : 'Use heartRate.units="LTHR" and pace.units="Pace" for percentage targets.'
}

export function isStrengthWorkoutType(workoutType: unknown): boolean {
  const normalized = String(workoutType || '')
    .trim()
    .toLowerCase()
  return normalized.includes('gym') || normalized.includes('weight')
}

export function buildLegacyStructureJsonRules(workoutType: unknown): string {
  if (isStrengthWorkoutType(workoutType)) {
    return `JSON RULES:
- Omit null/empty properties.
- Return a non-empty 'blocks' array; do not include top-level 'steps' or 'exercises'.
- Output valid JSON only.`
  }

  return `JSON RULES:
- Omit null/empty properties.
- Every step must have non-zero durationSeconds.
- Output valid JSON only.`
}

export function buildLegacyStructureInstructions(params: {
  workoutType: unknown
  durationMinutes: number
  mode: 'generate' | 'adjust'
  preserveExistingStructure?: boolean
  persona?: string
}): string {
  const durationMinutes = Math.max(1, Math.round(Number(params.durationMinutes) || 60))

  if (isStrengthWorkoutType(params.workoutType)) {
    const sessionIdentityLine =
      params.mode === 'adjust'
        ? 'Respect feedback; preserve the workout objective unless explicitly changed.'
        : params.preserveExistingStructure
          ? 'Regenerate while preserving session identity unless title/description require change.'
          : 'Build the session from scratch.'
    const coachLine =
      params.mode === 'adjust'
        ? 'coachInstructions: explain what changed and the key execution cue (2-3 sentences).'
        : `coachInstructions: 2-3 sentences${params.persona ? ` in "${params.persona}" tone` : ''}.`

    return `INSTRUCTIONS:
- Return native strength 'blocks' (warmup, single_exercise, superset, circuit, cooldown) totaling about ${durationMinutes} minutes.
- Each exercise inside a block is a step with setRows; loaded lifts need real sets/reps/load (not one long duration row).
- Do NOT return top-level interval-style 'steps' (Warmup/Active/Rest/Cooldown) or flat 'exercises'.
- ${sessionIdentityLine}
- description: complete sentences only. ${coachLine}`
  }

  if (params.mode === 'adjust') {
    return `INSTRUCTIONS:
- Create a NEW structure matching ${durationMinutes} minutes.
- Repeat blocks (loops with reps > 1) MUST contain non-zero recovery/rest steps between active work intervals.
- Respect feedback; preserve objective unless explicitly changed.
- In-session steps only. coachInstructions: what changed and why.`
  }

  return `INSTRUCTIONS:
- Create steps (Warmup, Intervals, Rest, Cooldown) matching ${durationMinutes} minutes.
- Repeat blocks (loops with reps > 1) MUST contain non-zero recovery/rest steps (e.g. Rest step between Active work intervals) instead of continuous work blocks.
- ${
    params.preserveExistingStructure
      ? 'Regenerate while preserving session identity unless title/description require change.'
      : 'Build the session from scratch.'
  }
- Every step needs an intent and valid primary target.
- description: complete sentences only. coachInstructions: 2-3 sentences${
    params.persona ? ` in "${params.persona}" tone` : ''
  }.
- In-session steps only; no stretching/mobility as steps.`
}

export function buildSportSpecificInstructions(params: {
  workoutType: string
  targetFormatPolicy: TargetFormatPolicy
  steadyTargetStyleRule: string
}): string {
  const workoutType = String(params.workoutType || '').toLowerCase()
  const isCycling = workoutType.includes('ride')
  const isRun = workoutType.includes('run')
  const isSwim = workoutType.includes('swim')
  const isStrength = isStrengthWorkoutType(params.workoutType)
  const runPaceUnitInstruction = buildRunPaceUnitInstruction(params.targetFormatPolicy)

  if (isRowingWorkoutType(params.workoutType)) {
    return `FOR ROWING (Concept2 erg unless the workout says on-water):
- Power: power.units="w", absolute watts from the rowing band table (based on the 2k). Never % of FTP.
- Every work step also gets its split /500m in targetSplit (e.g. "1:52.0/500m") and in the name, e.g. "4x500m @ 1:45.0 /500m · 302 W r28".
- Stroke rate goes in cadence as SPM (strokes per minute), not RPM: UT2 18-20, UT1 20-22, AT 22-26, TR 26-32, AN 32+; warmup/cooldown 18-20.
- Distance pieces are typical (8x500m, 4x1000m, 2x6000m): set distance (meters) and an estimated durationSeconds from the target split.
- Rest between pieces as Rest steps (easy paddle or full stop); repeat blocks MUST contain non-zero rest steps.
- No 2k on file: use heartRate or RPE with stroke rate. On-water: split, rate and HR lead; watts are erg-equivalent only.`
  }

  if (isCycling) {
    return `FOR CYCLING:
- Use % FTP for power (0.95 = 95%), power.units="%".
- Include cadence (RPM) on every step; vary cadence on focus steps.
- Use power ramps (start/end) for warmup/cooldown when appropriate.
- Repeat blocks (reps > 1) MUST contain non-zero recovery/rest steps between work intervals.
- Avoid repeated identical 20+ minute blocks unless repeats are requested.`
  }

  if (isRun) {
    return `FOR RUNNING:
- Include distance (meters) on every step; estimate from pace when duration-based.
- ${runPaceUnitInstruction}
- ${params.steadyTargetStyleRule}
- Repeat blocks (reps > 1) MUST contain non-zero recovery/rest steps between work sets.
- In-session segments only; no static stretching as steps.
- Respect quality spacing between hard efforts.`
  }

  if (isSwim) {
    return `FOR SWIMMING:
- Prefer distanceMeters; use stroke, equipment, sendoffSeconds, restSeconds, targetSplit, cssPercent when relevant.
- One intensity cue per step when possible; drills may omit targets if send-off/rest defines the task.
- Total session time must land near planned duration; sanity-check before returning.`
  }

  if (isStrength) {
    return `FOR STRENGTH:
- Return native 'blocks' with steps and setRows; not flat interval-style top-level steps.
- Loaded lifts use real sets/reps/load, not one long duration row.
- Block types: warmup, single_exercise, superset, circuit, cooldown.`
  }

  return `FOR THIS SPORT: use sport-relevant fields with clear work/recovery structure.`
}

export function buildStructureAiCallOptions(params: {
  attempt: number
  userId: string
  operation: string
  entityType: string
  entityId: string
  timeoutMs: number
}): LlmTrackingContext {
  const base: LlmTrackingContext = {
    userId: params.userId,
    operation: params.operation,
    entityType: params.entityType,
    entityId: params.entityId,
    maxRetries: 0,
    timeoutMs: params.timeoutMs
  }

  if (params.attempt === 1) {
    return { ...base, disableThinking: true }
  }

  return {
    ...base,
    thinkingLevelOverride: 'low'
  }
}

export function buildCorrectiveStructureRetryPrompt(params: {
  workout: { title?: string | null; type?: string | null; durationSec?: number | null }
  reason: string
  previousDraft?: unknown
  generatorMode: 'draft_json_v1' | 'legacy_json'
  extraInstructions?: string
}): string {
  const durationMinutes = Math.round(Number(params.workout.durationSec || 3600) / 60)
  const draftJson = params.previousDraft
    ? JSON.stringify(params.previousDraft, null, 2).slice(0, CORRECTIVE_DRAFT_JSON_MAX_CHARS)
    : null

  const schemaHint =
    params.generatorMode === 'draft_json_v1'
      ? 'Return compact JSON matching the draft schema (single target object per step).'
      : 'Return valid JSON matching the full structure schema.'

  return `Fix this ${params.workout.type || 'workout'} structure.

WORKOUT: ${params.workout.title || 'Untitled'} | ${durationMinutes} min

FAILURE: ${params.reason}
${params.extraInstructions ? `\n${params.extraInstructions}` : ''}
${draftJson ? `\nPREVIOUS DRAFT:\n${draftJson}\n` : ''}
Preserve valid steps where possible. ${schemaHint}`
}

export function buildDraftOutputRules(params: {
  preserveExistingStructure: boolean
  workoutType?: string
}): string {
  const percentRule = isRowingWorkoutType(params.workoutType)
    ? 'Rowing power uses absolute watts (units "w") with the split /500m in targetSplit; HR percentages use decimal fractions (0.80 LTHR).'
    : 'Percentages use decimal fractions (0.80 LTHR, 0.95 FTP).'
  return `- Return compact JSON only.
- Use ONE \`target\` object per step, never multiple metric objects.
- \`target.metric\` must be one of: power, heartRate, pace, rpe.
- Use \`target.units\` from: %, w, bpm, LTHR, Pace, /km.
- ${percentRule}
- Use \`durationSeconds\` for timed steps; \`distanceMeters\` when distance is central.
- Use nested \`steps\` plus \`reps\` for repeats. Interval repeat blocks (reps > 1) MUST contain non-zero recovery/rest steps between work steps (e.g. Rest steps or explicit restSeconds).
- Every step needs a clear purpose and \`intent\`.
- In-session steps only; no stretching/mobility as steps.
- Put recovery guidance in \`coachInstructions\`, not \`steps\`.
- ${params.preserveExistingStructure ? 'Preserve session identity unless the workout clearly requires change.' : 'Build the full session from scratch.'}`
}

export { formatCompactTargetingBlock }
