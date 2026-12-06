import { describe, expect, it } from 'vitest'
import { isBypassRequestAllowed } from '../../../../server/utils/bypass-request-guard'

describe('isBypassRequestAllowed', () => {
  it('allows loopback hosts on any port', () => {
    for (const host of ['localhost:3099', '127.0.0.1:3099', '[::1]:3099', 'localhost']) {
      expect(isBypassRequestAllowed('GET', { host })).toBe(true)
    }
  })

  it('rejects non-loopback or missing Host (DNS rebinding)', () => {
    expect(isBypassRequestAllowed('GET', { host: 'evil.example:3099' })).toBe(false)
    expect(isBypassRequestAllowed('GET', { host: 'localhost.evil.example' })).toBe(false)
    expect(isBypassRequestAllowed('GET', { host: '192.168.1.5:3099' })).toBe(false)
    expect(isBypassRequestAllowed('GET', {})).toBe(false)
  })

  it('allows cross-site top-level GETs (OAuth callbacks)', () => {
    expect(
      isBypassRequestAllowed('GET', { host: 'localhost:3099', 'sec-fetch-site': 'cross-site' })
    ).toBe(true)
  })

  it('allows same-origin and header-less writes', () => {
    const host = 'localhost:3099'
    expect(isBypassRequestAllowed('POST', { host })).toBe(true)
    expect(
      isBypassRequestAllowed('POST', {
        host,
        'sec-fetch-site': 'same-origin',
        origin: 'http://localhost:3099'
      })
    ).toBe(true)
    expect(isBypassRequestAllowed('DELETE', { host, 'sec-fetch-site': 'none' })).toBe(true)
  })

  it('rejects cross-site writes', () => {
    const host = 'localhost:3099'
    expect(isBypassRequestAllowed('POST', { host, 'sec-fetch-site': 'cross-site' })).toBe(false)
    expect(isBypassRequestAllowed('POST', { host, 'sec-fetch-site': 'same-site' })).toBe(false)
    expect(isBypassRequestAllowed('PUT', { host, origin: 'https://evil.example' })).toBe(false)
    expect(isBypassRequestAllowed('POST', { host, origin: 'null' })).toBe(false)
  })
})
