import { describe, expect, it } from 'vitest'
import {
  PLAIN_LANGUAGE_RULES,
  PLAIN_SCHEMA_HINT,
  buildCoachStyleBlock,
  personaVoice
} from '../../../../server/utils/ai-coach-style'

describe('ai-coach-style', () => {
  it('gives each persona a distinct voice', () => {
    const voices = ['Analytical', 'Supportive', 'Drill Sergeant', 'Motivational'].map(personaVoice)
    expect(new Set(voices).size).toBe(4)
  })

  it('falls back to Supportive for unknown or empty personas', () => {
    const supportive = personaVoice('Supportive')
    expect(personaVoice(undefined)).toBe(supportive)
    expect(personaVoice(null)).toBe(supportive)
    expect(personaVoice('')).toBe(supportive)
    expect(personaVoice('Pirate')).toBe(supportive)
  })

  it('builds a block with voice and plain-language rules', () => {
    const block = buildCoachStyleBlock('Analytical')
    expect(block).toContain(personaVoice('Analytical'))
    expect(block).toContain(PLAIN_LANGUAGE_RULES)
    expect(PLAIN_LANGUAGE_RULES).toContain('split /500m')
    expect(PLAIN_LANGUAGE_RULES).toContain('TSS')
    expect(PLAIN_SCHEMA_HINT).toMatch(/no acronyms/i)
  })
})
