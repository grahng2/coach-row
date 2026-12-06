import { prisma as globalPrisma } from '../db'
import { findPeakEfforts } from '../interval-detection'
import { logger } from '@trigger.dev/sdk/v3'
import { workoutStreamRepository } from '../repositories/workoutStreamRepository'
import { isRowingWorkoutType } from '../../../shared/rowing'

const RUN_TARGETS = [
  { dist: 400, label: '400m', type: 'RUN_400M' },
  { dist: 1000, label: '1km', type: 'RUN_1K' },
  { dist: 1609, label: '1mi', type: 'RUN_1MI' },
  { dist: 5000, label: '5km', type: 'RUN_5K' },
  { dist: 10000, label: '10km', type: 'RUN_10K' },
  { dist: 21097, label: 'Half Marathon', type: 'RUN_HM' },
  { dist: 42195, label: 'Marathon', type: 'RUN_MARATHON' }
]

// Standard Concept2 ranked distances.
const ROW_TARGETS = [
  { dist: 500, label: '500m', type: 'ROW_500M' },
  { dist: 1000, label: '1k', type: 'ROW_1K' },
  { dist: 2000, label: '2k', type: 'ROW_2K' },
  { dist: 5000, label: '5k', type: 'ROW_5K' },
  { dist: 6000, label: '6k', type: 'ROW_6K' },
  { dist: 10000, label: '10k', type: 'ROW_10K' }
]

const ROW_TIME_TARGETS = [
  { sec: 30 * 60, label: '30min', type: 'ROW_30MIN' },
  { sec: 60 * 60, label: '60min', type: 'ROW_60MIN' }
]

export interface PersonalBestCandidate {
  type: string
  category: 'ROW' | 'RUN' | 'CYCLE' | 'SWIM' | 'OTHER'
  value: number
  unit: string
  label: string
  metadata?: any
}

