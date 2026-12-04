import { requireAuth } from '../../../../utils/auth-guard'
import { chatTurnService } from '../../../../utils/services/chatTurnService'
import { abortActiveChatTurn } from '../../../../utils/chat/turn-executor'
import { CHAT_TURN_STATUS } from '../../../../utils/chat/turns'
import { sendToUser } from '../../../../utils/ws-state'

defineRouteMeta({
  openAPI: {
    tags: ['Chat'],
    summary: 'Stop the current reply in a chat room',
    description: 'Cancels every queued or running AI turn in the room for the authenticated user.',
    responses: { 200: { description: 'IDs of the cancelled turns' } }
  }
})

export default defineEventHandler(async (event) => {
  const user = await requireAuth(event)
  const roomId = getRouterParam(event, 'id')!

  const cancelled = await chatTurnService.cancelActiveTurnsForRoom(user.id, roomId)
  for (const turnId of cancelled) {
    abortActiveChatTurn(turnId)
    await sendToUser(user.id, {
      type: 'chat_turn_status',
      roomId,
      turnId,
      status: CHAT_TURN_STATUS.CANCELLED,
      reason: 'cancelled_by_user'
    }).catch(() => null)
  }
  return { cancelled }
})
