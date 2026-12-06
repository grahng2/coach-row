import { requireAuth } from '../../utils/auth-guard'

defineRouteMeta({
  openAPI: { tags: ['Chat'], summary: 'Get the chat model override (null = AI level default)' }
})

export default defineEventHandler(async (event) => {
  const user = await requireAuth(event)
  const row = await prisma.user.findUnique({ where: { id: user.id }, select: { chatModel: true } })
  return { model: row?.chatModel ?? null }
})
