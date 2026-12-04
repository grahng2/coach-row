import { getServerSession } from '../../../utils/session'

defineRouteMeta({
  openAPI: {
    tags: ['Integrations'],
    summary: 'Disconnect Concept2 Logbook',
    description: "Removes the current user's Concept2 token and stops future syncs.",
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
    where: { userId: session.user.id, provider: 'concept2' }
  })

  return { success: true }
})
