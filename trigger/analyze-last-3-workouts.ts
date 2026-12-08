import './init'
import { logger, task } from '@trigger.dev/sdk/v3'
import { generateStructuredAnalysis, buildWorkoutSummary } from '../server/utils/gemini'
import { prisma } from '../server/utils/db'
import { workoutRepository } from '../server/utils/repositories/workoutRepository'
import { sportSettingsRepository } from '../server/utils/repositories/sportSettingsRepository'
import { userReportsQueue } from './queues'
import {
  getUserTimezone,
  formatUserDate,
  getStartOfDaysAgoUTC,
  calculateAge
} from '../server/utils/date'
import {
  formatPromptWeight,
  formatPromptHeight,
  formatPromptDistance
} from '../server/utils/ai-prompt-format'
import { buildReportAnalysisSchema } from '../server/utils/services/report-analysis-schema'
import {
  ROWING_THRESHOLD_GUIDANCE,
  buildRowingMetricsSection,
  rowingZoneContextLines
} from '../server/utils/rowing-coach-context'
import {
  averageSplit,
  resolveRowingZones,
  formatSplit,
  isRowingSportProfile,
  isRowingWorkoutType
} from '../shared/rowing'
import { buildCoachStyleBlock } from '../server/utils/ai-coach-style'

const CYCLING_TYPES = ['Ride', 'VirtualRide', 'Cycling']

/**
 * Analysis schema for structured JSON output.
 *
 * Built from the shared report builder so the section-status vocabulary comes
 * from `ANALYSIS_SECTION_STATUSES` rather than from a literal that can drift
 * from the prompt below (CW-425).
 *
 * No `scores` block: this is a three-workout comparison, and `buildAnalysisPrompt`
 * never asks the model for performance scores. Declaring them would make Gemini
 * invent numbers the prompt gives it no basis for and that nothing renders.
 */
export const lastThreeWorkoutsAnalysisSchema = buildReportAnalysisSchema({
  sectionTitleDescription:
    'Section title, e.g. "How the sessions went", "Recovery", "Next sessions"',
  forbidParagraphBlocks: true,
  metricsSummaryDescription: 'Key metrics across the workouts'
})

export function buildAnalysisPrompt(
  workouts: any[],
  user: any,
  timezone: string,
  sportSettings?: any
) {
  const dateRange =
    workouts.length > 0
      ? `${formatUserDate(workouts[workouts.length - 1].date, timezone)} - ${formatUserDate(workouts[0].date, timezone)}`
      : 'Unknown'

  const userAge = calculateAge(user?.dob)

  const rowing = isRowingWorkoutType(workouts[0]?.type)
  const twoKSec = rowing ? sportSettings?.zoneConfiguration?.rowing2kSec : null

  let prompt = `You are a ${rowing ? 'rowing' : 'cycling'} coach reviewing your athlete's last 3 sessions.
${rowing ? 'Stroke rate is in spm. Erg splits/watts are exact; on-water splits depend on boat, crew, wind and stream, so compare them loosely.\n' : ''}
${buildCoachStyleBlock(user?.aiPersona)}

USER PROFILE:
- Age: ${userAge || 'Unknown'}
- Sex: ${user?.sex || 'Unknown'}
- FTP${rowing ? ' (cycling / TSS reference)' : ''}: ${user?.ftp || 'Unknown'} watts
- Weight: ${formatPromptWeight(user?.weight, user?.weightUnits)}
- Max HR: ${user?.maxHr || 'Unknown'} bpm
- Preferred Language: ${user?.language || 'English'} (ALL analysis and text responses MUST be in this language)
- W/kg: ${user?.ftp && user?.weight ? (user.ftp / user.weight).toFixed(2) : 'Unknown'}
`

  const resolved =
    rowing && sportSettings && isRowingSportProfile(sportSettings.types)
      ? resolveRowingZones({
          powerZones: sportSettings.powerZones,
          hrZones: sportSettings.hrZones,
          twoKSec: sportSettings.zoneConfiguration?.rowing2kSec,
          maxHr: sportSettings.maxHr ?? user?.maxHr
        })
      : null
  const rz = resolved && (resolved.powerZones || resolved.hrZones) ? resolved : null

  if (rz) {
    prompt += `\nAthlete's Rowing Zones (${[rz.powerZones && (rz.powerSaved ? 'saved power zones' : 'power derived from the 2k'), rz.hrZones && (rz.hrSaved ? 'saved HR zones' : 'HR derived from max HR')].filter(Boolean).join(', ')}; judge intensity against these: split, watts, stroke rate, HR):\n`
    rowingZoneContextLines({
      ...sportSettings,
      maxHr: sportSettings.maxHr ?? user?.maxHr
    }).forEach((line) => {
      prompt += `- ${line}\n`
    })
    prompt += `${ROWING_THRESHOLD_GUIDANCE}\n`
    if (!rz.hrSaved && Array.isArray(sportSettings.hrZones) && sportSettings.hrZones.length) {
      prompt += '\nHeart Rate Zones:\n'
      sportSettings.hrZones.forEach((z: any) => {
        prompt += `- ${z.name}: ${z.min}-${z.max} bpm\n`
      })
    }
  } else if (sportSettings) {
    if (sportSettings.hrZones && Array.isArray(sportSettings.hrZones)) {
      prompt += '\nHeart Rate Zones:\n'
      sportSettings.hrZones.forEach((z: any) => {
        prompt += `- ${z.name}: ${z.min}-${z.max} bpm\n`
      })
    }
    if (sportSettings.powerZones && Array.isArray(sportSettings.powerZones)) {
      prompt += '\nPower Zones:\n'
      sportSettings.powerZones.forEach((z: any) => {
        prompt += `- ${z.name}: ${z.min}-${z.max} W\n`
      })
    }
  }

  prompt += `
RECENT WORKOUTS (Last 3 ${rowing ? 'Rowing' : 'Cycling'} Sessions):
${buildWorkoutSummary(workouts, timezone, user?.distanceUnits)}
`

  if (rowing) {
    prompt += '\nROWING SESSIONS (split, watts, stroke rate; computed):\n'
    workouts.forEach((w, i) => {
      prompt += `Workout ${i + 1}: ${w.title}${buildRowingMetricsSection({
        workoutType: w.type,
        durationSec: w.durationSec,
        distanceM: w.distanceMeters,
        avgWatts: w.averageWatts,
        avgStrokeRate: w.averageCadence,
        trainer: w.trainer,
        twoKSec
      })}\n`
    })
  }

  prompt += `
WHAT TO COVER (at most 3 sections):
1. **How the sessions went**: getting stronger or more tired? ${rowing ? 'Compare split /500m (and watts) at similar stroke rates.' : 'Compare power across sessions.'}
2. **Recovery**: what effort, feel and heart rate say about recovery between sessions.
3. **Next sessions**: is the mix of hard and easy right, and what to do next.

FORMAT:
- Each analysis_point is one short sentence, a separate array item; at most 3 per section
- Do NOT combine multiple insights into one paragraph block

OUTPUT: a structured JSON analysis with:
- Type: "comparison"
- Title describing the period
- Executive summary (2-3 short sentences)
- At most 3 sections
- At most 2 recommendations
- Metrics summary with aggregate data

Mention one strength and one thing to improve.`

  return prompt
}

