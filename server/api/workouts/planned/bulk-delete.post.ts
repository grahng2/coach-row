import { z } from 'zod/v3'
import { getServerSession } from '../../../utils/session'
import { bulkDeleteCalendarItems } from '../../../utils/planned-workout-status'

const bodySchema = z.object({
  startDate: z.string().date(), // YYYY-MM-DD
  endDate: z.string().date(), // YYYY-MM-DD
  source: z.enum(['all', 'intervals', 'coach-wattz']).optional().default('all'),
  keyword: z.string().optional(), // Optional title filter
  preview: z.boolean().default(false)
})

export default eventHandler(async (event) => {
  const session = await getServerSession(event)
  if (!session || !session.user) {
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  }

  const body = await readValidatedBody(event, (b) => bodySchema.parse(b))
  const userId = (session.user as any).id

  try {
    return await bulkDeleteCalendarItems(userId, body)
  } catch (error) {
    console.error('Bulk delete failed:', error)
    throw createError({ statusCode: 500, statusMessage: 'Failed to delete items' })
  }
})
