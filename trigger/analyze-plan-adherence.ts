import './init'
import { logger, task } from '@trigger.dev/sdk/v3'
import { generateStructuredAnalysis } from '../server/utils/gemini'
import { prisma } from '../server/utils/db'
import { attachStreamToWorkout } from '../server/utils/repositories/workoutStreamRepository'
import { userReportsQueue } from './queues'
import { queueWorkoutInsightEmail } from '../server/utils/workout-insight-email'
import { formatStructuredPlanForPrompt } from './utils/planned-workout-targets'
import { sportSettingsRepository } from '../server/utils/repositories/sportSettingsRepository'
import { checkQuota } from '../server/utils/quotas/engine'
import {
  buildWorkoutAnalysisFactsV2,
  formatActualIntervalsForPrompt,
  getActualIntervalsSourceForAnalysis
} from '../server/utils/workout-analysis-facts'
import {
  ROWING_THRESHOLD_GUIDANCE,
  buildRowingMetricsSection,
  rowingZoneContextLines
} from '../server/utils/rowing-coach-context'
import { resolveRowingZones, isRowingSportProfile, isRowingWorkoutType } from '../shared/rowing'
import { buildCoachStyleBlock, PLAIN_SCHEMA_HINT } from '../server/utils/ai-coach-style'

interface AdherenceAnalysis {
  overallScore: number
  intensityScore: number
  durationScore: number
  executionScore: number
  cadenceScore: number
  summary: string
  deviations: Array<{
    metric: string
    planned: string
    actual: string
    deviation: string
    impact: string
  }>
  recommendations: string[]
}

const adherenceSchema = {
  type: 'object',
  properties: {
    overallScore: { type: 'integer', description: '0-100 score of overall adherence' },
    intensityScore: { type: 'integer', description: '0-100 score for intensity adherence' },
    durationScore: { type: 'integer', description: '0-100 score for duration adherence' },
    executionScore: { type: 'integer', description: '0-100 score for structured execution' },
    cadenceScore: { type: 'integer', description: '0-100 score for cadence adherence' },
    summary: {
      type: 'string',
      description: `1-2 plain sentences, e.g. 'You rowed 8 minutes shorter than planned but hit the target pace.' ${PLAIN_SCHEMA_HINT}`
    },
    deviations: {
      type: 'array',
      description: 'At most 3, the deviations that mattered most',
      maxItems: 3,
      items: {
        type: 'object',
        properties: {
          metric: {
            type: 'string',
            description: 'Plain name, e.g. "Duration", "Pace", "Stroke rate"'
          },
          planned: { type: 'string' },
          actual: { type: 'string' },
          deviation: { type: 'string', description: "e.g. '+15%'" },
          impact: {
            type: 'string',
            description: `What it means for the athlete, one short sentence. ${PLAIN_SCHEMA_HINT}`
          }
        }
      }
    },
    recommendations: {
      type: 'array',
      items: { type: 'string', description: `One short, concrete tip. ${PLAIN_SCHEMA_HINT}` }
    }
  },
  required: ['overallScore', 'summary', 'deviations']
}

const PLAN_ADHERENCE_AI_TIMEOUT_MS = 60_000

