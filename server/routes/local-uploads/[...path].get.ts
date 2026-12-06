import { createReadStream, existsSync } from 'node:fs'
import { extname, join, normalize, sep } from 'node:path'
import { localUploadsDir, useLocalUploads } from '../../utils/storage'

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

/** Serves local uploads (see uploadPublicAsset). 404 unless local uploads are enabled. */
export default defineEventHandler((event) => {
  if (!useLocalUploads()) {
    throw createError({ statusCode: 404 })
  }
  const dir = localUploadsDir()
  const rel = normalize(getRouterParam(event, 'path') || '')
  const file = join(dir, rel)
  if (rel.startsWith('..') || !file.startsWith(dir + sep) || !existsSync(file)) {
    throw createError({ statusCode: 404 })
  }
  setHeader(event, 'Content-Type', TYPES[extname(file).toLowerCase()] || 'application/octet-stream')
  setHeader(event, 'X-Content-Type-Options', 'nosniff')
  return sendStream(event, createReadStream(file))
})