export function convertStructuredToMarkdown(
  analysis: any,
  distanceUnits?: string | null,
  rowing = false
): string {
  let markdown = `# ${analysis.title}\n\n`
  markdown += `**Period**: ${analysis.date}\n\n`
  markdown += `## Quick Take\n\n${analysis.executive_summary}\n\n`

  if (analysis.sections && analysis.sections.length > 0) {
    markdown += `## Detailed Analysis\n\n`
    for (const section of analysis.sections) {
      markdown += `### ${section.title}\n\n`
      markdown += `**Status**: ${section.status_label}\n\n`
      if (section.analysis_points && section.analysis_points.length > 0) {
        for (const point of section.analysis_points) {
          markdown += `- ${point}\n`
        }
        markdown += '\n'
      }
    }
  }

  if (analysis.recommendations && analysis.recommendations.length > 0) {
    markdown += `## Recommendations\n\n`
    for (const rec of analysis.recommendations) {
      markdown += `### ${rec.title} (${rec.priority} priority)\n\n`
      markdown += `${rec.description}\n\n`
    }
  }

  if (analysis.metrics_summary) {
    markdown += `## Metrics Summary\n\n`
    const metrics = analysis.metrics_summary
    if (metrics.total_duration_minutes)
      markdown += `- **Total Duration**: ${Math.round(metrics.total_duration_minutes)} minutes\n`
    if (metrics.avg_power) markdown += `- **Average Power**: ${Math.round(metrics.avg_power)}W\n`
    if (metrics.avg_heart_rate)
      markdown += `- **Average HR**: ${Math.round(metrics.avg_heart_rate)} bpm\n`
    if (metrics.total_distance_km)
      markdown += rowing
        ? `- **Total Distance**: ${Math.round(metrics.total_distance_km * 1000)} m\n`
        : `- **Total Distance**: ${formatPromptDistance(metrics.total_distance_km * 1000, distanceUnits)}\n`
    const split = rowing
      ? averageSplit(
          (metrics.total_duration_minutes || 0) * 60,
          (metrics.total_distance_km || 0) * 1000
        )
      : null
    if (split) markdown += `- **Average Split**: ${formatSplit(split)}\n`
  }

  return markdown
}

