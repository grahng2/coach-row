import { describe, expect, it } from 'vitest'
import {
  getToolsWithContext,
  TEMPORARILY_DISABLED_CHAT_TOOLS
} from '../../../../../server/utils/ai-tools'
import {
  CHAT_CORE_TOOL_NAMES,
  getChatSkillManifests
} from '../../../../../server/utils/chat/skills'

describe('chat tool coverage', () => {
  it('routes every enabled chat tool through at least one skill or the core set', () => {
    const tools = getToolsWithContext('user-1', 'UTC', {
      nutritionTrackingEnabled: true,
      aiRequireToolApproval: true
    } as any)
    const routable = new Set([
      ...CHAT_CORE_TOOL_NAMES,
      ...Object.values(getChatSkillManifests()).flatMap((skill: any) => skill.toolNames)
    ])
    const unreachable = Object.keys(tools).filter(
      (name) => !TEMPORARILY_DISABLED_CHAT_TOOLS.has(name) && !routable.has(name)
    )
    expect(unreachable).toEqual([])
  })

  it('keeps nutrition settings tools when nutrition tracking is off', () => {
    const tools = getToolsWithContext('user-1', 'UTC', {
      nutritionTrackingEnabled: false,
      aiRequireToolApproval: true
    } as any)
    expect(tools).toHaveProperty('update_nutrition_settings')
    expect(tools).not.toHaveProperty('log_nutrition_meal')
  })
})
