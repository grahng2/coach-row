/** Models selectable in chat with `/model`. `null` = the user's AI level default. */
export const CHAT_MODELS = [
  { id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash', note: 'Fast (1–3 s to first token)' },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', note: 'Newer, slow with tools' },
  { id: 'gemini-4-argon', label: 'Gemini 4 Argon', note: 'Strongest, slowest' },
  { id: 'gemini-3-flash-preview', label: 'Gemini 3.0 Flash', note: '' },
  { id: 'gemini-3.1-flash-lite-preview', label: 'Gemini 3.1 Flash Lite', note: 'Cheapest' },
  { id: 'gemini-pro-latest', label: 'Gemini 2.5 Pro', note: '' }
] as const

export function findChatModel(query: string | null | undefined) {
  const q = String(query || '')
    .trim()
    .toLowerCase()
  if (!q) return undefined
  return (
    CHAT_MODELS.find((m) => m.id === q || m.label.toLowerCase() === q) ??
    CHAT_MODELS.find((m) => m.id.includes(q) || m.label.toLowerCase().includes(q))
  )
}
