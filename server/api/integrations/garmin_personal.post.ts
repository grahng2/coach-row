import { z } from 'zod'
import { getServerSession } from '../../utils/session'
import { exchangeGarminPersonalApiKey, GarminPersonalApiError } from '../../utils/garmin-personal'

const schema = z.object({
  apiKey: z.string().trim().min(1, 'API key is required')
})

defineRouteMeta({
  openAPI: {
    tags: ['Integrations'],
    summary: 'Connect Garmin (Personal API key)',
    description: 'Validates a Garmin Connect Personal API key and stores it for activity sync.',
    responses: {
      200: { description: 'Connected successfully' },
      400: { description: 'Invalid API key' },
      401: { description: 'Unauthorized' }
    }
  }
})

export default defineEventHandler(async (event) => {
  const session = await getServerSession(event)
  if (!session?.user?.id) {
    throw createError({ statusCode: 401, message: 'Unauthorized' })
  }

  const { apiKey } = await readValidatedBody(event, schema.parse)

  let token
  try {
    token = await exchangeGarminPersonalApiKey(apiKey)
  } catch (error) {
    if (error instanceof GarminPersonalApiError && error.statusCode < 500) {
      throw createError({ statusCode: 400, message: 'Garmin rejected this API key.' })
    }
    throw createError({ statusCode: 502, message: 'Could not reach Garmin. Please try again.' })
  }

  // API key in refreshToken (used to mint new bearer tokens), bearer JWT in accessToken.
  const data = {
    accessToken: token.accessToken,
    refreshToken: apiKey,
    expiresAt: token.expiresAt,
    syncStatus: 'SUCCESS',
    errorMessage: null
  }
  const integration = await prisma.integration.upsert({
    where: { userId_provider: { userId: session.user.id, provider: 'garmin_personal' } },
    create: {
      userId: session.user.id,
      provider: 'garmin_personal',
      ...data,
      initialSyncCompleted: false,
      ingestWorkouts: true
    },
    update: data,
    select: { id: true, provider: true, syncStatus: true, ingestWorkouts: true }
  })

  return { success: true, integration }
})
