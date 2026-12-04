/**
 * The chat lives in a side panel (layouts/default.vue), not a page.
 * Every navigation to /chat opens the panel with the query as context.
 */
export default defineNuxtRouteMiddleware((to, from) => {
  if (to.path !== '/chat') return
  // Hydrating a hard load: SSR already opened the panel (state is in the payload) and
  // rendered /chat, so redirecting now would mismatch. layouts/default.vue redirects on mount.
  if (import.meta.client && useNuxtApp().isHydrating) return

  const str = (value: unknown) => (typeof value === 'string' && value ? value : undefined)
  useChatPanel().open({
    room: str(to.query.room),
    workoutId: str(to.query.workoutId),
    isPlanned: to.query.isPlanned === 'true',
    recommendationId: str(to.query.recommendationId),
    initialMessage: str(to.query.initialMessage)
  })

  // SSR: a server redirect is an HTTP 302 that drops useState, so render the
  // (empty) /chat page and let the client redirect after hydration.
  if (import.meta.server) return

  // Client-side link from a real page: stay where we are.
  if (from.matched.length && from.path !== '/chat') {
    return abortNavigation()
  }

  // Hard load: land on the dashboard; panel state survives via useState.
  return navigateTo('/dashboard', { replace: true })
})
