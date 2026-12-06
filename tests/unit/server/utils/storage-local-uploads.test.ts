import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  inlineLocalUploadUrl,
  localUploadsDir,
  uploadPublicAsset,
  useLocalUploads
} from '../../../../server/utils/storage'

vi.mock('@google-cloud/storage', () => ({
  Storage: class {
    bucket() {
      throw new Error('GCS must not be used')
    }
  }
}))

describe('local uploads', () => {
  let dir: string | undefined
  afterEach(async () => {
    vi.unstubAllEnvs()
    if (dir) await rm(dir, { recursive: true, force: true })
    dir = undefined
  })

  it('is enabled by LOCAL_UPLOADS=true outside development', () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('LOCAL_UPLOADS', '')
    expect(useLocalUploads()).toBe(false)
    vi.stubEnv('LOCAL_UPLOADS', 'true')
    expect(useLocalUploads()).toBe(true)
  })

  it('resolves LOCAL_UPLOADS_DIR relative to cwd, defaulting to .data/local-uploads', () => {
    vi.stubEnv('LOCAL_UPLOADS_DIR', '')
    expect(localUploadsDir()).toBe(join(process.cwd(), '.data', 'local-uploads'))
    vi.stubEnv('LOCAL_UPLOADS_DIR', 'data/uploads')
    expect(localUploadsDir()).toBe(join(process.cwd(), 'data', 'uploads'))
    vi.stubEnv('LOCAL_UPLOADS_DIR', '/abs/uploads')
    expect(localUploadsDir()).toBe('/abs/uploads')
  })

  it('writes to LOCAL_UPLOADS_DIR and inlines the returned URL, blocking traversal', async () => {
    dir = await mkdtemp(join(tmpdir(), 'uploads-'))
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('LOCAL_UPLOADS', 'true')
    vi.stubEnv('LOCAL_UPLOADS_DIR', dir)
    vi.stubEnv('NUXT_PUBLIC_SITE_URL', 'http://localhost:3000')

    const url = await uploadPublicAsset(Buffer.from('hi'), 'chat/a.png', 'image/png')
    expect(url).toBe('http://localhost:3000/local-uploads/chat/a.png')
    expect(await readFile(join(dir, 'chat/a.png'), 'utf8')).toBe('hi')
    expect(await inlineLocalUploadUrl(url, 'image/png')).toBe(
      `data:image/png;base64,${Buffer.from('hi').toString('base64')}`
    )
    const evil = 'http://localhost:3000/local-uploads/..%2F..%2Fetc%2Fpasswd'
    expect(await inlineLocalUploadUrl(evil, 'image/png')).toBe(evil)
  })
})
