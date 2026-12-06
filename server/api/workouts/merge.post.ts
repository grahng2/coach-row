import { z } from 'zod'
import { getServerSession } from '../../utils/session'
import { prisma } from '../../utils/db'
import { markWorkoutAsDuplicate } from '../../utils/workout-merge'

defineRouteMeta({
  openAPI: {
    tags: ['Workouts'],
    summary: 'Merge workouts',
    description: 'Manually merges two workouts, marking one as a duplicate of the other.',
    requestBody: {
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['primaryWorkoutId', 'secondaryWorkoutId'],
            properties: {
              primaryWorkoutId: { type: 'string' },
              secondaryWorkoutId: { type: 'string' }
            }
          }
        }
      }
    },
    responses: {
      200: {
        description: 'Success',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                success: { type: 'boolean' }
              }
            }
          }
        }
      },
      400: { description: 'Invalid input' },
      401: { description: 'Unauthorized' },
      404: { description: 'Workouts not found' }
    }
  }
})

export default defineEventHandler(async (event) => {
  const session = await getServerSession(event)

  if (!session?.user) {
    throw createError({
      statusCode: 401,
      message: 'Unauthorized'
    })
  }

  const body = await readBody(event)
  const { primaryWorkoutId, secondaryWorkoutId } = body

  if (!primaryWorkoutId || !secondaryWorkoutId) {
    throw createError({
      statusCode: 400,
      message: 'Both primaryWorkoutId and secondaryWorkoutId are required'
    })
  }

  // Verify ownership of both workouts
  const workouts = await prisma.workout.findMany({
    where: {
      id: { in: [primaryWorkoutId, secondaryWorkoutId] },
      userId: (session.user as any).id
    }
  })

  if (workouts.length !== 2) {
    throw createError({
      statusCode: 404,
      message: 'One or both workouts not found or access denied'
    })
  }

  const primaryWorkout = workouts.find((w) => w.id === primaryWorkoutId)
  const secondaryWorkout = workouts.find((w) => w.id === secondaryWorkoutId)

  if (!primaryWorkout || !secondaryWorkout) {
    throw createError({ statusCode: 500, message: 'Error retrieving workouts' })
  }

  try {
    await markWorkoutAsDuplicate(primaryWorkout, secondaryWorkout)

    // Recalculate stress scores for the user after the earliest workout date in the merge
    const earliestDate =
      primaryWorkout.date < secondaryWorkout.date ? primaryWorkout.date : secondaryWorkout.date
    await recalculateStressAfterDate((session.user as any).id, earliestDate)

    return { success: true }
  } catch (error) {
    console.error('Error merging workouts:', error)
    throw createError({
      statusCode: 500,
      message: 'Failed to merge workouts'
    })
  }
})
