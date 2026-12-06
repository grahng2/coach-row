import { defineEventHandler, createError, getRouterParam, getQuery } from 'h3'
import { getServerSession } from '../../../utils/session'
import { prisma } from '../../../utils/db'
import { attachStreamToWorkout } from '../../../utils/repositories/workoutStreamRepository'
import { sportSettingsRepository } from '../../../utils/repositories/sportSettingsRepository'
import { calculateRollingNormalizedPower } from '../../../utils/power-metrics'
import {
  findPeakEfforts,
  calculateHeartRateRecovery,
  calculateAerobicDecoupling,
  calculateCoastingStats,
  detectSurgesAndFades,
  calculateRecoveryRateTrend
} from '../../../utils/interval-detection'
import { storedLapsOnlyResponse } from '../../../utils/workout-laps'
import { resolveWorkoutIntervals } from '../../../utils/workout-intervals'
import {
  calculateWPrimeBalance,
  calculateEfficiencyFactorDecay,
  calculateQuadrantAnalysis,
  calculateFatigueSensitivity,
  calculateStabilityMetrics
} from '../../../utils/performance-metrics'

defineRouteMeta({
  openAPI: {
    tags: ['Workouts'],
    summary: 'Get workout intervals',
    description:
      'Detects and analyzes intervals within a workout based on power, pace, or heart rate.',
    inputSchema: [
      {
        name: 'id',
        in: 'path',
        required: true,
        schema: { type: 'string' }
      },
      {
        name: 'debug',
        in: 'query',
        required: false,
        schema: { type: 'boolean' }
      }
    ],
    responses: {
      200: {
        description: 'Success',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                hasData: { type: 'boolean' },
                detectionMetric: { type: 'string', nullable: true },
                intervals: { type: 'array' },
                peaks: { type: 'object' },
                recovery: { type: 'object', nullable: true },
                advanced: { type: 'object' },
                chartData: { type: 'object' },
                audit: { type: 'object', nullable: true },
                message: { type: 'string', nullable: true }
              }
            }
          }
        }
      },
      401: { description: 'Unauthorized' },
      404: { description: 'Workout not found' }
    }
  }
})

