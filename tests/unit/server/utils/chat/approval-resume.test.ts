import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../../../server/utils/task-dispatcher', () => ({ dispatchTask: vi.fn() }))

const {
  buildApprovedContinuationConfirmation,
  findUnresolvedSiblingApprovals,
  isApprovalResponseMessage,
  normalizeMessagesForSdk,
  shouldRetryEmptyToolResponse
} = await import('../../../../../server/utils/chat/turn-executor')

describe('buildApprovedContinuationConfirmation with failed results', () => {
  it('reports an error instead of "Completed"', () => {
    expect(
      buildApprovedContinuationConfirmation('update_workout', { error: 'No fields provided' })
    ).toBe('Could not complete update workout: No fields provided')
  })

  it('is localized and handles success: false', () => {
    expect(
      buildApprovedContinuationConfirmation(
        'update_workout',
        { success: false, message: 'Completed workout not found' },
        'Swedish'
      )
    ).toBe('Kunde inte slutföra update workout: Completed workout not found')
  })

  it('never shows a saved-workout confirmation for an errored write', () => {
    expect(
      buildApprovedContinuationConfirmation('update_workout', {
        error: true,
        workout: { title: 'Row' }
      })
    ).toBe('Could not complete update workout.')
  })

  it('does not show English tool messages in a Swedish chat', () => {
    expect(
      buildApprovedContinuationConfirmation(
        'log_rowing_test',
        { success: true, message: 'Saved.' },
        'Swedish'
      )
    ).toBe('Klart.')
  })
})

describe('shouldRetryEmptyToolResponse (step cap / empty continuation)', () => {
  const completedWrite = [
    { toolName: 'update_workout', result: { success: true, workout: { title: 'Row' } } }
  ]

  it('does not re-run a turn that already wrote', () => {
    expect(shouldRetryEmptyToolResponse(0, completedWrite)).toBe(false)
  })

  it('continues from tool results with tools off, even after a write', () => {
    expect(shouldRetryEmptyToolResponse(0, completedWrite, true)).toBe(true)
  })

  it('only retries once', () => {
    expect(shouldRetryEmptyToolResponse(1, [], true)).toBe(false)
  })
})

describe('findUnresolvedSiblingApprovals', () => {
  const origin = {
    id: 'a1',
    role: 'assistant',
    parts: [
      {
        type: 'tool-update_workout',
        toolCallId: 'c1',
        state: 'approval-requested',
        approval: { id: 'c1' }
      },
      {
        type: 'tool-delete_workout',
        toolCallId: 'c2',
        state: 'approval-requested',
        approval: { id: 'c2' }
      }
    ]
  }
  const approve = (id: string) => ({
    role: 'tool',
    parts: [{ type: 'tool-approval-response', toolCallId: id, approvalId: id, approved: true }]
  })

  it('waits while another approval of the same request is open', () => {
    const messages = normalizeMessagesForSdk([origin, approve('c1')])
    expect(isApprovalResponseMessage(messages.at(-1))).toBe(true)
    expect(findUnresolvedSiblingApprovals(messages, 'c1')).toEqual(['c2'])
  })

  it('still waits while the other approval has no result yet', () => {
    const messages = normalizeMessagesForSdk([origin, approve('c1'), approve('c2')])
    expect(findUnresolvedSiblingApprovals(messages, 'c2')).toEqual(['c1'])
  })

  it('resumes once the other approval has its tool result', () => {
    const result = {
      role: 'tool',
      parts: [{ type: 'tool-result', toolCallId: 'c1', toolName: 'update_workout', result: {} }]
    }
    const messages = normalizeMessagesForSdk([origin, result, approve('c2')])
    expect(findUnresolvedSiblingApprovals(messages, 'c2')).toEqual([])
  })

  it('counts a denial as resolved', () => {
    const denied = approve('c1')
    denied.parts[0].approved = false
    const messages = normalizeMessagesForSdk([origin, denied, approve('c2')])
    expect(findUnresolvedSiblingApprovals(messages, 'c2')).toEqual([])
  })
})

describe('orderApprovalTurnHistory', () => {
  it('drops messages created after the trigger, including a later user message', async () => {
    const { orderApprovalTurnHistory } =
      await import('../../../../../server/utils/chat/turn-executor')
    const trigger = {
      id: 'r1',
      role: 'tool',
      parts: [{ type: 'tool-approval-response', approvalId: 'c1', approved: true }]
    }
    const ordered = orderApprovalTurnHistory(
      [
        { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'update the row' }] },
        { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'Waiting for approval.' }] },
        trigger,
        { id: 'u2', role: 'user', parts: [{ type: 'text', text: 'also, how did I sleep?' }] }
      ],
      'r1'
    )!
    expect(ordered.map((m: any) => m.id)).toEqual(['u1', 'a1', 'r1'])
  })
})

