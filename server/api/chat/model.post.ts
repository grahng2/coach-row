import { z } from 'zod'
import { requireAuth } from '../../utils/auth-guard'
import { CHAT_MODELS } from '../../../shared/chat-models'

defineRouteMeta({
  openAPI: { tags: ['Chat'], summary: 'Set the chat model override (null = AI level default)' }
})

const ids = CHAT_MODELS.map((m) => m.id) as [string, ...string[]]
const bodySchema = z.object({ model: z.enum(ids).nullable() })

export default defineEventHandler(async (event) => {
  const user = await requireAuth(event)
  const { model } = await readValidatedBody(event, bodySchema.parse)
  await prisma.user.update({ where: { id: user.id }, data: { chatModel: model } })
  return { model }
})
