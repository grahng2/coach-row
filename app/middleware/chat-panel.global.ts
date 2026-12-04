/**
 * The chat lives in a side panel (layouts/default.vue), not a page.
 * Every navigation to /chat opens the panel with the query as context.
 */
export default defineNuxtRouteMiddleware((to, from) => {
  if (to.path !== '/chat') return

  const str = (value: unknown) => (typeof value === 'string' && value ? value : undefined)
  useChatPanel().open({
    room: str(to.query.room),
    workoutId: str(to.query.workoutId),
    isPlanned: to.query.isPlanned === 'true',
    recommendationId: str(to.query.recommendationId),
    initialMessage: str(to.query.initialMessage)
  })

  // Client-side link from a real page: stay where we are.
  if (import.meta.client && from.matched.length && from.path !== '/chat') {
    return abortNavigation()
  }

  // Hard load / SSR: land on the dashboard; panel state survives via useState.
  return navigateTo('/dashboard', { replace: true })
})
