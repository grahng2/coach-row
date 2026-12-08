import './init'
import { logger, task } from '@trigger.dev/sdk/v3'
import {
  generateStructuredAnalysis,
  buildWorkoutSummary,
  buildMetricsSummary
} from '../server/utils/gemini'
import { prisma } from '../server/utils/db'
import { workoutRepository } from '../server/utils/repositories/workoutRepository'
import { wellnessRepository } from '../server/utils/repositories/wellnessRepository'
import { userReportsQueue } from './queues'
import {
  getUserTimezone,
  getStartOfDaysAgoUTC,
  getEndOfDayUTC,
  formatUserDate,
  calculateAge
} from '../server/utils/date'
import { getUserAiSettings } from '../server/utils/ai-user-settings'
import { filterGoalsForContext, formatGoalForPrompt } from '../server/utils/goal-context'
import {
  formatPromptWeight,
  formatPromptHeight,
  formatPromptDistance
} from '../server/utils/ai-prompt-format'
import { bodyMetricResolver } from '../server/utils/services/bodyMetricResolver'
import {
  buildReportAnalysisSchema,
  REPORT_SCORE_SCALE_TEXT
} from '../server/utils/services/report-analysis-schema'
import { buildCoachStyleBlock, PLAIN_SCHEMA_HINT } from '../server/utils/ai-coach-style'
import { sportSettingsRepository } from '../server/utils/repositories/sportSettingsRepository'
import { rowingTestService } from '../server/utils/services/rowingTestService'
import { buildRowingAthleteContext } from '../server/utils/rowing-coach-context'
import {
  averageSplit,
  formatSplit,
  isRowingSportProfile,
  isRowingWorkoutType
} from '../shared/rowing'

/** Rowing volume for the period: metres, average split and duration-weighted watts/rate. */
export function buildRowingWeekTotals(
  workouts: {
    type?: string | null
    durationSec: number
    distanceMeters?: number | null
    averageWatts?: number | null
    averageCadence?: number | null
  }[]
): string {
  const rows = workouts.filter((w) => isRowingWorkoutType(w.type))
  if (!rows.length) return 'No rowing sessions this period.'
  const metres = rows.reduce((sum, w) => sum + (w.distanceMeters || 0), 0)
  const withDistance = rows.filter((w) => w.distanceMeters)
  const split = averageSplit(
    withDistance.reduce((sum, w) => sum + w.durationSec, 0),
    withDistance.reduce((sum, w) => sum + (w.distanceMeters || 0), 0)
  )
  const weighted = (key: 'averageWatts' | 'averageCadence') => {
    const valid = rows.filter((w) => w[key])
    const sec = valid.reduce((sum, w) => sum + w.durationSec, 0)
    return sec ? valid.reduce((sum, w) => sum + w[key]! * w.durationSec, 0) / sec : null
  }
  const watts = weighted('averageWatts')
  const rate = weighted('averageCadence')
  return [
    `- Sessions: ${rows.length}, ${Math.round(rows.reduce((sum, w) => sum + w.durationSec, 0) / 60)} min`,
    `- Total Distance: ${Math.round(metres)} m`,
    `- Average Split: ${formatSplit(split)}`,
    `- Average Power (time-weighted): ${watts ? `${Math.round(watts)} W` : 'N/A'}`,
    `- Average Stroke Rate (time-weighted): ${rate ? `${Math.round(rate)} spm` : 'N/A'}`
  ].join('\n')
}

/**
 * Analysis schema for structured JSON output.
 *
 * Built from the shared report builder so the section-status vocabulary and the
 * score bounds come from `ANALYSIS_SECTION_STATUSES` / `ANALYSIS_SCORE_MIN|MAX`
 * rather than from a literal that can drift from the prompt below (CW-425).
 * Only this report's copy is declared here.
 */
export const weeklyReportAnalysisSchema = buildReportAnalysisSchema({
  sectionTitleDescription:
    'Section title: "Your week", "How your body is handling it" or "Next week"',
  forbidParagraphBlocks: true,
  scores: {
    description: `Period performance scores on ${REPORT_SCORE_SCALE_TEXT} for tracking over time, each with a short plain explanation`,
    required: true,
    explanations: {
      overall: `1-2 sentences: how the week went overall and the one thing to do next week. ${PLAIN_SCHEMA_HINT}`,
      training_load: `1-2 sentences: was the amount and hardness of training right? ${PLAIN_SCHEMA_HINT}`,
      recovery: `1-2 sentences: is the body recovering well (sleep, recovery signals)? ${PLAIN_SCHEMA_HINT}`,
      progress: `1-2 sentences: is the athlete getting fitter or faster? ${PLAIN_SCHEMA_HINT}`,
      consistency: `1-2 sentences: did the athlete train regularly and as planned? ${PLAIN_SCHEMA_HINT}`
    }
  },
  metricsSummaryDescription: 'Key metrics across the period'
})

