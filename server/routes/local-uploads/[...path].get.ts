import { createReadStream, existsSync } from 'node:fs'
import { extname, join, normalize, sep } from 'node:path'
import { LOCAL_UPLOADS_DIR } from '../../utils/storage'

const TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm'
}

/** Serves dev-only local uploads (see uploadPublicAsset). Disabled outside development. */
export default defineEventHandler((event) => {
  if (process.env.NODE_ENV !== 'development') {
    throw createError({ statusCode: 404 })
  }
  const rel = normalize(getRouterParam(event, 'path') || '')
  const file = join(LOCAL_UPLOADS_DIR, rel)
  if (rel.startsWith('..') || !file.startsWith(LOCAL_UPLOADS_DIR + sep) || !existsSync(file)) {
    throw createError({ statusCode: 404 })
  }
  setHeader(event, 'Content-Type', TYPES[extname(file).toLowerCase()] || 'application/octet-stream')
  setHeader(event, 'X-Content-Type-Options', 'nosniff')
  return sendStream(event, createReadStream(file))
})
