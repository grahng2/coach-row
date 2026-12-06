import { describe, expect, it } from 'vitest'
import { findChatModel } from './chat-models'

describe('findChatModel', () => {
  it('matches exact id, then label, then partial', () => {
    expect(findChatModel('gemini-3.5-flash')?.id).toBe('gemini-3.5-flash')
    expect(findChatModel('Gemini 4 Argon')?.id).toBe('gemini-4-argon')
    expect(findChatModel('argon')?.id).toBe('gemini-4-argon')
    expect(findChatModel('3.8')?.id).toBe('gemini-3.8-flash')
  })
  it('returns undefined for empty or unknown', () => {
    expect(findChatModel(null)).toBeUndefined()
    expect(findChatModel('gpt-5')).toBeUndefined()
  })
})
