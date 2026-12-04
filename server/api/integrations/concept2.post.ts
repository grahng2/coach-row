import { z } from 'zod'
import { getServerSession } from '../../utils/session'
import { Concept2ApiError, fetchConcept2User } from '../../utils/concept2'

const schema = z.object({
  token: z.string().trim().min(1, 'Token is required')
})

defineRouteMeta({
  openAPI: {
    tags: ['Integrations'],
    summary: 'Connect Concept2 Logbook',
    description: 'Validates a Concept2 Logbook personal token and stores it for result sync.',
    responses: {
      200: { description: 'Connected successfully' },
      400: { description: 'Invalid token' },
      401: { description: 'Unauthorized' }
    }
  }
})

export default defineEventHandler(async (event) => {
  const session = await getServerSession(event)
  if (!session?.user?.id) {
    throw createError({ statusCode: 401, message: 'Unauthorized' })
  }

  const { token } = await readValidatedBody(event, schema.parse)

  let user
  try {
    user = await fetchConcept2User(token)
  } catch (error) {
    if (error instanceof Concept2ApiError && error.statusCode < 500) {
      throw createError({ statusCode: 400, message: 'Concept2 rejected this token.' })
    }
    throw createError({ statusCode: 502, message: 'Could not reach Concept2. Please try again.' })
  }

  const data = {
    accessToken: token,
    externalUserId: String(user.id),
    syncStatus: 'SUCCESS',
    errorMessage: null
  }
  const integration = await prisma.integration.upsert({
    where: { userId_provider: { userId: session.user.id, provider: 'concept2' } },
    create: {
      userId: session.user.id,
      provider: 'concept2',
      ...data,
      initialSyncCompleted: false,
      ingestWorkouts: true
    },
    update: data,
    select: { id: true, provider: true, syncStatus: true, ingestWorkouts: true }
  })

  return { success: true, integration }
})