export function buildPlanAdherencePrompt(workout: any, plan: any, sportSettings?: any): string {
  const structuredPlan = formatStructuredPlanForPrompt(plan.structuredWorkout, {
    ftp: workout.ftp || sportSettings?.ftp || workout.user?.ftp || null
  })
  const actualIntervals = formatActualIntervalsForPrompt(workout, plan)
  const actualIntervalsSource = getActualIntervalsSourceForAnalysis(workout, plan)
  const adherenceFacts = buildWorkoutAnalysisFactsV2({
    workout,
    sportSettings,
    plannedWorkout: plan,
    userProfile: {
      language: workout.user?.language || null
    }
  }).adherence
  const rowing = isRowingWorkoutType(workout.type || plan.type)
  const resolved =
    rowing && isRowingSportProfile(sportSettings?.types)
      ? resolveRowingZones({
          powerZones: sportSettings.powerZones,
          hrZones: sportSettings.hrZones,
          twoKSec: sportSettings.zoneConfiguration?.rowing2kSec,
          maxHr: sportSettings.maxHr
        })
      : null
  const rz = resolved && (resolved.powerZones || resolved.hrZones) ? resolved : null
  const cadenceUnit = rowing ? 'spm' : 'rpm'
  const actualIntervalsSourceLabel =
    actualIntervalsSource === 'detected'
      ? 'stream-detected intervals (fallback because synced interval blocks were missing or weak)'
      : actualIntervalsSource === 'raw'
        ? 'synced raw intervals'
        : 'none'

  let zoneDefinitions = ''
  if (sportSettings) {
    zoneDefinitions += `\n      ## Defined Training Zones (Reference)\n`
    if (sportSettings.ftp) zoneDefinitions += `      - **FTP**: ${sportSettings.ftp} W\n`
    if (sportSettings.lthr) zoneDefinitions += `      - **LTHR**: ${sportSettings.lthr} bpm\n`

    if (rz) {
      zoneDefinitions += `      - **Athlete's Rowing Zones** (${[rz.powerZones && (rz.powerSaved ? 'saved power zones' : 'power derived from the 2k'), rz.hrZones && (rz.hrSaved ? 'saved HR zones' : 'HR derived from max HR')].filter(Boolean).join(', ')}; judge intensity against these: split, watts, stroke rate, HR):\n`
      rowingZoneContextLines(sportSettings).forEach((line) => {
        zoneDefinitions += `        - ${line}\n`
      })
      zoneDefinitions += `${ROWING_THRESHOLD_GUIDANCE}\n`
    }
    if (!rz?.hrSaved && Array.isArray(sportSettings.hrZones) && sportSettings.hrZones.length) {
      zoneDefinitions += '      - **Heart Rate Zones**:\n'
      sportSettings.hrZones.forEach((z: any) => {
        zoneDefinitions += `        - ${z.name}: ${z.min}-${z.max} bpm\n`
      })
    }

    if (!rz && sportSettings.powerZones && Array.isArray(sportSettings.powerZones)) {
      zoneDefinitions += '      - **Power Zones**:\n'
      sportSettings.powerZones.forEach((z: any) => {
        zoneDefinitions += `        - ${z.name}: ${z.min}-${z.max} W\n`
      })
    }
  }

  const rowingSection = rowing
    ? buildRowingMetricsSection({
        workoutType: workout.type || plan.type,
        durationSec: workout.durationSec,
        distanceM: workout.distanceMeters,
        avgWatts: workout.averageWatts,
        avgStrokeRate: workout.averageCadence,
        trainer: workout.trainer,
        twoKSec: sportSettings?.zoneConfiguration?.rowing2kSec
      })
    : ''

  return `Analyze the adherence of this completed ${rowing ? 'rowing ' : ''}workout to the planned workout.${rowing ? '\n      This is a rowing session: express intensity as split /500m AND watts; cadence is stroke rate in spm.' : ''}
      
      PLANNED:
      - Title: ${plan.title}
      - Type: ${plan.type}
      - Duration: ${plan.durationSec ? Math.round(plan.durationSec / 60) + 'm' : 'N/A'}
      - TSS: ${plan.tss || 'N/A'}
      - Intensity: ${plan.workIntensity ? (plan.workIntensity * 100).toFixed(0) + '%' : 'N/A'}
      - Description: ${plan.description || 'N/A'}
      - Structured Plan:
      ${structuredPlan}
      
      COMPLETED:
      - Duration: ${Math.round(workout.durationSec / 60)}m
      - TSS: ${workout.tss || 'N/A'}
      - Avg Power: ${workout.averageWatts || 'N/A'}W
      - Avg Cadence: ${workout.averageCadence || 'N/A'}${cadenceUnit}
      - Norm Power: ${workout.normalizedPower || 'N/A'}W
      - Avg HR: ${workout.averageHr || 'N/A'}bpm
      - Description: ${workout.description || 'N/A'}
      ${rowingSection}
      ACTUAL INTERVALS:
      - Source: ${actualIntervalsSourceLabel}
      ${actualIntervals}

      DETECTED ADHERENCE FACTS:
      - Completion vs Plan: ${adherenceFacts.completionPct ?? 'N/A'}%
      - Duration vs Plan: ${adherenceFacts.durationVsPlanPct ?? 'N/A'}%
      - Work Interval Hit Rate: ${adherenceFacts.workIntervalHitRate ?? 'N/A'}%
      - Recovery Hit Rate: ${adherenceFacts.recoveryHitRate ?? 'N/A'}%
      - Cadence Hit Rate: ${adherenceFacts.cadenceHitRate ?? 'N/A'}%
      - Cadence Assessable: ${adherenceFacts.cadenceAssessable ? 'Yes' : 'No'}
      - Structure Matched: ${adherenceFacts.structureMatched ? 'Yes' : 'No'}
      - Execution Classification: ${adherenceFacts.executionClassification}
      ${zoneDefinitions}
      USER CONTEXT:
      - FTP${rowing ? ' (TSS reference)' : ''}: ${sportSettings?.ftp || workout.ftp || workout.user.ftp || 'N/A'}W
      - Preferred Language: ${workout.user.language || 'English'} (CRITICAL: ALL analysis, reasoning, summaries, and feedback MUST be written in this language)
      
      INSTRUCTIONS:
      1. Calculate an overall adherence score (0-100) based on how well the execution matched the plan.
      2. Analyze deviations in Duration, Intensity (Power/HR), and Structure.
      3. Provide specific feedback on what was missed or exceeded.
      4. Compare the "Structured Plan" steps against the "ACTUAL INTERVALS". Did they do the intervals?
      5. For planned intensity, trust numeric structured values (power/hr/pace) as source of truth. Do NOT infer targets from step names/titles.
      6. If actual intervals come from stream-detected fallback, treat them as the best available execution evidence rather than assuming the workout was unstructured.
      7. Cadence adherence is a first-class scoring dimension when cadence is prescribed. Score cadence directly using the detected cadence facts and actual interval cadence values, not the whole-workout average cadence alone.
      8. For steady cadence targets, treat +/- ${rowing ? '2 spm' : '5 rpm'} as on-target. For warmup/cooldown ramps, use a looser judgement based on average cadence and trend consistency.
      9. Weight the final adherence score approximately as: duration 25%, intensity 30%, execution 25%, cadence 20% when cadence is prescribed.
      10. "summary": 1-2 plain sentences for the athlete, e.g. "You rowed 8 minutes shorter than planned but hit the target pace."
      11. "deviations": at most 3, only the ones that matter. "impact" in plain words, e.g. "Less easy endurance work than planned", "Went harder than planned, so you may be more tired tomorrow".
      12. The scores use the detailed data above; the written fields must not repeat metric dumps (no TSS, NP, FTP, hit-rate percentages).

      ${buildCoachStyleBlock(workout.user?.aiPersona)}
      
      OUTPUT JSON matching the schema.`
}