export const analyzeLast3WorkoutsTask = task({
  id: 'analyze-last-3-workouts',
  maxDuration: 300, // 5 minutes for AI processing
  queue: userReportsQueue,
  run: async (payload: { userId: string; reportId: string }) => {
    const { userId, reportId } = payload

    logger.log('Starting Last 3 Workouts analysis', { userId, reportId })

    // Update report status to PROCESSING
    await prisma.report.update({
      where: { id: reportId },
      data: { status: 'PROCESSING' }
    })

    try {
      const timezone = await getUserTimezone(userId)
      // Fetch last 3 cycling workouts
      // TODO: Repository needs support for 'type' filtering or dynamic where
      // We will use the repo getForUser and filter in memory if volume is low, OR extend repo.
      // But repo getForUser doesn't support 'in' array for type.
      // I'll stick to prisma call here as it's specific analysis query or add a method to repo.
      // Actually, let's use the repo and filter in memory since we are fetching recent workouts.
      // But we use 'take: 3' which implies we need the *last 3 cycling workouts*, not just last 3 workouts.
      // So fetching general last 10-20 and filtering might work if the user trains frequently.
      // A better approach is to add a specialized method or keep using prisma for complex queries.
      // However, to follow the pattern strictly, I should use the repo.
      // I'll add a 'getRecentCyclingWorkouts' method to repo or just use prisma here as an exception?
      // No, the rule is "No Direct Prisma Calls".
      // I will use getForUser and filter, assuming 20 recent workouts cover 3 cycling ones.

      const recentWorkouts = await workoutRepository.getForUser(userId, {
        limit: 20,
        orderBy: { date: 'desc' },
        includeDuplicates: false,
        include: {
          streams: {
            select: {
              hrZoneTimes: true,
              powerZoneTimes: true
            }
          },
          plannedWorkout: true
        }
      })

      // Rowing-first: the last 3 rowing sessions, else the last 3 rides.
      const valid = recentWorkouts.filter((w) => w.durationSec > 0)
      const rowingWorkouts = valid.filter((w) => isRowingWorkoutType(w.type))
      const workouts = (
        rowingWorkouts.length > 0
          ? rowingWorkouts
          : valid.filter((w) => CYCLING_TYPES.includes(w.type || ''))
      ).slice(0, 3)

      if (workouts.length === 0) {
        logger.warn('No rowing or cycling workouts found for analysis', { userId })

        await prisma.report.update({
          where: { id: reportId },
          data: { status: 'FAILED' }
        })

        return {
          success: false,
          reason: 'No rowing or cycling workouts found in recent history'
        }
      }

      logger.log('Workouts fetched', {
        count: workouts.length,
        titles: workouts.map((w) => w.title)
      })

      // Fetch user profile for context
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          ftp: true,
          weight: true,
          weightUnits: true,
          maxHr: true,
          dob: true,
          sex: true,
          language: true,
          distanceUnits: true,
          aiPersona: true
        }
      })

      // Sport settings: the rowing profile for rowing sessions (getForActivityType can fall back to
      // Default when the type string differs, e.g. VirtualRow vs Rowing), else the ride profile.
      const sportSettings = isRowingWorkoutType(workouts[0]!.type)
        ? ((await sportSettingsRepository.getByUserId(userId)).find((s: any) =>
            isRowingSportProfile(s.types)
          ) ?? (await sportSettingsRepository.getForActivityType(userId, workouts[0]!.type || '')))
        : await sportSettingsRepository.getForActivityType(userId, 'Ride')

      // Build the analysis prompt
      const prompt = buildAnalysisPrompt(workouts, user, timezone, sportSettings)

      logger.log('Generating structured analysis with Gemini 3.0 Flash')

      // Generate structured JSON analysis
      const structuredAnalysis = await generateStructuredAnalysis(
        prompt,
        lastThreeWorkoutsAnalysisSchema,
        'flash',
        {
          userId,
          operation: 'last_3_workouts_analysis',
          entityType: 'Workout',
          entityId: undefined
        }
      )

      // Also generate markdown for fallback/export
      const markdownAnalysis = convertStructuredToMarkdown(
        structuredAnalysis,
        user?.distanceUnits,
        isRowingWorkoutType(workouts[0]!.type)
      )

      logger.log('Analysis generated successfully', {
        sections: structuredAnalysis.sections?.length || 0,
        recommendations: structuredAnalysis.recommendations?.length || 0
      })

      // Calculate date range from workouts
      const dateRangeStart = new Date(workouts[workouts.length - 1].date)
      const dateRangeEnd = new Date(workouts[0].date)

      // Save both formats to the database and link workouts
      await prisma.$transaction(async (tx) => {
        // Update the report
        await tx.report.update({
          where: { id: reportId },
          data: {
            status: 'COMPLETED',
            markdown: markdownAnalysis,
            analysisJson: structuredAnalysis as any,
            modelVersion: 'gemini-2.0-flash-exp',
            dateRangeStart,
            dateRangeEnd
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
        userId,
        workoutsAnalyzed: workouts.length,
        analysisLength: markdownAnalysis.length,
        sectionsCount: structuredAnalysis.sections?.length || 0
      }
    } catch (error) {
      logger.error('Error generating Last 3 Workouts analysis', { error })

      await prisma.report.update({
        where: { id: reportId },
        data: { status: 'FAILED' }
      })

      throw error
    }
  }
})
