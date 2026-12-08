import { createError } from 'h3'
import { prisma } from './db'
import { trainingPlanRepository } from './repositories/trainingPlanRepository'
import { sportSettingsRepository } from './repositories/sportSettingsRepository'
import { dispatchTask } from './task-dispatcher'
import { getUserTimezone, getUserLocalDate } from './date'
import { buildTemplateStructureWriteData } from './canonical-planned-workout-write'
import { createPlannedWorkoutForUser, deletePlannedWorkoutForUser } from './planned-workout-service'

/**
 * Training-plan lifecycle (activate / abandon / delete / apply library template), shared by the
 * plan API routes and the chat tools. Errors are thrown as h3 errors (statusCode + message).
 */

/** Date-only UTC midnight from a date string; 400 if unparseable. */
export function normalizePlanStartDate(value: string) {
  const raw = new Date(value)
  if (Number.isNaN(raw.getTime())) {
    throw createError({ statusCode: 400, message: 'Invalid start date.' })
  }
  return new Date(Date.UTC(raw.getUTCFullYear(), raw.getUTCMonth(), raw.getUTCDate()))
}

/** Template workouts store a 0-6 (Mon-Sun) dayIndex; older ones only an epoch-ish date. */
const templateDayOffset = (workout: any) =>
  workout.dayIndex !== null && workout.dayIndex !== undefined
    ? workout.dayIndex
    : (() => {
        const jsDay = new Date(workout.date).getUTCDay() // 0=Sun, 1=Mon
        return jsDay === 0 ? 6 : jsDay - 1
      })()

const weeksBeforeBlock = (blocks: any[], order: number) =>
  blocks.reduce((sum, b) => (b.order < order ? sum + b.durationWeeks : sum), 0)

const planWithWorkouts = {
  blocks: {
    orderBy: { order: 'asc' },
    include: {
      weeks: {
        orderBy: { weekNumber: 'asc' },
        include: { workouts: true }
      }
    }
  }
} as const

export async function activateTrainingPlan(
  userId: string,
  planId: string,
  options: { startDate?: string; anchorWorkoutIds?: string[] } = {}
) {
  const plan: any = await trainingPlanRepository.getById(planId, userId, {
    include: planWithWorkouts as any
  })
  if (!plan) throw createError({ statusCode: 404, message: 'Plan not found' })

  if (plan.status !== 'DRAFT' && !plan.isTemplate) {
    return { success: true, message: 'Plan is already active or archived' }
  }

  const startDate = options.startDate
    ? normalizePlanStartDate(options.startDate)
    : getUserLocalDate(await getUserTimezone(userId))
  const anchorWorkoutIds = options.anchorWorkoutIds || []

  // 1. Archive existing active plans and cleanup their workouts
  const activePlans = await trainingPlanRepository.list(userId, { status: 'ACTIVE' })
  for (const p of activePlans.filter((p) => !p.isTemplate && p.id !== planId)) {
    await trainingPlanRepository.cleanupWorkouts(userId, p.id, startDate)
  }
  await trainingPlanRepository.archiveAllExcept(userId, planId)

  // 2. Template: clone into a new ACTIVE plan
  if (plan.isTemplate) {
    const settingsByType = new Map<string, any>()
    for (const block of plan.blocks) {
      for (const week of block.weeks ?? []) {
        for (const workout of week.workouts) {
          const type = workout.type || 'Rowing'
          if (!settingsByType.has(type)) {
            settingsByType.set(type, await sportSettingsRepository.getForActivityType(userId, type))
          }
        }
      }
    }

    const templateStructureFields = (workout: any) => {
      if (!workout.structuredWorkout) return {}
      return buildTemplateStructureWriteData({
        structure: workout.structuredWorkout,
        sportSettings: settingsByType.get(workout.type || 'Rowing') || {},
        preservePlannedDuration: workout.durationSec,
        syncStatus: 'LOCAL_ONLY'
      }).data
    }

    const newPlan = await trainingPlanRepository.create({
      userId,
      goalId: plan.goalId,
      name: plan.name ? `${plan.name} (Active)` : 'New Plan from Template',
      description: plan.description,
      strategy: plan.strategy,
      status: 'ACTIVE',
      startDate,
      targetDate: plan.targetDate,
      blocks: {
        create: plan.blocks.map((block: any) => {
          const blockStartDate = new Date(startDate)
          blockStartDate.setUTCDate(
            blockStartDate.getUTCDate() + weeksBeforeBlock(plan.blocks, block.order) * 7
          )

          return {
            order: block.order,
            name: block.name,
            type: block.type,
            primaryFocus: block.primaryFocus,
            startDate: blockStartDate,
            durationWeeks: block.durationWeeks,
            recoveryWeekIndex: block.recoveryWeekIndex,
            weeks: {
              create: block.weeks.map((week: any) => {
                const weekStartDate = new Date(blockStartDate)
                weekStartDate.setUTCDate(weekStartDate.getUTCDate() + (week.weekNumber - 1) * 7)
                const weekEndDate = new Date(weekStartDate)
                weekEndDate.setUTCDate(weekEndDate.getUTCDate() + 6)

                return {
                  weekNumber: week.weekNumber,
                  startDate: weekStartDate,
                  endDate: weekEndDate,
                  volumeTargetMinutes: week.volumeTargetMinutes,
                  tssTarget: week.tssTarget,
                  isRecovery: week.isRecovery,
                  focus: week.focus,
                  workouts: {
                    create: week.workouts.map((workout: any) => {
                      const dayOffset = templateDayOffset(workout)
                      const workoutDate = new Date(weekStartDate)
                      workoutDate.setUTCDate(workoutDate.getUTCDate() + dayOffset)

                      return {
                        userId,
                        externalId: `plan_${Math.random().toString(36).substr(2, 9)}`,
                        date: workoutDate,
                        dayIndex: dayOffset,
                        weekIndex: workout.weekIndex,
                        title: workout.title,
                        description: workout.description,
                        type: workout.type,
                        category: workout.category,
                        ...templateStructureFields(workout),
                        completionStatus: 'PENDING'
                      }
                    })
                  }
                }
              })
            }
          }
        })
      }
    } as any)

    return { success: true, planId: newPlan.id }
  }

  // 3. Activate existing DRAFT plan
  await trainingPlanRepository.update(planId, userId, {
    status: 'ACTIVE',
    ...(options.startDate ? { startDate } : {})
  })

  // 3.5 Unlink anchored workouts
  if (anchorWorkoutIds.length > 0) {
    await prisma.plannedWorkout.updateMany({
      where: { id: { in: anchorWorkoutIds }, userId },
      data: { trainingWeekId: null }
    })
  }

  // 4. Trigger generation only after final activation/confirmation.
  for (let i = 0; i < plan.blocks.length; i++) {
    await dispatchTask(
      'generate-training-block',
      {
        userId,
        blockId: plan.blocks[i].id,
        anchorWorkoutIds: i === 0 ? anchorWorkoutIds : undefined,
        // Only generate detailed intervals for the first week of the first block.
        triggerStructureForWeekNumber: i === 0 ? 1 : undefined
      },
      { tags: [`user:${userId}`], concurrencyKey: userId }
    )
  }

  return { success: true, planId }
}