export const analyzePlanAdherenceTask = task({
  id: 'analyze-plan-adherence',
  queue: userReportsQueue,
  maxDuration: 300,
  run: async (payload: { workoutId: string; plannedWorkoutId: string }) => {
    const { workoutId, plannedWorkoutId } = payload

    // Fetch data
    const [workoutRecord, plan] = await Promise.all([
      prisma.workout.findUnique({
        where: { id: workoutId },
        include: {
          user: { select: { ftp: true, aiPersona: true, language: true } }
        }
      }),
      prisma.plannedWorkout.findUnique({
        where: { id: plannedWorkoutId }
      })
    ])

    if (!workoutRecord || !plan) throw new Error('Workout or Plan not found')

    const workout = await attachStreamToWorkout(workoutRecord)

    // Fetch Sport Specific Settings (rowing: the rowing profile, since getForActivityType can fall
    // back to Default when the type string differs, e.g. VirtualRow vs Rowing)
    const sportSettings =
      (isRowingWorkoutType(workout.type)
        ? (await sportSettingsRepository.getByUserId(workout.userId)).find((s: any) =>
            isRowingSportProfile(s.types)
          )
        : null) ??
      (await sportSettingsRepository.getForActivityType(workout.userId, workout.type || ''))

    // Create/Update initial adherence record
    await prisma.planAdherence.upsert({
      where: { workoutId },
      create: {
        workoutId,
        plannedWorkoutId,
        analysisStatus: 'PROCESSING'
      },
      update: {
        analysisStatus: 'PROCESSING'
      }
    })

    try {
      try {
        await checkQuota(workout.userId, 'workout_analysis')
      } catch (quotaError: any) {
        if (quotaError.statusCode === 429) {
          logger.warn('Plan adherence analysis quota exceeded', {
            userId: workout.userId,
            workoutId
          })
          await prisma.planAdherence.update({
            where: { workoutId },
            data: {
              analysisStatus: 'QUOTA_EXCEEDED',
              summary: 'Workout analysis quota exceeded.'
            }
          })
          return { success: false, reason: 'QUOTA_EXCEEDED' }
        }
        throw quotaError
      }

      const prompt = buildPlanAdherencePrompt(workout, plan, sportSettings)

      const analysis = await generateStructuredAnalysis<AdherenceAnalysis>(
        prompt,
        adherenceSchema,
        'flash',
        {
          userId: workout.userId,
          operation: 'analyze_plan_adherence',
          entityType: 'PlanAdherence',
          entityId: workoutId,
          timeoutMs: PLAN_ADHERENCE_AI_TIMEOUT_MS
        }
      )

      // Save results
      await prisma.planAdherence.update({
        where: { workoutId },
        data: {
          overallScore: analysis.overallScore,
          intensityScore: analysis.intensityScore,
          durationScore: analysis.durationScore,
          executionScore: analysis.executionScore,
          cadenceScore: analysis.cadenceScore,
          summary: analysis.summary,
          deviations: analysis.deviations?.slice(0, 3),
          recommendations: analysis.recommendations,
          analysisStatus: 'COMPLETED',
          analyzedAt: new Date(),
          modelVersion: 'gemini-2.0-flash'
        }
      })

      try {
        const emailResult = await queueWorkoutInsightEmail({
          workoutId,
          triggerType: 'on-adherence-ready',
          adherenceSummary: analysis.summary,
          adherenceScore: analysis.overallScore
        })
        logger.log('Workout insight email decision (adherence-ready)', {
          workoutId,
          emailResult
        })
      } catch (emailError) {
        logger.warn('Failed to trigger adherence insight email', { workoutId, error: emailError })
      }

      return { success: true, workoutId }
    } catch (error: any) {
      logger.error('Plan adherence analysis failed', { error })

      await prisma.planAdherence.update({
        where: { workoutId },
        data: {
          analysisStatus: 'FAILED',
          summary: 'Analysis failed: ' + error.message
        }
      })

      throw error
    }
  }
})
