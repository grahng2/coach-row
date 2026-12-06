import { describe, it, expect, vi, beforeEach } from 'vitest'
import { rowingTestTools } from '../../../../../server/utils/ai-tools/rowing-tests'
import { rowingTestService } from '../../../../../server/utils/services/rowingTestService'
import {
  applyRowingZoneEstimate,
  estimateRowingZones,
  saveRowingZones
} from '../../../../../server/utils/services/rowingZoneEstimateService'
import { rowingPowerZonesFromSplit, rowingHrZones } from '../../../../../shared/rowing'

vi.mock('../../../../../server/utils/services/rowingTestService', () => ({
  rowingTestService: { create: vi.fn(), list: vi.fn(), remove: vi.fn() }
}))
vi.mock('../../../../../server/utils/services/rowingZoneEstimateService', () => ({
  estimateRowingZones: vi.fn(),
  applyRowingZoneEstimate: vi.fn(),
  saveRowingZones: vi.fn()
}))
vi.mock('../../../../../server/utils/db', () => ({ prisma: {} }))

const opts = { toolCallId: '1', messages: [] } as any

describe('rowing zone/test write tools', () => {
  const tools = rowingTestTools('user-1', { aiRequireToolApproval: false })
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(estimateRowingZones).mockResolvedValue({
      current: {
        twoKSec: 388,
        maxHr: 197,
        powerZones: rowingPowerZonesFromSplit(97),
        hrZones: rowingHrZones(197)
      }
    } as any)
  })

  it('follows aiRequireToolApproval, defaulting to always ask', async () => {
    expect(await (tools.apply_rowing_zones.needsApproval as any)()).toBe(false)
    expect(await (tools.delete_rowing_test.needsApproval as any)()).toBe(false)
    expect(await (tools.log_rowing_test.needsApproval as any)()).toBe(false)
    const strict = rowingTestTools('user-1', { aiRequireToolApproval: true })
    expect(await (strict.apply_rowing_zones.needsApproval as any)()).toBe(true)
    expect(await (rowingTestTools('user-1').log_rowing_test.needsApproval as any)()).toBe(true)
  })

  it('get_rowing_zones includes the estimate when nothing is saved', async () => {
    expect((await (tools.get_rowing_zones.execute as any)({}, opts)).estimate).toBeUndefined()
    vi.mocked(estimateRowingZones).mockResolvedValueOnce({
      window: '6w',
      twoK: null,
      maxHr: null,
      powerZones: null,
      hrZones: null,
      current: { twoKSec: null, maxHr: null, powerZones: null, hrZones: null }
    } as any)
    const res: any = await (tools.get_rowing_zones.execute as any)({}, opts)
    expect(res.note).toMatch(/No rowing zones are saved/)
    expect(res.estimate).toBeDefined()
  })

  it('saves explicit 2k / max HR and returns formatted zones', async () => {
    const res: any = await tools.apply_rowing_zones.execute!({ two_k_sec: 388, max_hr: 197 }, opts)
    expect(saveRowingZones).toHaveBeenCalledWith('user-1', { twoKSec: 388, maxHr: 197 })
    expect(applyRowingZoneEstimate).not.toHaveBeenCalled()
    expect(res.success).toBe(true)
    expect(res.two_k).toBe('6:28.0 (1:37.0 /500m)')
    expect(res.zones.find((l: string) => l.startsWith('UT2'))).toMatch(
      /\/500m · .* W · 18–20 spm · HR/
    )
  })

  it('applies a window estimate and maps 422 to an error', async () => {
    await tools.apply_rowing_zones.execute!({ window: '6m' }, opts)
    expect(applyRowingZoneEstimate).toHaveBeenCalledWith('user-1', '6m')

    vi.mocked(applyRowingZoneEstimate).mockRejectedValue({ statusCode: 422 })
    const res: any = await tools.apply_rowing_zones.execute!({ window: '6w' }, opts)
    expect(res.error).toMatch(/No rowing data/)
  })

  it('validates ranges and argument combinations', async () => {
    const run = (a: any) => tools.apply_rowing_zones.execute!(a, opts) as any
    expect((await run({ two_k_sec: 7 })).error).toMatch(/implausible/)
    expect((await run({ max_hr: 250 })).error).toMatch(/100 and 230/)
    expect((await run({})).error).toBeTruthy()
    expect((await run({ window: '6w', max_hr: 190 })).error).toBeTruthy()
    expect(saveRowingZones).not.toHaveBeenCalled()
  })

  it('deletes a test via the service (ownership enforced there)', async () => {
    vi.mocked(rowingTestService.remove).mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    expect(await tools.delete_rowing_test.execute!({ id: 't1' }, opts)).toEqual({
      success: true,
      id: 't1'
    })
    expect(rowingTestService.remove).toHaveBeenCalledWith('user-1', 't1')
    expect(await tools.delete_rowing_test.execute!({ id: 'x' }, opts)).toEqual({
      error: 'Test result not found'
    })
  })
})
