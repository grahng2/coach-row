import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearSharedGets, sharedGet } from '../../../../app/utils/shared-get'

describe('sharedGet', () => {
  afterEach(() => {
    clearSharedGets()
    vi.unstubAllGlobals()
  })

  it('reuses a recent identical request, refetches when fresh, and copies per caller', async () => {
    const fetchMock = vi.fn(async () => ({ value: fetchMock.mock.calls.length }))
    vi.stubGlobal('$fetch', fetchMock)

    const a = await sharedGet('/api/x', { query: { days: 7 } })
    const b = await sharedGet('/api/x', { query: { days: 7 } })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(b).toEqual(a)
    expect(b).not.toBe(a)

    await sharedGet('/api/x', { query: { days: 1 } })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    const fresh = await sharedGet('/api/x', { query: { days: 7 }, fresh: true })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(await sharedGet('/api/x', { query: { days: 7 } })).toEqual(fresh)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('does not reuse failed or expired requests', async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue({ ok: 1 })
    vi.stubGlobal('$fetch', fetchMock)

    await expect(sharedGet('/api/y')).rejects.toThrow('boom')
    await expect(sharedGet('/api/y')).resolves.toEqual({ ok: 1 })
    await sharedGet('/api/y', { maxAgeMs: 0 })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })
})