export default defineEventHandler(async (event) => {
  const session = await getServerSession(event)
  if (!session?.user?.email) {
    throw createError({
      statusCode: 401,
      message: 'Unauthorized'
    })
  }

  const workoutId = getRouterParam(event, 'id')
  const query = getQuery(event)
  const isDebug = query.debug === 'true' || query.debug === true

  if (!workoutId) {
    throw createError({
      statusCode: 400,
      message: 'Workout ID is required'
    })
  }

  // Get user with integration profile settings if needed
  const user = await prisma.user.findUnique({
    where: { email: session.user.email },
    select: {
      id: true,
      ftp: true,
      maxHr: true,
      lthr: true,
      email: true
    }
  })

  if (!user) {
    throw createError({
      statusCode: 404,
      message: 'User not found'
    })
  }

  const workoutRecord = await prisma.workout.findFirst({
    where: {
      id: workoutId,
      userId: user.id
    },
    include: {
      plannedWorkout: true
    }
  })

  if (!workoutRecord) {
    throw createError({
      statusCode: 404,
      message: 'Workout not found'
    })
  }

  const workout = await attachStreamToWorkout(workoutRecord)

  // Athlete-level reference values (FTP / max HR / threshold pace) for the sport of this
  // workout. Detection needs these so work reps can be separated from recovery blocks.
  const sportSettings = await sportSettingsRepository.getForActivityType(
    user.id,
    workout.type || ''
  )

  // Check if workout has stream data
  // Workouts without streams (e.g. logged manually from a PM5 photo) still list their stored laps.
  if (!workout.streams) {
    console.log(`[Intervals API] Workout ${workoutId} has no streams relation`)
    return (
      storedLapsOnlyResponse(workout.rawJson) || {
        hasData: false,
        message: 'No timeline data available for this workout',
        intervals: [],
        peaks: { power: [], heartrate: [], pace: [] },
        recovery: null,
        detectionMetric: null
      }
    )
  }

  const resolved = resolveWorkoutIntervals(workout, sportSettings, user)
  if (!resolved) {
    return (
      storedLapsOnlyResponse(workout.rawJson) || {
        hasData: false,
        message: 'No time stream available',
        intervals: [],
        peaks: { power: [], heartrate: [], pace: [] },
        recovery: null,
        detectionMetric: null
      }
    )
  }
  const {
    time,
    wattsStream,
    hrStream,
    cadenceStream,
    velocityStream,
    hasWatts,
    hasHr,
    hasCadence,
    calculationFtp,
    calculationThresholdPace,
    syncedIntervals,
    plannedSteps,
    detectedEngineIntervals,
    autoDetectionMetric,
    arbitratedSource,
    useDetectedIntervals,
    finalIntervals,
    detectionMetric,
    enrich,
    enrichedIntervals
  } = resolved

  // 2. PEAKS & RECOVERY
  const peakPower = hasWatts ? findPeakEfforts(time, wattsStream!, 'power') : []
  const peakHr = hasHr ? findPeakEfforts(time, hrStream!, 'heartrate') : []
  const peakPace = velocityStream ? findPeakEfforts(time, velocityStream!, 'pace') : []
  const hrRecovery = hasHr ? calculateHeartRateRecovery(time, hrStream!) : null

  // 3. ADVANCED METRICS
  const decoupling =
    workout.decoupling ??
    (hasWatts && hasHr
      ? (calculateAerobicDecoupling(time, wattsStream!, hrStream!) || 0) * 100
      : null)
  const coasting = hasWatts
    ? calculateCoastingStats(time, wattsStream!, cadenceStream || [], velocityStream || [])
    : null
  const surges = hasWatts ? detectSurgesAndFades(time, wattsStream!, calculationFtp) : []

  let wPrime = null
  if (hasWatts) {
    try {
      wPrime = calculateWPrimeBalance(wattsStream!, time, calculationFtp, 20000)
    } catch {
      // Calculation optional
    }
  }

  let efDecay = null
  if (hasWatts && hasHr) {
    try {
      efDecay = calculateEfficiencyFactorDecay(wattsStream!, hrStream!, time)
    } catch {
      // Calculation optional
    }
  }

  let quadrants = null
  if (hasWatts && hasCadence) {
    try {
      quadrants = calculateQuadrantAnalysis(wattsStream!, cadenceStream!, calculationFtp)
    } catch {
      // Calculation optional
    }
  }

  const fatigueSensitivity =
    hasWatts && hasHr ? calculateFatigueSensitivity(wattsStream!, hrStream!, time) : null
  const powerStability = hasWatts ? calculateStabilityMetrics(wattsStream!, finalIntervals) : null
  const paceStability =
    velocityStream && velocityStream.length > 0
      ? calculateStabilityMetrics(velocityStream!, finalIntervals)
      : null
  const recoveryTrend = hasHr ? calculateRecoveryRateTrend(time, hrStream!, finalIntervals) : []

  // 5. CHART DATA
  const sampleRate = Math.max(1, Math.floor(time.length / 2000))
  const sample = (data: number[]) => (data ? data.filter((_, i) => i % sampleRate === 0) : [])

  const chartData: {
    time: number[]
    power: number[]
    smoothedPower: number[]
    heartrate: number[]
    cadence: number[]
    pace: number[]
    wPrime: number[]
    ef: number[]
    plannedPower?: number[]
  } = {
    time: sample(time),
    power: hasWatts ? sample(wattsStream!) : [],
    smoothedPower: hasWatts ? sample(calculateRollingNormalizedPower(wattsStream!)) : [],
    heartrate: hasHr ? sample(hrStream!) : [],
    cadence: hasCadence ? sample(cadenceStream!) : [],
    pace: velocityStream ? sample(velocityStream!) : [],
    wPrime: wPrime ? sample(wPrime.wPrimeBalance) : [],
    ef: efDecay ? sample(efDecay.efStream) : []
  }

  // 6. DEBUG AUDIT OBJECT
  let audit = null
  if (isDebug) {
    const planned = workout.plannedWorkout?.structuredWorkout as any
    const plannedIntervals: any[] = []

    if (planned?.steps && Array.isArray(planned.steps)) {
      let cumulativeTime = 0
      planned.steps.forEach((step: any) => {
        const duration = step.durationSeconds || step.duration || 0
        const avg_power = step.power?.value ? step.power.value * calculationFtp : undefined

        plannedIntervals.push({
          type: step.type || 'WORK',
          label: step.name,
          start_time: cumulativeTime,
          end_time: cumulativeTime + duration,
          duration,
          avg_power,
          // Map indices if possible for highlighting, but planned don't have them
          // We can approximate based on 1Hz sampling for the audit view
          start_index: cumulativeTime,
          end_index: cumulativeTime + duration
        })
        cumulativeTime += duration
      })
    }

    audit = {
      detected: enrich(detectedEngineIntervals),
      synced: syncedIntervals, // Already enriched from rawJson usually
      planned: plannedIntervals,
      plannedRaw: planned,
      plannedTitle: workout.plannedWorkout?.title || null,
      calculationFtp,
      calculationThresholdPace: calculationThresholdPace ?? null,
      autoDetectionMetric,
      // Provenance of the segmentation the athlete is actually looking at (CW-430).
      // Debug-only on purpose: divergence between the two candidates is never surfaced to
      // athletes, it is only inspectable here when troubleshooting.
      intervalSource: {
        // What the chart rendered: provider laps ('raw') or our engine ('detected').
        chosen: useDetectedIntervals ? 'detected' : 'raw',
        // What the arbitration returned, or null when there was nothing to arbitrate
        // because one of the two candidate sets was empty.
        arbitrated: arbitratedSource,
        syncedCount: syncedIntervals.length,
        detectedCount: detectedEngineIntervals.length,
        // Arbitration can only score the candidates when a plan is linked; without one it
        // returns 'raw' by definition.
        planAvailable: plannedSteps.length > 0,
        plannedStepCount: plannedSteps.length,
        detectionMetric
      }
    }

    // Generate a planned power stream that matches the recorded time samples
    const plannedPowerStream = new Array(time.length).fill(null)
    if (plannedIntervals.length > 0) {
      plannedIntervals.forEach((p: any) => {
        for (let i = 0; i < time.length; i++) {
          const t = time[i]
          if (t !== undefined && t >= p.start_time && t <= p.end_time) {
            plannedPowerStream[i] = p.avg_power || 0
          }
        }
      })
      chartData.plannedPower = sample(plannedPowerStream)
    }
  }

  return {
    hasData: true,
    detectionMetric,
    timeLength: time.length,
    sampleRate,
    intervals: enrichedIntervals,
    peaks: {
      power: peakPower,
      heartrate: peakHr,
      pace: peakPace
    },
    recovery: hrRecovery,
    advanced: {
      decoupling,
      coasting,
      surges,
      wPrime,
      efDecay,
      quadrants,
      ftpUsed: calculationFtp,
      fatigueSensitivity,
      powerStability,
      paceStability,
      recoveryTrend
    },
    chartData,
    audit
  }
})
