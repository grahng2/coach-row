import { getServerSession } from '../../../utils/session'

defineRouteMeta({
  openAPI: {
    tags: ['Integrations'],
    summary: 'Disconnect Garmin (Personal API key)',
    description: "Removes the current user's Garmin personal API key and stops future syncs.",
    responses: {
      200: { description: 'Disconnected successfully' },
      401: { description: 'Unauthorized' }
    }
  }
})

export default defineEventHandler(async (event) => {
  const session = await getServerSession(event)
  if (!session?.user?.id) {
    throw createError({ statusCode: 401, message: 'Unauthorized' })
  }

  await prisma.integration.deleteMany({
    where: { userId: session.user.id, provider: 'garmin_personal' }
  })

  return { success: true }
})
