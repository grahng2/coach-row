/**
 * Coalesces identical GETs issued by sibling dashboard widgets during page load
 * (e.g. AthleteProfileCard and dashboard.vue both loading today's nutrition).
 * A call reuses a response started less than `maxAgeMs` ago; pass `fresh: true`
 * after a mutation or on an explicit refresh to always hit the server (the fresh
 * response then becomes the shared one). Client-only: on the server every call
 * goes straight to $fetch so responses are never shared between requests.
 */
const recent = new Map<string, { at: number; promise: Promise<unknown> }>()

export function sharedGet<T = any>(
  url: string,
  options: { query?: Record<string, unknown>; fresh?: boolean; maxAgeMs?: number } = {}
): Promise<T> {
  const { query, fresh = false, maxAgeMs = 5000 } = options
  if (import.meta.server) return ($fetch as any)(url, { query })

  const key = `${url}?${JSON.stringify(query ?? {})}`
  const hit = recent.get(key)
  // Each caller gets its own copy so one widget mutating its data can't affect another.
  const copy = (promise: Promise<unknown>) =>
    promise.then((data) => structuredClone(data)) as Promise<T>
  if (!fresh && hit && Date.now() - hit.at < maxAgeMs) return copy(hit.promise)

  const promise = ($fetch as any)(url, { query }) as Promise<unknown>
  const entry = { at: Date.now(), promise }
  recent.set(key, entry)
  // A failed request must not be reused.
  promise.catch(() => {
    if (recent.get(key) === entry) recent.delete(key)
  })
  return copy(promise)
}

/** Drops shared responses, e.g. on logout so the next user never sees them. */
export function clearSharedGets() {
  recent.clear()
}
