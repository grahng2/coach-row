import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  classifyChatSkills,
  composeSkillInstructions,
  expandSkillSelectionForRequest,
  getDirectTimeQuestionSkillSelection,
  getPendingApprovalSkillSelection,
  getRetryContinuationSkillSelection,
  looksLikeDirectTimeQuestion,
  selectToolsForSkills,
  withCarryOverSkills
} from '../../../../../server/utils/chat/skills'

const generateObjectMock = vi.fn()
const llmUsageCreateMock = vi.fn().mockResolvedValue(null)

vi.mock('ai', () => ({
  generateObject: (...args: any[]) => generateObjectMock(...args)
}))

vi.mock('../../../../../server/utils/db', () => ({
  prisma: {
    llmUsage: {
      create: (...args: any[]) => llmUsageCreateMock(...args)
    }
  }
}))

describe('CW-193: direct time questions must not silently drop to a tool-less reply', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('looksLikeDirectTimeQuestion', () => {
    it.each([
      'What time is it?',
      "what's the time?",
      'What time is it for me?',
      'current time please',
      'Do you know what time it is?',
      'Hány óra van?'
    ])('detects "%s" as a direct time question', (text) => {
      expect(looksLikeDirectTimeQuestion(text)).toBe(true)
    })

    it.each([
      '',
      'How was my ride yesterday?',
      'What time should I do my workout today?',
      'What time is my next planned session?'
    ])('does not treat "%s" as a direct time question', (text) => {
      expect(looksLikeDirectTimeQuestion(text)).toBe(false)
    })
  })

  describe('CW-199: multilingual direct time questions', () => {
    it.each([
      ['German', 'Wie spät ist es?'],
      ['Spanish', '¿Qué hora es?'],
      ['French', 'Quelle heure est-il?'],
      ['Hungarian', 'Hány óra van?']
    ])('detects the %s phrasing "%s" as a direct time question', (_language, text) => {
      expect(looksLikeDirectTimeQuestion(text)).toBe(true)
    })

    it.each(['what time is my next session?', 'what time should I ride tomorrow?'])(
      'still does not treat the planning-flavored question "%s" as a direct time question',
      (text) => {
        expect(looksLikeDirectTimeQuestion(text)).toBe(false)
      }
    )
  })

  describe('CW-199: compound messages with an independent time-question clause', () => {
    it('detects a direct time question even when followed by a workout-domain clause', () => {
      expect(looksLikeDirectTimeQuestion('What time is it? Should I ride now?')).toBe(true)
    })

    it('detects a direct time question even when preceded by a workout-domain clause', () => {
      expect(looksLikeDirectTimeQuestion('Should I ride now? What time is it?')).toBe(true)
    })

    it('still excludes a single clause that mixes a time word with a domain word', () => {
      expect(looksLikeDirectTimeQuestion('What time should I ride tomorrow?')).toBe(false)
    })

    it('excludes a single clause that literally matches a time pattern but also names a domain word', () => {
      // Unlike the two cases above (which never match DIRECT_TIME_QUESTION_PATTERNS regardless
      // of the domain exclusion), this clause DOES match "what time is it" verbatim, so it only
      // gets excluded if NON_TIME_DOMAIN_PATTERN is still being checked per-clause after the
      // clause-splitting change. This is the case the split-by-clause fix could most plausibly
      // have broken by widening the exclusion's scope in the wrong direction.
      expect(looksLikeDirectTimeQuestion('What time is it for my ride?')).toBe(false)
    })

    it('detects a direct time question when the compound clauses are joined by a comma instead of a full stop', () => {
      expect(looksLikeDirectTimeQuestion('What time is it, and should I ride now?')).toBe(true)
    })

    it('detects a direct time question when the compound clauses are joined by a dash instead of a full stop', () => {
      expect(looksLikeDirectTimeQuestion('What time is it - should I ride now?')).toBe(true)
    })

    it('does not treat a mid-word hyphen as a clause break', () => {
      expect(looksLikeDirectTimeQuestion('I did a 5k trail-run today')).toBe(false)
    })

    it('forces the tool-enabled selection for the compound time question via getDirectTimeQuestionSkillSelection', () => {
      const selection = getDirectTimeQuestionSkillSelection([
        { role: 'user', content: 'What time is it? Should I ride now?' }
      ])

      expect(selection).toMatchObject({
        skillIds: ['general_chat'],
        useTools: true,
        usedFallback: false
      })
    })
  })

  describe('getDirectTimeQuestionSkillSelection', () => {
    it('forces tool-enabled general_chat for a direct time question', () => {
      const selection = getDirectTimeQuestionSkillSelection([
        { role: 'user', content: 'What time is it right now?' }
      ])

      expect(selection).toMatchObject({
        skillIds: ['general_chat'],
        useTools: true,
        usedFallback: false
      })
    })

    it('returns null when the latest message is not a direct time question', () => {
      const selection = getDirectTimeQuestionSkillSelection([
        { role: 'user', content: 'How many calories did I burn on my last ride?' }
      ])

      expect(selection).toBeNull()
    })
  })

  describe('classifyChatSkills', () => {
    it('short-circuits the LLM router for a direct time question', async () => {
      const selection = await classifyChatSkills({
        userId: 'user-1',
        turnId: 'turn-time-1',
        messages: [{ role: 'user', content: 'What time is it for me?' }]
      })

      expect(selection).toMatchObject({
        skillIds: ['general_chat'],
        useTools: true,
        usedFallback: false
      })
      expect(generateObjectMock).not.toHaveBeenCalled()
    })
  })

  describe('selectToolsForSkills', () => {
    it('includes get_current_time for a tool-enabled general_chat selection', () => {
      const tools = selectToolsForSkills(
        {
          get_current_time: { name: 'get_current_time' },
          ticket_create: { name: 'ticket_create' }
        },
        ['general_chat'],
        { useTools: true }
      )

      expect(Object.keys(tools)).toEqual(['get_current_time'])
    })

    it('still returns no tools for a plain (non-forced) general_chat turn', () => {
      const tools = selectToolsForSkills(
        {
          get_current_time: { name: 'get_current_time' }
        },
        ['general_chat'],
        { useTools: false }
      )

      expect(tools).toEqual({})
    })
  })

  describe('composeSkillInstructions', () => {
    it('instructs the model to use get_current_time instead of inferring a time', () => {
      const instructions = composeSkillInstructions('Base instruction.', ['general_chat'], {
        useTools: true
      })

      expect(instructions).toContain('get_current_time')
      expect(instructions).toContain('local_formatted')
      expect(instructions).toMatch(/do not infer|never assume UTC/i)
    })

    it('omits the time-tool instruction for a plain general_chat turn', () => {
      const instructions = composeSkillInstructions('Base instruction.', ['general_chat'], {
        useTools: false
      })

      expect(instructions).not.toContain('Time Tool Usage')
    })
  })

  /**
   * Testing classify/select/compose in isolation is not enough: turn-executor.ts
   * pipes the router result through expandSkillSelectionForRequest before tools
   * are selected, and that step used to strip general_chat and empty the
   * selection, silently reducing this fix to a no-op. These tests run the full
   * chain in the same order as server/utils/chat/turn-executor.ts.
   */
  describe('full turn-executor chain (classify -> expand -> select -> compose)', () => {
    const runChain = async (content: string) => {
      const routed = await classifyChatSkills({
        userId: 'user-1',
        turnId: 'turn-chain',
        messages: [{ role: 'user', content }]
      })
      const selection = expandSkillSelectionForRequest(routed, content)
      const tools = selectToolsForSkills(
        {
          get_current_time: { name: 'get_current_time' },
          ticket_create: { name: 'ticket_create' }
        },
        selection.skillIds,
        { useTools: selection.useTools }
      )
      const instructions = composeSkillInstructions('Base instruction.', selection.skillIds, {
        useTools: selection.useTools
      })

      return { selection, tools, instructions }
    }

    it('still exposes get_current_time and the time instruction after expansion', async () => {
      const { selection, tools, instructions } = await runChain('What time is it for me?')

      expect(selection.skillIds).toEqual(['general_chat'])
      expect(selection.useTools).toBe(true)
      expect(Object.keys(tools)).toContain('get_current_time')
      expect(instructions).toContain('Time Tool Usage')
      expect(instructions).toContain('local_formatted')
    })

    it('does not leave the selection empty, which would hand the model zero tools', async () => {
      const { selection, tools } = await runChain('What time is it?')

      expect(selection.skillIds.length).toBeGreaterThan(0)
      expect(Object.keys(tools).length).toBeGreaterThan(0)
    })
  })
})