describe('resumed history after the last approval of a batch', () => {
  it('reaches the model with each call answered once by its real result', async () => {
    const { expandStoredChatMessages } = await import('../../../../../server/utils/chat/history')
    const { transformHistoryToCoreMessages } =
      await import('../../../../../server/utils/ai-history')
    const { normalizeCoreMessagesForGemini } =
      await import('../../../../../server/utils/chat/core-message-normalizer')
    const {
      dropInvalidModelMessages,
      findApprovedToolContinuation,
      orderApprovalTurnHistory,
      placeApprovedToolResult,
      stripAssistantToolOutputsWhenCanonicalToolMessagesExist
    } = await import('../../../../../server/utils/chat/turn-executor')

    const at = (s: number) => new Date(Date.UTC(2026, 11, 6, 7, 0, s))
    const base = { files: [], content: '' }
    const call = (id: string, name: string, args: any) => ({
      toolCallId: id,
      name,
      args,
      rawToolCall: { type: 'tool-call', toolCallId: id, toolName: name, input: args }
    })
    // Turn 1 (approval of c1) has finished: its approval message now holds c1's result and its
    // reply was created after the user's second approval (r2, the trigger of this turn).
    const stored = [
      {
        ...base,
        id: 'u1',
        senderId: 'user-1',
        content: 'update both rows',
        metadata: {},
        createdAt: at(0)
      },
      {
        ...base,
        id: 'a1',
        senderId: 'ai_agent',
        content: 'Both changes are waiting for your approval.',
        createdAt: at(1),
        turn: { id: 't0', status: 'COMPLETED', metadata: {} },
        metadata: {
          turnId: 't0',
          toolCalls: [
            call('c1', 'update_workout', { workout_id: 'w1', title: 'A' }),
            call('c2', 'update_workout', { workout_id: 'w2', title: 'B' })
          ],
          pendingApprovals: [
            { toolCallId: 'c1', toolName: 'update_workout' },
            { toolCallId: 'c2', toolName: 'update_workout' }
          ]
        }
      },
      {
        ...base,
        id: 'r1',
        senderId: 'system_tool',
        createdAt: at(2),
        metadata: {
          toolResponse: [
            {
              type: 'tool-result',
              toolCallId: 'c1',
              toolName: 'update_workout',
              result: { success: true, workout: { title: 'A' } }
            }
          ]
        }
      },
      {
        ...base,
        id: 'r2',
        senderId: 'system_tool',
        createdAt: at(3),
        metadata: {
          toolResponse: [
            { type: 'tool-approval-response', toolCallId: 'c2', approvalId: 'c2', approved: true }
          ]
        }
      },
      {
        ...base,
        id: 'a2',
        senderId: 'ai_agent',
        content: 'Workout updated: A.',
        createdAt: at(4),
        turn: { id: 't1', status: 'COMPLETED', metadata: {} },
        metadata: { turnId: 't1' }
      }
    ]

    const ordered = orderApprovalTurnHistory(expandStoredChatMessages(stored), 'r2')!
    expect(ordered.at(-1).id).toBe('r2')
    const history = stripAssistantToolOutputsWhenCanonicalToolMessagesExist(
      normalizeMessagesForSdk(ordered)
    )
    const continuation = findApprovedToolContinuation(history)
    expect(continuation?.toolCallId).toBe('c2')
    expect(findUnresolvedSiblingApprovals(history, 'c2')).toEqual([])

    const resumed = placeApprovedToolResult(history, 'c2', {
      role: 'tool',
      parts: [
        {
          type: 'tool-result',
          toolCallId: 'c2',
          toolName: 'update_workout',
          result: { error: 'Completed workout not found' }
        }
      ]
    })
    const { valid, dropped } = dropInvalidModelMessages(
      normalizeCoreMessagesForGemini(await transformHistoryToCoreMessages(resumed))
    )
    expect(dropped).toEqual([])
    expect(valid.map((m: any) => m.role)).toEqual(['user', 'assistant', 'tool'])
    expect(
      valid[1].content.filter((p: any) => p.type === 'tool-call').map((p: any) => p.toolCallId)
    ).toEqual(['c1', 'c2'])
    // One result per call, and the real payload (with its error) wins.
    expect(valid[2].content).toEqual([
      expect.objectContaining({
        toolCallId: 'c1',
        output: { type: 'json', value: { success: true, workout: { title: 'A' } } }
      }),
      expect.objectContaining({
        toolCallId: 'c2',
        output: { type: 'json', value: { error: 'Completed workout not found' } }
      })
    ])
  })
})
