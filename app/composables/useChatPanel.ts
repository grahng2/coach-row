export interface ChatPanelContext {
  room?: string
  workoutId?: string
  isPlanned?: boolean
  recommendationId?: string
  initialMessage?: string
}

export function useChatPanel() {
  const isOpen = useState('chat-panel-open', () => false)
  const context = useState<ChatPanelContext | null>('chat-panel-context', () => null)

  const open = (ctx?: ChatPanelContext) => {
    context.value = ctx ?? null
    isOpen.value = true
  }

  const close = () => {
    isOpen.value = false
  }

  return { isOpen, context, open, close }
}
