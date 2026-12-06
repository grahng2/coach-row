// @vitest-environment nuxt

import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref, nextTick } from 'vue'
import { setActivePinia, createPinia } from 'pinia'
import { useIntegrationStore } from '../../../../app/stores/integrations'

const { toastAdd, mockRuns, failedHandlers } = vi.hoisted(() => ({
  toastAdd: vi.fn(),
  mockRuns: { value: [] as any[] },
  failedHandlers: {} as Record<string, (run: any) => Promise<void>>
}))
const runsRef = ref<any[]>([])
mockRuns.value = runsRef as any

mockNuxtImport('useToast', () => () => ({ add: toastAdd, toasts: { value: [] }, update: vi.fn() }))
mockNuxtImport('useUserRunsState', () => () => ({
  runs: mockRuns.value,
  onTaskCompleted: vi.fn(),
  onTaskFailed: vi.fn((task: string, cb: (run: any) => Promise<void>) => {
    failedHandlers[task] = cb
  })
}))

describe('useIntegrationStore Pinia Store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    vi.stubGlobal('$fetch', vi.fn())
    runsRef.value = []
  })

  it('initializes with default status and computes connection flags correctly', () => {
    const store = useIntegrationStore()
    expect(store.integrationStatus).toBeNull()
    expect(store.intervalsConnected).toBe(false)
    expect(store.whoopConnected).toBe(false)
    expect(store.fitbitConnected).toBe(false)
    expect(store.lastSyncTime).toBeNull()
  })

  it('fetches integration status and updates computed connection properties', async () => {
    const mockStatus = {
      integrations: [
        {
          provider: 'intervals',
          connected: true,
          lastSyncAt: '2026-03-10T10:00:00Z',
          isOAuthApp: true
        },
        { provider: 'whoop', connected: true, lastSyncAt: '2026-03-09T10:00:00Z', isOAuthApp: true }
      ]
    }

    vi.stubGlobal('$fetch', vi.fn().mockResolvedValue(mockStatus))

    const store = useIntegrationStore()
    await store.fetchStatus()

    expect(store.intervalsConnected).toBe(true)
    expect(store.whoopConnected).toBe(true)
    expect(store.fitbitConnected).toBe(false)
    expect(store.oauthAppCount).toBe(2)
    expect(store.lastSyncTime).toBe('2026-03-10T10:00:00Z')
  })

  it('syncAllData silent: no toast, spins until the ingest-all run finishes', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ integrations: [] })
    vi.stubGlobal('$fetch', fetchMock)
    const store = useIntegrationStore()

    await store.syncAllData({ silent: true })
    expect(store.syncingData).toBe(true)
    expect(toastAdd).not.toHaveBeenCalled()

    runsRef.value = [{ id: 'r1', taskIdentifier: 'ingest-all', status: 'EXECUTING', startedAt: '' }]
    await nextTick()
    expect(store.syncingData).toBe(true)

    runsRef.value = []
    await nextTick()
    expect(store.syncingData).toBe(false)
    expect(fetchMock).toHaveBeenCalledWith('/api/integrations/status')
  })

  it('adopts an ingest-all run started elsewhere (e.g. another tab)', async () => {
    const store = useIntegrationStore()
    runsRef.value = [{ id: 'r2', taskIdentifier: 'ingest-all', status: 'QUEUED', startedAt: '' }]
    await nextTick()
    expect(store.syncingData).toBe(true)
  })

  it('resets syncingData and shows a Sync Failed toast when the ingest-all run fails', async () => {
    vi.stubGlobal('$fetch', vi.fn().mockResolvedValue({ integrations: [] }))
    const store = useIntegrationStore()
    store.syncingData = true

    await failedHandlers['ingest-all']!({ error: { message: 'Ingestion blew up' } })

    expect(store.syncingData).toBe(false)
    expect(toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({ color: 'error', description: 'Ingestion blew up' })
    )
  })
})