export const generateWeeklyReportTask = task({
  id: 'generate-weekly-report',
  maxDuration: 600, // 10 minutes for AI processing
  queue: userReportsQueue,
  run: async (payload: { userId: string; reportId: string }) => {
    const { userId, reportId } = payload

    logger.log('Starting weekly report generation', { userId, reportId })

    // Update report status
    await prisma.report.update({
      where: { id: reportId },
      data: { status: 'PROCESSING' }
    })

    try {
      // Calculate date range (last 7 days / previous week) based on user timezone
      const timezone = await getUserTimezone(userId)
      const startDate = getStartOfDaysAgoUTC(timezone, 7)
      const endDate = getEndOfDayUTC(timezone, new Date()) // End of "today" in local time

      logger.log('Fetching data', { startDate, endDate, timezone })

      // Fetch data (excluding duplicate workouts)
      const [workouts, metrics, user, rawActiveGoals] = await Promise.all([
        workoutRepository.getForUser(userId, {
          startDate,
          endDate,
          orderBy: { date: 'asc' },
          includeDuplicates: false
        }),
        wellnessRepository.getForUser(userId, {
          startDate,
          endDate,
          orderBy: { date: 'asc' }
        }),
        prisma.user.findUnique({
          where: { id: userId },
          select: {
            ftp: true,
            weight: true,
            weightUnits: true,
            weightSourceMode: true,
            height: true,
            heightUnits: true,
            maxHr: true,
            language: true,
            distanceUnits: true
          }
        }),
        prisma.goal.findMany({
          where: {
            userId,
            status: 'ACTIVE'
          }
        })
      ])
      const activeGoals = filterGoalsForContext(rawActiveGoals, timezone, endDate)

      logger.log('Data fetched', {
        workoutsCount: workouts.length,
        metricsCount: metrics.length,
        activeGoals: activeGoals.length
      })

      if (workouts.length === 0) {
        logger.warn('No workout data available for analysis', { userId, startDate })

        await prisma.report.update({
          where: { id: reportId },
          data: { status: 'FAILED' }
        })

        return {
          success: false,
          reason: 'No workout data available for analysis'
        }
      }

      const aiSettings = await getUserAiSettings(userId)
      logger.log('Using AI settings', {
        model: aiSettings.aiModelPreference,
        persona: aiSettings.aiPersona
      })

      // Build goals context
      let goalsContext = ''
      if (activeGoals.length > 0) {
        goalsContext = `

CURRENT GOALS (for context):
${activeGoals
  .map((g) => {
    const daysToTarget = g.targetDate
      ? Math.ceil((new Date(g.targetDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24))
      : null
    const daysToEvent = g.eventDate
      ? Math.ceil((new Date(g.eventDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24))
      : null

    let goalInfo = `- [${g.priority}] ${g.title} (${g.type})`
    if (g.description) goalInfo += ` - ${g.description}`
    const target = formatGoalForPrompt(g, timezone)
    if (target) goalInfo += ` | Target: ${target}`
    if (daysToTarget) goalInfo += ` | ${daysToTarget} days to target`
    if (daysToEvent) goalInfo += ` | Event in ${daysToEvent} days`

    return goalInfo
  })
  .join('\n')}
`
      }

      const effectiveWeight = await bodyMetricResolver.resolveEffectiveWeight(userId, {
        weight: user?.weight,
        weightSourceMode: user?.weightSourceMode,
        weightUnits: user?.weightUnits
      })

      const [sportSettings, rowingTests] = await Promise.all([
        sportSettingsRepository.getByUserId(userId),
        rowingTestService.list(userId).catch(() => [])
      ])
      const rowingProfile = sportSettings.find((s: any) => isRowingSportProfile(s.types))
      const rowingContext = buildRowingAthleteContext(
        {
          twoKSec: (rowingProfile?.zoneConfiguration as any)?.rowing2kSec ?? null,
          zoneConfiguration: rowingProfile?.zoneConfiguration,
          powerZones: (rowingProfile?.powerZones as any) ?? null,
          hrZones: (rowingProfile?.hrZones as any) ?? null,
          maxHr:
            rowingProfile?.maxHr ??
            sportSettings.find((s: any) => s.isDefault)?.maxHr ??
            user?.maxHr ??
            null,
          tests: rowingTests
        },
        { includeChatTools: false }
      )

      // Build prompt for structured analysis
      const prompt = `You are a rowing coach writing the athlete's weekly report for the previous week (last 7 days).
Coach Row is a rowing platform: treat the athlete as a rower (erg and/or on-water) and treat other sports as cross-training. For rowing workouts "cadence" is stroke rate in spm.

${buildCoachStyleBlock(aiSettings.aiPersona)}

Preferred Language: ${user?.language || 'English'} (CRITICAL: ALL analysis, summaries, and recommendations MUST be written in this language)

USER PROFILE:
- Weight: ${formatPromptWeight(effectiveWeight.value, user?.weightUnits)}
- Height: ${formatPromptHeight(user?.height, user?.heightUnits)}
- Max HR: ${user?.maxHr || 'Unknown'} bpm
- FTP (cycling, secondary): ${user?.ftp || 'Unknown'} watts
- W/kg (cycling, secondary): ${user?.ftp && effectiveWeight.value ? (user.ftp / effectiveWeight.value).toFixed(2) : 'Unknown'}
${rowingContext}
ROWING TOTALS (Last 7 days):
${buildRowingWeekTotals(workouts)}

WORKOUTS (Last 7 days):
${buildWorkoutSummary(workouts, undefined, user?.distanceUnits)}

DAILY METRICS (Recovery & Sleep):
${metrics.length > 0 ? buildMetricsSummary(metrics) : 'No recovery data available'}
${goalsContext}

REPORT INSTRUCTIONS:
Executive summary: 2-3 short sentences.
Then exactly these 3 sections, in this order:

1. **Your week**: what the athlete did (sessions, metres, how hard), and how rows went (split /500m, watts).
2. **How your body is handling it**: sleep, recovery signals and tiredness, in plain words.
3. **Next week**: what to keep and what to change.

For each section:
- Provide a status assessment (excellent/good/moderate/needs_improvement/poor)
- Give at most 3 short points (one sentence each, separate array items)
${activeGoals.length > 0 ? '- Mention progress toward an active goal where it matters' : ''}

Then give at most 2 recommendations: concrete things to do next week${activeGoals.length > 0 ? ' (a goal-related one if useful)' : ''}.

Finally, provide **Performance Scores** (1-10 scale for tracking progress over time):
- **Overall**: Holistic assessment of the training period quality
- **Training Load**: How well was training load managed and distributed?
- **Recovery**: Were recovery and adaptation adequate for the training stress?
- **Progress**: Evidence of improvement and positive adaptation
- **Consistency**: Training consistency and adherence to plan

Scoring Guidelines:
- 9-10: Exceptional period, elite-level execution
- 7-8: Strong period with minor areas to improve
- 5-6: Adequate but room for improvement
- 3-4: Needs work, several issues to address
- 1-2: Poor period, significant problems

Keep the persona voice throughout. Scores should realistically reflect the period's quality.`

      logger.log(`Generating structured report with Gemini (${aiSettings.aiModelPreference})`)

      // Generate structured analysis
      const analysisJson = await generateStructuredAnalysis<any>(
        prompt,
        weeklyReportAnalysisSchema,
        aiSettings.aiModelPreference,
        {
          userId,
          operation: 'weekly_report_generation',
          entityType: 'Report',
          entityId: reportId
        }
      )

      logger.log('Structured report generated successfully')

      // Save report with JSON structure, scores, and link workouts
      await prisma.$transaction(async (tx) => {
        // Update the report with scores and explanations
        await tx.report.update({
          where: { id: reportId },
          data: {
            status: 'COMPLETED',
            analysisJson: analysisJson as any,
            modelVersion: aiSettings.aiModelPreference,
            dateRangeStart: startDate,
            dateRangeEnd: endDate,
            // Store scores for easy querying and tracking
            overallScore: analysisJson.scores?.overall ?? null,
            trainingLoadScore: analysisJson.scores?.training_load ?? null,
            recoveryScore: analysisJson.scores?.recovery ?? null,
            progressScore: analysisJson.scores?.progress ?? null,
            consistencyScore: analysisJson.scores?.consistency ?? null,
            // Store explanations for user guidance
            trainingLoadExplanation: analysisJson.scores?.training_load_explanation ?? null,
            recoveryBalanceExplanation: analysisJson.scores?.recovery_explanation ?? null,
            progressTrendExplanation: analysisJson.scores?.progress_explanation ?? null,
            adaptationReadinessExplanation: analysisJson.scores?.consistency_explanation ?? null,
            injuryRiskExplanation: analysisJson.scores?.overall_explanation ?? null
          }
        })

        // Link the workouts to the report
        await tx.reportWorkout.createMany({
          data: workouts.map((workout) => ({
            reportId,
            workoutId: workout.id
          }))
        })
      })

      logger.log('Report saved to database with workout links', {
        workoutsLinked: workouts.length
      })

      return {
        success: true,
        reportId,
        userId
      }
    } catch (error) {
      logger.error('Error generating report', { error })

      await prisma.report.update({
        where: { id: reportId },
        data: {
          status: 'FAILED'
        }
      })

      throw error
    }
  }
})
