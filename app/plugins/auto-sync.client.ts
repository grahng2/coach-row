/**
 * Syncs all connected integrations when the app opens and every 5 minutes while it's visible
 * (and on return to the tab if the last sync is older than that). The last sync time is in
 * localStorage, so reloads and extra tabs don't sync again within the 5 minutes. Silent: a sync
 * already running is rejected by the server (409), which is fine here.
 */
const INTERVAL_MS = 5 * 60 * 1000
const STORAGE_KEY = 'coach-row:auto-sync-at'

export default defineNuxtPlugin((nuxtApp) => {
  async function sync() {
    const last = Number(localStorage.getItem(STORAGE_KEY)) || 0
    if (document.hidden || Date.now() - last < INTERVAL_MS - 5000) return
    if (!useAuth().data.value?.user) return
    localStorage.setItem(STORAGE_KEY, String(Date.now()))
    try {
      await ($fetch as any)('/api/integrations/sync', { method: 'POST', body: { provider: 'all' } })
    } catch {
      // In progress, offline or signed out: try again next tick.
    }
  }

  nuxtApp.hook('app:mounted', () => {
    void sync()
    // Check every minute; sync() itself enforces the 5-minute gap across tabs.
    setInterval(() => void sync(), 60 * 1000)
    document.addEventListener('visibilitychange', () => void sync())
  })
})
