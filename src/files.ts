import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export type UploadKind = 'photo' | 'document'

export type StagedUpload = {
  /** Canonical path of the file the user selected. */
  originalPath: string
  /** Per-draft directory under data/outbox that holds the staged copy. */
  stagedDir: string
  /** Exact local copy that Telegram will upload. */
  stagedPath: string
  name: string
  size: number
  mimeType: string
}

/** Telegram's limit for a photo message. */
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024
/** Telegram's limit for a media caption. */
export const MAX_CAPTION_LENGTH = 1024

const PHOTO_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])

const MIME_BY_EXTENSION: Record<string, string> = {
  '7z': 'application/x-7z-compressed',
  avi: 'video/x-msvideo',
  csv: 'text/csv',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  gif: 'image/gif',
  gz: 'application/gzip',
  heic: 'image/heic',
  html: 'text/html',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  js: 'text/javascript',
  json: 'application/json',
  m4a: 'audio/mp4',
  md: 'text/markdown',
  mkv: 'video/x-matroska',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odt: 'application/vnd.oasis.opendocument.text',
  ogg: 'audio/ogg',
  pdf: 'application/pdf',
  png: 'image/png',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  py: 'text/x-python',
  rar: 'application/vnd.rar',
  svg: 'image/svg+xml',
  tar: 'application/x-tar',
  text: 'text/plain',
  ts: 'text/typescript',
  txt: 'text/plain',
  wav: 'audio/wav',
  webm: 'video/webm',
  webp: 'image/webp',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xml: 'application/xml',
  yaml: 'application/yaml',
  yml: 'application/yaml',
  zip: 'application/zip',
}

/**
 * Expand a user-supplied path. Relative paths are resolved against the MCP
 * proxy's working directory before they cross the Unix socket, because the
 * shared daemon runs from the project directory instead of the client's.
 */
export function resolveInputPath(input: string): string {
  const trimmed = input.trim()
  let expanded = trimmed
  if (trimmed === '~') expanded = os.homedir()
  else if (trimmed.startsWith('~/')) expanded = path.join(os.homedir(), trimmed.slice(2))
  return path.resolve(expanded)
}

function mimeForName(name: string): string {
  return MIME_BY_EXTENSION[path.extname(name).toLowerCase().slice(1)] ?? 'application/octet-stream'
}

function readHeader(filePath: string): Buffer {
  const fd = fs.openSync(filePath, 'r')
  try {
    const buffer = Buffer.alloc(12)
    const read = fs.readSync(fd, buffer, 0, buffer.length, 0)
    return buffer.subarray(0, read)
  } finally {
    fs.closeSync(fd)
  }
}

/** Detect the photo formats Telegram accepts by their magic bytes, not just the extension. */
function sniffImageMime(filePath: string): string | undefined {
  let header: Buffer
  try {
    header = readHeader(filePath)
  } catch {
    return undefined
  }

  if (header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    header.length >= 8 &&
    header.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'image/png'
  }
  if (
    header.length >= 12 &&
    header.toString('ascii', 0, 4) === 'RIFF' &&
    header.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp'
  }
  return undefined
}

function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Validate a local file and copy it into the draft's private outbox directory.
 * The copy is what gets sent, so the bytes the user approves cannot be swapped
 * by editing the original file after the approval prompt appears.
 */
export function stageUpload(options: {
  filePath: string
  kind: UploadKind
  draftId: string
  outboxDir: string
  maxUploadBytes: number
}): StagedUpload {
  const { filePath, kind, draftId, outboxDir, maxUploadBytes } = options

  if (!path.isAbsolute(filePath)) {
    throw new Error(`filePath must be an absolute path; got "${filePath}".`)
  }

  let realPath: string
  try {
    realPath = fs.realpathSync(filePath)
  } catch (error) {
    throw new Error(`Cannot read "${filePath}": ${describeError(error)}`)
  }

  let stats: fs.Stats
  try {
    stats = fs.statSync(realPath)
  } catch (error) {
    throw new Error(`Cannot stat "${filePath}": ${describeError(error)}`)
  }
  if (!stats.isFile()) throw new Error(`"${filePath}" is not a regular file.`)
  if (stats.size === 0) throw new Error(`"${filePath}" is empty; Telegram will not accept an empty file.`)

  try {
    fs.accessSync(realPath, fs.constants.R_OK)
  } catch {
    throw new Error(`"${filePath}" is not readable by this process.`)
  }

  const name = path.basename(realPath)
  if (!name || name === '.' || name === '..') {
    throw new Error(`Could not determine a file name for "${filePath}".`)
  }

  let mimeType: string
  let limit: number
  if (kind === 'photo') {
    mimeType = sniffImageMime(realPath) ?? ''
    if (!PHOTO_MIME_TYPES.has(mimeType)) {
      throw new Error(
        `"${name}" is not a JPEG, PNG, or WebP image. Use send_document for other file types.`,
      )
    }
    limit = Math.min(MAX_PHOTO_BYTES, maxUploadBytes)
  } else {
    mimeType = mimeForName(name)
    limit = maxUploadBytes
  }

  if (stats.size > limit) {
    throw new Error(`"${name}" is ${formatMegabytes(stats.size)}; the limit is ${formatMegabytes(limit)}.`)
  }

  const stagedDir = path.join(outboxDir, draftId)
  const stagedPath = path.join(stagedDir, name)
  try {
    fs.mkdirSync(stagedDir, { recursive: true, mode: 0o700 })
    fs.copyFileSync(realPath, stagedPath, fs.constants.COPYFILE_EXCL)
    const copied = fs.statSync(stagedPath)
    if (copied.size !== stats.size) {
      throw new Error('the file changed while it was being prepared')
    }
    fs.chmodSync(stagedPath, 0o600)
  } catch (error) {
    fs.rmSync(stagedDir, { recursive: true, force: true })
    throw new Error(`Could not stage "${name}" for sending: ${describeError(error)}`)
  }

  return {
    originalPath: realPath,
    stagedDir,
    stagedPath,
    name,
    size: stats.size,
    mimeType,
  }
}

/** Remove a draft's staged copy and its private directory. */
export function removeStagedUpload(stagedDir: string): void {
  fs.rmSync(stagedDir, { recursive: true, force: true })
}