export async function abandonTrainingPlan(userId: string, planId: string) {
  const plan = await trainingPlanRepository.getById(planId, userId)
  if (!plan) throw createError({ statusCode: 404, message: 'Plan not found' })

  await trainingPlanRepository.update(planId, userId, { status: 'ABANDONED' })

  // Future (from the user's local today) uncompleted plan workouts: AI ones deleted, user ones unlinked.
  const today = getUserLocalDate(await getUserTimezone(userId))
  const deleted = await trainingPlanRepository.cleanupWorkouts(userId, planId, today)

  return { success: true, message: 'Plan abandoned', deletedWorkouts: deleted.count }
}

export async function deleteTrainingPlan(userId: string, planId: string) {
  const plan = await trainingPlanRepository.getById(planId, userId)
  if (!plan) throw createError({ statusCode: 404, message: 'Plan not found' })

  if (plan.status !== 'DRAFT' && !plan.isTemplate) {
    throw createError({
      statusCode: 400,
      message:
        'Only drafts or templates can be permanently deleted. Active plans should be abandoned or archived.'
    })
  }

  // Manual cleanup of AI-managed workouts (Cascade setNull leaves them as orphans)
  await prisma.plannedWorkout.deleteMany({
    where: {
      userId,
      trainingWeek: { block: { trainingPlanId: planId } },
      managedBy: 'COACH_WATTS'
    }
  })
  await trainingPlanRepository.delete(planId, userId)

  return { success: true }
}

/**
 * Copy a library template owned by `ownerId` into `targetUserId`'s calendar as planned workouts.
 * Caller must have checked that ownerId may write to targetUserId (coach access).
 */
export async function applyLibraryPlan(
  ownerId: string,
  planId: string,
  options: { startDate: string; targetUserId?: string; replaceFutureWorkouts?: boolean }
) {
  const targetUserId = options.targetUserId || ownerId
  const template = await prisma.trainingPlan.findFirst({
    where: { id: planId, userId: ownerId, isTemplate: true },
    include: {
      blocks: {
        orderBy: { order: 'asc' },
        include: {
          weeks: {
            orderBy: { weekNumber: 'asc' },
            include: { workouts: { orderBy: [{ weekIndex: 'asc' }, { dayIndex: 'asc' }] } }
          }
        }
      }
    }
  })
  if (!template) throw createError({ statusCode: 404, message: 'Template not found.' })

  const startDate = normalizePlanStartDate(options.startDate)
  let deletedCount = 0
  let createdCount = 0

  if (options.replaceFutureWorkouts) {
    const futureWorkouts = await prisma.plannedWorkout.findMany({
      where: { userId: targetUserId, completed: false, date: { gte: startDate } },
      select: { id: true }
    })
    for (const workout of futureWorkouts) {
      await deletePlannedWorkoutForUser(targetUserId, workout.id)
      deletedCount += 1
    }
  }

  for (const block of template.blocks) {
    const blockStartDate = new Date(startDate)
    blockStartDate.setUTCDate(
      blockStartDate.getUTCDate() + weeksBeforeBlock(template.blocks, block.order) * 7
    )

    for (const week of block.weeks) {
      const weekStartDate = new Date(blockStartDate)
      weekStartDate.setUTCDate(weekStartDate.getUTCDate() + (week.weekNumber - 1) * 7)

      for (const workout of week.workouts) {
        const workoutDate = new Date(weekStartDate)
        workoutDate.setUTCDate(workoutDate.getUTCDate() + templateDayOffset(workout))

        await createPlannedWorkoutForUser(targetUserId, {
          date: workoutDate.toISOString(),
          startTime: workout.startTime,
          title: workout.title,
          description: workout.description || '',
          type: workout.type || 'Rowing',
          category: workout.category || 'Workout',
          durationSec: workout.durationSec || 0,
          tss: workout.tss,
          workIntensity: workout.workIntensity,
          structuredWorkout: (workout.structuredWorkout as any) || undefined,
          fuelingStrategy: workout.fuelingStrategy || undefined
        })
        createdCount += 1
      }
    }
  }

  return { success: true, deletedCount, createdCount, targetUserId }
}