export const pbDetectionService = {
  /**
   * Analyze a workout's streams to detect new Personal Bests
   */
  async detectPBs(workoutOrId: string | any, prismaOverride?: any) {
    const prisma = prismaOverride || globalPrisma
    let workout: any

    if (typeof workoutOrId === 'string') {
      workout = await prisma.workout.findUnique({
        where: { id: workoutOrId },
        include: {
          user: true
        }
      })
      if (workout) {
        workout.streams = await workoutStreamRepository.findByWorkoutId(workoutOrId)
      }
    } else {
      workout = workoutOrId
      // Ensure streams are loaded if passed as object
      if (!workout.streams && workout.id) {
        workout.streams = await workoutStreamRepository.findByWorkoutId(workout.id)
      }
    }

    if (!workout || !workout.streams || (!workout.user && !workout.userId)) {
      return null
    }

    const userId = workout.userId || workout.user?.id
    if (!userId) return null

    const candidates: PersonalBestCandidate[] = []
    const workoutType = (workout.type || '').toLowerCase()
    const isRow = isRowingWorkoutType(workout.type)
    const isRun = !isRow && workoutType.includes('run')
    const isBike =
      !isRow &&
      (workoutType.includes('ride') ||
        workoutType.includes('bike') ||
        workoutType.includes('cycle'))
    const category = isRow ? 'ROW' : isBike ? 'CYCLE' : isRun ? 'RUN' : 'OTHER'

    const commonMetadata = {
      avgHr: workout.averageHr,
      avgCadence: workout.averageCadence,
      maxHr: workout.maxHr,
      maxCadence: workout.maxCadence
    }

    // 1. POWER PEAKS (Cycling or Running with Power)
    if (
      workout.streams.watts &&
      Array.isArray(workout.streams.watts) &&
      Array.isArray(workout.streams.time)
    ) {
      const powerPeaks = findPeakEfforts(
        workout.streams.time as number[],
        workout.streams.watts as number[],
        'power'
      )

      for (const peak of powerPeaks) {
        // Erg watts aren't comparable to bike watts: own types so a row never overwrites POWER_*.
        candidates.push({
          type: `${isRow ? 'ROW_POWER' : 'POWER'}_${peak.duration_label.toUpperCase()}`,
          category,
          value: peak.value,
          unit: 'W',
          label: `Peak ${peak.duration_label} ${isRow ? 'Rowing ' : ''}Power`,
          metadata: commonMetadata
        })
      }
    }

    // 2. RUNNING / ROWING PACE PEAKS (Distance-based)
    if (
      (isRun || isRow) &&
      workout.streams.distance &&
      Array.isArray(workout.streams.distance) &&
      Array.isArray(workout.streams.time)
    ) {
      const pacePBs = this.findFastestDistanceSegments(
        workout.streams.time as number[],
        workout.streams.distance as number[],
        isRow ? ROW_TARGETS : RUN_TARGETS,
        category
      )
      if (isRow) {
        pacePBs.push(
          ...this.findLongestTimeSegments(
            workout.streams.time as number[],
            workout.streams.distance as number[]
          )
        )
      }
      pacePBs.forEach((p) => (p.metadata = commonMetadata))
      candidates.push(...pacePBs)
    }

    // 3. ELEVATION PEAKS
    if (!isRow && workout.elevationGain && workout.elevationGain > 0) {
      candidates.push({
        type: 'ELEVATION_GAIN',
        category,
        value: workout.elevationGain,
        unit: 'm',
        label: 'Max Elevation Gain',
        metadata: commonMetadata
      })
    }

    // 4. PROCESS CANDIDATES
    const achievements: any[] = []

    for (const candidate of candidates) {
      const isNewBest = await this.processCandidate(
        userId,
        workout.id,
        workout.date,
        candidate,
        prisma
      )
      if (isNewBest) {
        achievements.push(candidate)
      }
    }

    return achievements
  },

  /**
   * Find fastest time for standard distances (m)
   */
  findFastestDistanceSegments(
    times: number[],
    distances: number[],
    targets = RUN_TARGETS,
    category: PersonalBestCandidate['category'] = 'RUN'
  ): PersonalBestCandidate[] {
    const results: PersonalBestCandidate[] = []
    const maxWorkoutDist = distances[distances.length - 1] || 0

    for (const target of targets) {
      if (maxWorkoutDist < target.dist) continue

      let minTime = Infinity
      let startPtr = 0

      for (let endPtr = 0; endPtr < distances.length; endPtr++) {
        // Move start pointer forward until distance is exactly or just under target
        while (distances[endPtr]! - distances[startPtr]! > target.dist) {
          // Pro-rate to the exact target distance (samples rarely land on it; rowing PBs are in tenths).
          const duration =
            ((times[endPtr]! - times[startPtr]!) * target.dist) /
            (distances[endPtr]! - distances[startPtr]!)
          if (duration < minTime) {
            minTime = duration
          }
          startPtr++
        }

        // Final check for the segment ending at endPtr
        if (distances[endPtr]! - distances[startPtr]! >= target.dist * 0.998) {
          // 0.2% tolerance
          const duration =
            ((times[endPtr]! - times[startPtr]!) * target.dist) /
            (distances[endPtr]! - distances[startPtr]!)
          if (duration < minTime) minTime = duration
        }
      }

      if (minTime !== Infinity && minTime > 0) {
        results.push({
          type: target.type,
          category,
          value: minTime, // We store time (s) for pace PBs
          unit: 's',
          label: `Fastest ${target.label}`
        })
      }
    }

    return results
  },

  /**
   * Longest distance (m) covered in a fixed time (Concept2 30min / 60min). Unit 'm', higher is better.
   */
  findLongestTimeSegments(times: number[], distances: number[]): PersonalBestCandidate[] {
    const results: PersonalBestCandidate[] = []
    const total = (times[times.length - 1] ?? 0) - (times[0] ?? 0)

    for (const target of ROW_TIME_TARGETS) {
      if (total < target.sec * 0.998) continue
      let best = 0
      let endPtr = 0
      for (let startPtr = 0; startPtr < times.length; startPtr++) {
        while (endPtr + 1 < times.length && times[endPtr + 1]! - times[startPtr]! <= target.sec) {
          endPtr++
        }
        if (times[endPtr]! - times[startPtr]! < target.sec * 0.998) break
        best = Math.max(best, distances[endPtr]! - distances[startPtr]!)
      }
      if (best > 0) {
        results.push({
          type: target.type,
          category: 'ROW',
          value: Math.round(best),
          unit: 'm',
          label: `Longest ${target.label}`
        })
      }
    }
    return results
  },

  /**
   * Check if a candidate beats the current record and save it
   */
  async processCandidate(
    userId: string,
    workoutId: string,
    date: Date,
    candidate: PersonalBestCandidate,
    prismaOverride?: any
  ): Promise<boolean> {
    const prisma = prismaOverride || globalPrisma
    const existing = await prisma.personalBest.findUnique({
      where: {
        userId_type: {
          userId,
          type: candidate.type
        }
      }
    })

    // For Power and Elevation, HIGHER is better
    // For Pace/Time (unit: 's'), LOWER is better
    const isPace = candidate.unit === 's'
    const isValueImprovement =
      !existing || (isPace ? candidate.value < existing.value : candidate.value > existing.value)

    // Also update if it's the SAME workout but metadata is missing (backfill case)
    const isSameWorkoutBackfill =
      existing && existing.workoutId === workoutId && (!existing.metadata || candidate.metadata)

    if (isValueImprovement || isSameWorkoutBackfill) {
      await prisma.personalBest.upsert({
        where: {
          userId_type: {
            userId,
            type: candidate.type
          }
        },
        update: {
          value: candidate.value,
          workoutId,
          date,
          category: candidate.category,
          unit: candidate.unit,
          metadata: candidate.metadata
        },
        create: {
          userId,
          type: candidate.type,
          category: candidate.category,
          value: candidate.value,
          unit: candidate.unit,
          workoutId,
          date,
          metadata: candidate.metadata
        }
      })

      // Log achievement to MetricHistory
      await prisma.metricHistory.create({
        data: {
          userId,
          type: `PB_${candidate.type}`,
          value: candidate.value,
          oldValue: existing?.value || null,
          workoutId,
          source: 'AUTOMATIC',
          date,
          notes: `New Personal Best: ${candidate.label}`
        }
      })

      return true
    }

    return false
  }
}
