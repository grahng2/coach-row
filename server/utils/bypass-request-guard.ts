// Guards the AUTH_BYPASS_USER auto-login against cross-site requests and DNS rebinding.
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

type Headers = Record<string, string | string[] | undefined>

function header(headers: Headers, name: string): string | undefined {
  const value = headers[name]
  return Array.isArray(value) ? value[0] : value
}

function isLoopbackUrl(url: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(url).hostname)
  } catch {
    return false
  }
}

/** Header names must be lowercase (as in Node's IncomingMessage.headers). */
export function isBypassRequestAllowed(method: string | undefined, headers: Headers): boolean {
  const host = header(headers, 'host')
  if (!host || !isLoopbackUrl(`http://${host}`)) return false

  if (SAFE_METHODS.has((method || 'GET').toUpperCase())) return true

  const fetchSite = header(headers, 'sec-fetch-site')
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return false

  const origin = header(headers, 'origin')
  if (origin !== undefined && !isLoopbackUrl(origin)) return false

  return true
}
