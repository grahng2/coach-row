import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.stubGlobal('defineEventHandler', (fn: any) => fn)
vi.stubGlobal('defineRouteMeta', () => undefined)
let body: unknown
vi.stubGlobal('readValidatedBody', async (_e: unknown, parse: (b: unknown) => unknown) =>
  parse(body)
)

const requireAuth = vi.fn()
const applyRowingThresholds = vi.fn()
const estimateRowingThresholds = vi.fn()
const setRowingZoneModel = vi.fn()

vi.mock('../../../../../server/utils/auth-guard', () => ({ requireAuth }))
vi.mock('../../../../../server/utils/services/rowingThresholdService', () => ({
  applyRowingThresholds,
  estimateRowingThresholds,
  setRowingZoneModel
}))

const run = async (b: unknown) => {
  body = b
  const { default: handler } =
    await import('../../../../../server/api/performance/rowing-zones.post')
  return (handler as any)({})
}

describe('POST /api/performance/rowing-zones', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    requireAuth.mockResolvedValue({ id: 'u1' })
    estimateRowingThresholds.mockResolvedValue({ est: true })
    applyRowingThresholds.mockResolvedValue({ applied: true })
  })

  it('model only switches the model without applying', async () => {
    expect(await run({ model: 'three' })).toEqual({ est: true })
    expect(setRowingZoneModel).toHaveBeenCalledWith('u1', 'three')
    expect(applyRowingThresholds).not.toHaveBeenCalled()
  })

  it('window applies the estimate', async () => {
    await run({ window: '6w' })
    expect(applyRowingThresholds).toHaveBeenCalledWith(
      'u1',
      { window: '6w' },
      'Updated from Performance page'
    )
  })

  it('manual values are applied as lab values; null clears', async () => {
    await run({ manual: { lt1Watts: 220, lt2Watts: 260, lt1Hr: 150, lt2Hr: 170, maxHr: 190 } })
    expect(applyRowingThresholds.mock.calls[0]![2]).toBe('Lab values entered')
    await run({ window: '6m', manual: null })
    expect(applyRowingThresholds.mock.calls[1]![1]).toEqual({ window: '6m', manual: null })
  })

  it('rejects out-of-range or misordered values', async () => {
    await expect(run({ manual: { lt1Watts: 30 } })).rejects.toThrow()
    await expect(run({ manual: { lt1Watts: 260, lt2Watts: 220 } })).rejects.toThrow()
    await expect(run({ manual: { lt2Hr: 180, maxHr: 175 } })).rejects.toThrow()
    expect(applyRowingThresholds).not.toHaveBeenCalled()
  })
})
