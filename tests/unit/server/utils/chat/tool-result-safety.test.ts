import { describe, expect, it } from 'vitest'
import { modelMessageSchema } from 'ai'
import { toModelSafeToolResult } from '../../../../../server/utils/chat/tool-execution'

const asToolMessage = (output: any) => ({
  role: 'tool',
  content: [
    {
      type: 'tool-result',
      toolCallId: 'c1',
      toolName: 'get_workout_details',
      output: { type: 'json', value: output }
    }
  ]
})

describe('toModelSafeToolResult', () => {
  it('turns tool results the AI SDK would reject into valid JSON', () => {
    const raw = {
      ctl: Number.NaN,
      tsb: Number.POSITIVE_INFINITY,
      date: new Date('2026-11-30T00:00:00Z'),
      skipped: undefined,
      big: BigInt(7),
      nested: [{ v: Number.NaN }]
    }
    expect(modelMessageSchema.safeParse(asToolMessage(raw)).success).toBe(false)

    const safe = toModelSafeToolResult(raw)
    expect(safe).toEqual({
      ctl: null,
      tsb: null,
      date: '2026-11-30T00:00:00.000Z',
      big: '7',
      nested: [{ v: null }]
    })
    expect(modelMessageSchema.safeParse(asToolMessage(safe)).success).toBe(true)
  })
})
