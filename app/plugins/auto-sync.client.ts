/**
 * Syncs all connected integrations when the app opens and every 5 minutes while it's visible
 * (and on return to the tab if the last sync is older than that). The last sync time is in
 * localStorage, so reloads and extra tabs don't sync again within the 5 minutes. Goes through the
 * integration store (silent: no toasts) so the global Sync button spins and lastSyncTime updates;
 * a sync already running is rejected by the server (409), which the store handles.
 */
const INTERVAL_MS = 5 * 60 * 1000
const STORAGE_KEY = 'coach-row:auto-sync-at'

export default defineNuxtPlugin((nuxtApp) => {
  async function sync() {
    const last = Number(localStorage.getItem(STORAGE_KEY)) || 0
    if (document.hidden || Date.now() - last < INTERVAL_MS - 5000) return
    if (!useAuth().data.value?.user) return
    localStorage.setItem(STORAGE_KEY, String(Date.now()))
    // syncAllData catches its own errors (409 in progress, offline): try again next tick.
    await useIntegrationStore().syncAllData({ silent: true })
  }

  nuxtApp.hook('app:mounted', () => {
    void sync()
    // Check every minute; sync() itself enforces the 5-minute gap across tabs.
    setInterval(() => void sync(), 60 * 1000)
    document.addEventListener('visibilitychange', () => void sync())
  })
})
