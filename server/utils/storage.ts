import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, normalize, resolve, sep } from 'node:path'
import { Storage } from '@google-cloud/storage'

const BUCKET_NAME = process.env.GCS_BUCKET_NAME || 'coach-wattz-public-assets'

// Initialize storage client
const getStorage = () => {
  const options: any = {
    projectId: process.env.GCLOUD_PROJECT || 'coach-app-481412'
  }

  // In production, we prefer environment variable for secrets
  if (process.env.GCS_KEY_JSON) {
    try {
      options.credentials = JSON.parse(process.env.GCS_KEY_JSON)
    } catch (e) {
      console.error('Failed to parse GCS_KEY_JSON', e)
    }
  } else if (process.env.NODE_ENV === 'development') {
    // In development, try to load from local file
    // The library handles keyFilename resolution relative to cwd
    options.keyFilename = 'gcs-key.json'
  }

  return new Storage(options)
}

const storage = getStorage()

/**
 * Keep uploads on disk (served by server/routes/local-uploads) when LOCAL_UPLOADS=true,
 * or in dev without GCS credentials.
 */
export const useLocalUploads = () =>
  process.env.LOCAL_UPLOADS === 'true' ||
  (process.env.NODE_ENV === 'development' &&
    !process.env.GCS_KEY_JSON &&
    !existsSync('gcs-key.json'))

/** LOCAL_UPLOADS_DIR (absolute or relative to cwd), else `.data/local-uploads`. */
export const localUploadsDir = () =>
  resolve(process.cwd(), process.env.LOCAL_UPLOADS_DIR || join('.data', 'local-uploads'))

/**
 * The AI SDK refuses to download localhost URLs (SSRF protection), so dev local uploads are
 * handed to the model as data URLs instead. Any other URL is returned unchanged.
 */
export async function inlineLocalUploadUrl(url: string, mediaType: string): Promise<string> {
  const marker = '/local-uploads/'
  const idx = url.indexOf(marker)
  if (idx === -1 || !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//.test(url)) return url
  const rel = normalize(decodeURIComponent(url.slice(idx + marker.length)))
  const dir = localUploadsDir()
  const file = join(dir, rel)
  if (rel.startsWith('..') || !file.startsWith(dir + sep)) return url
  try {
    return `data:${mediaType};base64,${(await readFile(file)).toString('base64')}`
  } catch {
    return url
  }
}

/** Inlines local-upload `file` parts (in place) on UI messages before model conversion. */
export async function inlineLocalUploadParts<T extends { parts?: any[] }>(
  messages: T[]
): Promise<T[]> {
  for (const message of messages) {
    for (const part of message?.parts || []) {
      if (part?.type === 'file' && typeof part.url === 'string') {
        part.url = await inlineLocalUploadUrl(part.url, part.mediaType)
      }
    }
  }
  return messages
}

async function saveLocalUpload(fileBuffer: Buffer | Uint8Array, filename: string) {
  const target = join(localUploadsDir(), filename)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, fileBuffer)
  const siteUrl = (process.env.NUXT_PUBLIC_SITE_URL || 'http://localhost:3099').replace(/\/$/, '')
  return `${siteUrl}/local-uploads/${filename}`
}

/**
 * Uploads a file to the public assets bucket
 * @param fileBuffer - The file content
 * @param filename - The target filename (e.g. 'logos/my-team.png')
 * @param contentType - MIME type of the file
 * @returns The public URL of the uploaded file
 */
export const uploadPublicAsset = async (
  fileBuffer: Buffer | Uint8Array,
  filename: string,
  contentType?: string
): Promise<string> => {
  if (useLocalUploads()) return saveLocalUpload(fileBuffer, filename)

  try {
    const bucket = storage.bucket(BUCKET_NAME)
    const file = bucket.file(filename)

    await file.save(Buffer.from(fileBuffer), {
      contentType,
      resumable: false, // Disable resumable uploads for small files (faster)
      metadata: {
        cacheControl: 'public, max-age=31536000' // Cache for 1 year
      }
    })

    // Return the public URL
    // Since we granted Storage Object Viewer to allUsers on the bucket,
    // this public URL will be accessible.
    return `https://storage.googleapis.com/${BUCKET_NAME}/${filename}`
  } catch (error) {
    console.error('GCS Upload Error:', error)
    throw createError({
      statusCode: 500,
      message: 'Failed to upload asset'
    })
  }
}