describe('expandSkillSelectionForRequest', () => {
  it('preserves a deliberate tool-enabled general_chat selection', () => {
    const selection = expandSkillSelectionForRequest(
      {
        skillIds: ['general_chat'],
        confidence: 1,
        useTools: true,
        extractMemories: false
      },
      'What time is it?'
    )

    expect(selection.skillIds).toEqual(['general_chat'])
    expect(selection.useTools).toBe(true)
  })

  it('still adds read-only companion domains for a mixed-intent write request', () => {
    const selection = expandSkillSelectionForRequest(
      {
        skillIds: ['workout_update'],
        confidence: 0.9,
        useTools: true,
        extractMemories: false
      },
      'Update the notes on my ride from yesterday'
    )

    expect(selection.skillIds).toContain('workout_update')
    expect(selection.skillIds).toContain('workout_read')
  })
})

describe('skill carry-over between turns', () => {
  const previousTurn = (skillIds: string[]) => [
    { role: 'user', content: 'Move Thursday to an easy UT2 row' },
    {
      role: 'assistant',
      content: 'Done.',
      metadata: { skillSelection: { skillIds, useTools: true } }
    },
    { role: 'user', content: 'Do the same for Friday' }
  ]
  const routed = (skillIds: string[]) =>
    ({ skillIds, confidence: 0.9, useTools: true, usedFallback: false }) as any

  it("keeps the previous turn's write skill on a follow-up", () => {
    const result = withCarryOverSkills(routed(['planning_read']), previousTurn(['planning_write']))
    expect(result.skillIds).toEqual(['planning_write', 'planning_read'])
  })

  it('caps the merged selection at 4 skills', () => {
    const result = withCarryOverSkills(
      routed(['planning_read', 'wellness', 'nutrition']),
      previousTurn(['planning_write', 'profile', 'analysis'])
    )
    expect(result.skillIds).toHaveLength(4)
    expect(result.skillIds).toContain('planning_write')
  })

  it("carries only the previous turn's routed skills, so selections don't grow", () => {
    const turnWith = (selection: any, text: string) => [
      { role: 'user', content: 'earlier' },
      { role: 'assistant', content: 'Done.', metadata: { skillSelection: selection } },
      { role: 'user', content: text }
    ]
    const turn1 = withCarryOverSkills(routed(['planning_write']), [])
    const turn2 = withCarryOverSkills(routed(['planning_read']), turnWith(turn1, 'and Friday?'))
    expect(turn2.skillIds).toEqual(['planning_write', 'planning_read'])
    expect(turn2.routedSkillIds).toEqual(['planning_read'])
    const turn3 = withCarryOverSkills(routed(['wellness']), turnWith(turn2, 'how did I sleep?'))
    expect(turn3.skillIds).toHaveLength(2)
    expect(turn3.skillIds).toContain('planning_read')
    expect(turn3.skillIds).not.toContain('planning_write')
  })

  it('does not turn a plain chat reply into a tool turn', () => {
    const selection = routed(['general_chat'])
    expect(withCarryOverSkills(selection, previousTurn(['planning_write']))).toBe(selection)
  })

  it('applies after the LLM router in classifyChatSkills', async () => {
    generateObjectMock.mockResolvedValueOnce({
      object: { skillIds: ['planning_read'], confidence: 0.9, useTools: true },
      usage: {}
    })
    const selection = await classifyChatSkills({
      userId: 'u1',
      turnId: 't1',
      messages: previousTurn(['planning_write'])
    })
    expect(selection.skillIds).toContain('planning_write')
    expect(generateObjectMock.mock.calls[0][0].prompt).toContain(
      'Previous turn skills: planning_write'
    )
  })
})

