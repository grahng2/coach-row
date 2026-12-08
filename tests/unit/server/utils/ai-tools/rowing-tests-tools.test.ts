import { describe, it, expect, vi, beforeEach } from 'vitest'
import { rowingTestTools } from '../../../../../server/utils/ai-tools/rowing-tests'
import { rowingTestService } from '../../../../../server/utils/services/rowingTestService'
import {
  loadRowingProfile,
  saveRowingZones
} from '../../../../../server/utils/services/rowingZoneEstimateService'
import {
  applyRowingThresholds,
  autoUpdateRowingThresholds,
  estimateRowingThresholds,
  setRowingZoneModel
} from '../../../../../server/utils/services/rowingThresholdService'

vi.mock('../../../../../server/utils/services/rowingTestService', () => ({
  rowingTestService: { create: vi.fn(), list: vi.fn(), remove: vi.fn() }
}))
vi.mock('../../../../../server/utils/services/rowingZoneEstimateService', () => ({
  loadRowingProfile: vi.fn(),
  saveRowingZones: vi.fn()
}))
vi.mock('../../../../../server/utils/services/rowingThresholdService', () => ({
  estimateRowingThresholds: vi.fn(),
  applyRowingThresholds: vi.fn(),
  autoUpdateRowingThresholds: vi.fn(),
  setRowingZoneModel: vi.fn()
}))
vi.mock('../../../../../server/utils/db', () => ({ prisma: {} }))

const opts = { toolCallId: '1', messages: [] } as any

const th = {
  lt1Watts: 180,
  lt2Watts: 220,
  lt1Hr: 150,
  lt2Hr: 160,
  maxHr: 190,
  confidence: 0.7,
  hrEstimated: false,
  sources: [],
  computedAt: '2026-12-01T00:00:00Z',
  stale: false
}
const estimate = (model = 'six', manual: any = null) =>
  ({
    window: '6m',
    thresholds: th,
    distribution: { days: 28, basis: null, seconds: [0, 0, 0], sessions: [0, 0, 0] },
    current: { profileId: 'p1', model, thresholds: th, manual, history: [] }
  }) as any

describe('rowing zone/test write tools', () => {
  const tools = rowingTestTools('user-1', { aiRequireToolApproval: false })
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(estimateRowingThresholds).mockResolvedValue(estimate())
    vi.mocked(applyRowingThresholds).mockResolvedValue(estimate())
  })

  it('follows aiRequireToolApproval, defaulting to always ask', async () => {
    expect(await (tools.apply_rowing_zones.needsApproval as any)()).toBe(false)
    expect(await (tools.delete_rowing_test.needsApproval as any)()).toBe(false)
    expect(await (tools.log_rowing_test.needsApproval as any)()).toBe(false)
    const strict = rowingTestTools('user-1', { aiRequireToolApproval: true })
    expect(await (strict.apply_rowing_zones.needsApproval as any)()).toBe(true)
    expect(await (rowingTestTools('user-1').log_rowing_test.needsApproval as any)()).toBe(true)
  })

  it('get_rowing_zones notes the estimate when nothing is saved', async () => {
    vi.mocked(estimateRowingThresholds).mockResolvedValueOnce({
      ...estimate(),
      current: { profileId: null, model: 'six', thresholds: null, manual: null, history: [] }
    })
    const res: any = await (tools.get_rowing_zones.execute as any)({}, opts)
    expect(res.note).toMatch(/No thresholds are saved/)
    expect(res.zones.from).toBe('estimate')
    expect(res.estimate).toBeTruthy()
  })

  it('saves explicit 2k / max HR, then force-updates thresholds', async () => {
    const res: any = await tools.apply_rowing_zones.execute!(
      { two_k_sec: 388, max_hr: 197, model: 'three' },
      opts
    )
    expect(saveRowingZones).toHaveBeenCalledWith('user-1', {
      twoKSec: 388,
      maxHr: 197,
      entered: true
    })
    expect(autoUpdateRowingThresholds).toHaveBeenCalledWith('user-1', 'Chat: 2k/max HR set', {
      force: true,
      ungated: true
    })
    expect(setRowingZoneModel).toHaveBeenCalledWith('user-1', 'three')
    expect(applyRowingThresholds).not.toHaveBeenCalled()
    expect(res.success).toBe(true)
    expect(res.thresholds.lt2.watts).toBe(220)
    expect(res.zones.some((l: string) => l.startsWith('UT2'))).toBe(true)
  })

  it('applies a window estimate with model and maps 422 to an error', async () => {
    await tools.apply_rowing_zones.execute!({ window: '6m', model: 'three' }, opts)
    expect(applyRowingThresholds).toHaveBeenCalledWith(
      'user-1',
      { window: '6m', model: 'three' },
      'Chat: applied estimate'
    )

    vi.mocked(applyRowingThresholds).mockRejectedValue({ statusCode: 422 })
    const res: any = await tools.apply_rowing_zones.execute!({ window: '6w' }, opts)
    expect(res.error).toMatch(/No rowing data/)
  })

  it('set_rowing_thresholds merges with existing lab values and validates', async () => {
    const run = (a: any) => tools.set_rowing_thresholds.execute!(a, opts) as any
    vi.mocked(loadRowingProfile).mockResolvedValue({
      zoneConfiguration: {
        rowingThresholds: { manual: { lt1Watts: 170, lt1Hr: 148, date: '2026-10-01', note: 'lab' } }
      }
    } as any)
    const res = await run({ lt2_watts: 230, date: '2026-12-01' })
    expect(applyRowingThresholds).toHaveBeenCalledWith(
      'user-1',
      {
        window: '12m',
        manual: { lt1Watts: 170, lt1Hr: 148, lt2Watts: 230, date: '2026-12-01', note: 'lab' }
      },
      'Chat: lab thresholds'
    )
    expect(res.success).toBe(true)

    vi.mocked(applyRowingThresholds).mockClear()
    expect((await run({ lt2_watts: 160 })).error).toMatch(/LT1 watts must be below/)
    expect((await run({ lt1_watts: 900 })).error).toMatch(/50 and 800/)
    expect((await run({ lt2_hr: 60 })).error).toMatch(/80 and 230/)
    expect((await run({})).error).toBeTruthy()
    expect(applyRowingThresholds).not.toHaveBeenCalled()

    await run({ clear: true })
    expect(applyRowingThresholds).toHaveBeenCalledWith(
      'user-1',
      { window: '12m', manual: null },
      'Chat: cleared lab thresholds'
    )
    expect((await run({ clear: true })).message).toMatch(/automatic again/)

    // No data: the service no longer 422s; the message says the current values stay.
    const empty = { ...th, lt1Watts: null, lt2Watts: null, lt1Hr: null, lt2Hr: null, maxHr: null }
    vi.mocked(applyRowingThresholds).mockResolvedValue({ ...estimate(), thresholds: empty })
    const cleared = await run({ clear: true })
    expect(cleared).toMatchObject({ success: true, cleared: true })
    expect(cleared.message).toMatch(/No rowing data/)
  })

  it('set_rowing_zone_model calls setRowingZoneModel', async () => {
    expect(await tools.set_rowing_zone_model.execute!({ model: 'three' }, opts)).toEqual({
      success: true,
      model: 'three'
    })
    expect(setRowingZoneModel).toHaveBeenCalledWith('user-1', 'three')
    expect(await (tools.set_rowing_thresholds.needsApproval as any)()).toBe(false)
    expect(await (rowingTestTools('user-1').set_rowing_zone_model.needsApproval as any)()).toBe(
      true
    )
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
