import {
  ERR_ENCRYPTED_CENTRAL_DIRECTORY,
  ERR_UNSAFE_FILENAME,
  ERR_UNSUPPORTED_COMPRESSION,
  ERR_UNSUPPORTED_ENCRYPTION,
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipReader,
  type Entry,
} from '@zip.js/zip.js'
import { CgnlpImportIssue, importIssue } from './errors'
import { CGNLP_IMPORT_LIMITS, type CgnlpImportSource } from './model'

export const REQUIRED_CGNLP_ENTRIES = [
  'project.json',
  'templates.json',
  'cards.json',
  'deck.json',
  'assets.json',
] as const

const SUPPORTED_COMPRESSION_METHODS = new Set([0, 8])

export interface CgnlpArchiveContents {
  /** Every non-directory entry, expanded exactly once, keyed by its exact filename. */
  readonly fileBytes: ReadonlyMap<string, Uint8Array>
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function classifyArchiveError(error: unknown): CgnlpImportIssue {
  if (error instanceof CgnlpImportIssue) return error

  const message = errorMessage(error)
  if (message === ERR_UNSAFE_FILENAME) {
    return new CgnlpImportIssue('UNSAFE_ARCHIVE_PATH', 'The archive contains an unsafe entry path')
  }
  if (message === ERR_ENCRYPTED_CENTRAL_DIRECTORY || message === ERR_UNSUPPORTED_ENCRYPTION) {
    return new CgnlpImportIssue('ENCRYPTED_ARCHIVE', 'Encrypted archives are not supported')
  }
  if (message === ERR_UNSUPPORTED_COMPRESSION) {
    return new CgnlpImportIssue(
      'UNSUPPORTED_ARCHIVE',
      'The archive uses an unsupported compression method',
    )
  }
  return new CgnlpImportIssue('MALFORMED_ARCHIVE', `The .cgnlp archive is invalid: ${message}`)
}

async function toBytes(source: CgnlpImportSource): Promise<Uint8Array> {
  const size =
    source instanceof Uint8Array || source instanceof ArrayBuffer
      ? source.byteLength
      : source.size
  if (size > CGNLP_IMPORT_LIMITS.maxSourceBytes) {
    importIssue(
      'ARCHIVE_LIMIT_EXCEEDED',
      `The archive source exceeds ${CGNLP_IMPORT_LIMITS.maxSourceBytes} bytes`,
    )
  }
  if (source instanceof Uint8Array) return new Uint8Array(source)
  if (source instanceof ArrayBuffer) return new Uint8Array(source.slice(0))
  return new Uint8Array(await source.arrayBuffer())
}

export function isSafeCgnlpPath(path: string): boolean {
  if (
    path.length === 0 ||
    path.includes('\0') ||
    path.includes('\\') ||
    path.startsWith('/') ||
    /^[A-Za-z]:/u.test(path)
  ) {
    return false
  }
  const withoutTrailingSlash = path.endsWith('/') ? path.slice(0, -1) : path
  if (withoutTrailingSlash.length === 0) return false
  return withoutTrailingSlash
    .split('/')
    .every((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
}

function checkEntryMetadata(entry: Entry, index: number, expandedTotal: number): number {
  const name = entry.filename
  if (index >= CGNLP_IMPORT_LIMITS.maxEntries) {
    importIssue(
      'ARCHIVE_LIMIT_EXCEEDED',
      `The archive contains more than ${CGNLP_IMPORT_LIMITS.maxEntries} entries`,
    )
  }
  if (!isSafeCgnlpPath(name)) {
    importIssue('UNSAFE_ARCHIVE_PATH', `Unsafe archive path: ${name}`, { entry: name })
  }
  if (entry.encrypted) {
    importIssue('ENCRYPTED_ARCHIVE', `Encrypted entry is not supported: ${name}`, { entry: name })
  }
  if (entry.symlink) {
    importIssue('UNSUPPORTED_ARCHIVE', `Symbolic link entry is not supported: ${name}`, {
      entry: name,
    })
  }
  if (entry.diskNumberStart !== 0) {
    importIssue('UNSUPPORTED_ARCHIVE', `Multi-disk entry is not supported: ${name}`, { entry: name })
  }
  if (
    !Number.isSafeInteger(entry.compressedSize) ||
    !Number.isSafeInteger(entry.uncompressedSize) ||
    entry.compressedSize < 0 ||
    entry.uncompressedSize < 0
  ) {
    importIssue('UNSUPPORTED_ARCHIVE', `Invalid entry size metadata: ${name}`, { entry: name })
  }
  if (!SUPPORTED_COMPRESSION_METHODS.has(entry.compressionMethod)) {
    importIssue(
      'UNSUPPORTED_ARCHIVE',
      `Unsupported compression method ${entry.compressionMethod}: ${name}`,
      { entry: name },
    )
  }
  if (entry.uncompressedSize > CGNLP_IMPORT_LIMITS.maxEntryUncompressedBytes) {
    importIssue('ARCHIVE_LIMIT_EXCEEDED', `Entry exceeds the expanded-size limit: ${name}`, {
      entry: name,
    })
  }

  const nextTotal = expandedTotal + entry.uncompressedSize
  if (
    !Number.isSafeInteger(nextTotal) ||
    nextTotal > CGNLP_IMPORT_LIMITS.maxTotalUncompressedBytes
  ) {
    importIssue('ARCHIVE_LIMIT_EXCEEDED', 'The archive exceeds the total expanded-size limit')
  }

  if (entry.uncompressedSize > 0) {
    const ratio =
      entry.compressedSize === 0
        ? Number.POSITIVE_INFINITY
        : entry.uncompressedSize / entry.compressedSize
    if (ratio > CGNLP_IMPORT_LIMITS.maxCompressionRatio) {
      importIssue('ARCHIVE_LIMIT_EXCEEDED', `Entry exceeds the compression-ratio limit: ${name}`, {
        entry: name,
      })
    }
  }

  return nextTotal
}

export async function readCgnlpArchive(source: CgnlpImportSource): Promise<CgnlpArchiveContents> {
  let reader: ZipReader<Uint8Array> | undefined
  try {
    const bytes = await toBytes(source)
    reader = new ZipReader(new Uint8ArrayReader(bytes), {
      strictness: 'strict',
      filenameValidation: 'strict',
      checkCrc32: true,
      checkOverlappingEntry: true,
      useWebWorkers: false,
    })

    const entries: Entry[] = []
    const seen = new Set<string>()
    let expandedTotal = 0
    for await (const entry of reader.getEntriesGenerator()) {
      expandedTotal = checkEntryMetadata(entry, entries.length, expandedTotal)
      if (!entry.directory) {
        if (seen.has(entry.filename)) {
          importIssue('DUPLICATE_ARCHIVE_ENTRY', `Duplicate archive entry: ${entry.filename}`, {
            entry: entry.filename,
          })
        }
        seen.add(entry.filename)
      }
      entries.push(entry)
    }

    if ((reader.warnings?.length ?? 0) > 0) {
      importIssue('UNSUPPORTED_ARCHIVE', 'The archive contains unsupported structural warnings')
    }

    for (const required of REQUIRED_CGNLP_ENTRIES) {
      if (!seen.has(required)) {
        importIssue('MISSING_REQUIRED_ENTRY', `Missing required entry: ${required}`, {
          entry: required,
        })
      }
    }

    const fileBytes = new Map<string, Uint8Array>()
    for (const entry of entries) {
      if (entry.directory) continue
      const data = await entry.getData(new Uint8ArrayWriter(), {
        strictness: 'strict',
        checkLocalDirectory: true,
        checkCrc32: true,
        checkOverlappingEntry: true,
        useWebWorkers: false,
      })
      fileBytes.set(entry.filename, data)
    }

    return Object.freeze({ fileBytes })
  } catch (error) {
    throw classifyArchiveError(error)
  } finally {
    await reader?.close()
  }
}