describe('Swedish fixed checks', () => {
  const pending = (answer: string) => [
    { role: 'user', content: 'Flytta torsdagens pass till fredag' },
    {
      role: 'assistant',
      content: '',
      metadata: { pendingApprovals: [{ toolName: 'reschedule_planned_workout' }] }
    },
    { role: 'user', content: answer }
  ]

  it.each(['ja', 'Kör', 'gör det', 'godkänn', 'okej', 'japp', 'absolut'])(
    'treats "%s" as an approval continuation',
    (answer) => {
      expect(getPendingApprovalSkillSelection(pending(answer))?.skillIds).toContain(
        'planning_write'
      )
    }
  )

  it('does not treat an unrelated Swedish message as approval', () => {
    expect(getPendingApprovalSkillSelection(pending('hur sov jag i natt?'))).toBeNull()
  })

  it('treats "försök igen" as a retry of the failed tool turn', () => {
    const messages = [
      { role: 'user', content: 'Logga passet' },
      {
        role: 'assistant',
        content: 'I hit a response issue while processing that. Please retry your last message.',
        metadata: { skillSelection: { skillIds: ['workout_update'], useTools: true } }
      },
      { role: 'user', content: 'försök igen' }
    ]
    expect(getRetryContinuationSkillSelection(messages)?.skillIds).toEqual(['workout_update'])
  })

  it.each(['Vad är klockan?', 'vilken dag är det'])('detects "%s" as a time question', (q) => {
    expect(looksLikeDirectTimeQuestion(q)).toBe(true)
  })
})
