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
import { CgnldImportIssue, importIssue } from './errors'
import { CGNLD_IMPORT_LIMITS, type CgnldImportSource } from './model'

const REQUIRED_JSON_ENTRIES = ['manifest.json', 'cards.json', 'deck.json'] as const
const SUPPORTED_COMPRESSION_METHODS = new Set([0, 8])

export interface CgnldArchiveContents {
  readonly jsonBytes: ReadonlyMap<(typeof REQUIRED_JSON_ENTRIES)[number], Uint8Array>
  readonly files: ReadonlyMap<string, Entry>
  /** Each non-directory entry is expanded exactly once. */
  readonly fileBytes: ReadonlyMap<string, Uint8Array>
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function classifyArchiveError(error: unknown): CgnldImportIssue {
  if (error instanceof CgnldImportIssue) return error

  const message = errorMessage(error)
  if (message === ERR_UNSAFE_FILENAME) {
    return new CgnldImportIssue('UNSAFE_ARCHIVE_PATH', 'The archive contains an unsafe path')
  }
  if (
    message === ERR_ENCRYPTED_CENTRAL_DIRECTORY ||
    message === ERR_UNSUPPORTED_ENCRYPTION
  ) {
    return new CgnldImportIssue('ENCRYPTED_ARCHIVE', 'Encrypted archives are not supported')
  }
  if (message === ERR_UNSUPPORTED_COMPRESSION) {
    return new CgnldImportIssue(
      'UNSUPPORTED_ARCHIVE',
      'The archive uses an unsupported compression method',
    )
  }
  return new CgnldImportIssue('INVALID_ARCHIVE', `The ZIP archive is invalid: ${message}`)
}

function toUint8Array(source: CgnldImportSource): Promise<Uint8Array> | Uint8Array {
  const sourceSize =
    source instanceof Uint8Array || source instanceof ArrayBuffer
      ? source.byteLength
      : source.size
  if (sourceSize > CGNLD_IMPORT_LIMITS.maxSourceBytes) {
    importIssue(
      'ARCHIVE_LIMIT_EXCEEDED',
      `The archive source exceeds ${CGNLD_IMPORT_LIMITS.maxSourceBytes} bytes`,
    )
  }

  if (source instanceof Uint8Array) {
    return new Uint8Array(source)
  }
  if (source instanceof ArrayBuffer) {
    return new Uint8Array(source.slice(0))
  }
  return source.arrayBuffer().then((buffer) => new Uint8Array(buffer))
}

export function isSafeArchivePath(path: string): boolean {
  if (
    path.length === 0 ||
    path.includes('\0') ||
    path.includes('\\') ||
    path.startsWith('/') ||
    /^[A-Za-z]:/u.test(path)
  ) {
    return false
  }

  const pathWithoutDirectoryMarker = path.endsWith('/') ? path.slice(0, -1) : path
  if (pathWithoutDirectoryMarker.length === 0) return false

  const segments = pathWithoutDirectoryMarker.split('/')
  return segments.every((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
}

function validateEntryMetadata(entry: Entry, entryIndex: number, expandedTotal: number): number {
  const entryName = entry.filename
  if (entryIndex >= CGNLD_IMPORT_LIMITS.maxEntries) {
    importIssue(
      'ARCHIVE_LIMIT_EXCEEDED',
      `The archive contains more than ${CGNLD_IMPORT_LIMITS.maxEntries} entries`,
    )
  }
  if (!isSafeArchivePath(entryName)) {
    importIssue('UNSAFE_ARCHIVE_PATH', `Unsafe archive path: ${entryName}`, { entryName })
  }
  if (entry.encrypted) {
    importIssue('ENCRYPTED_ARCHIVE', `Encrypted entry is not supported: ${entryName}`, {
      entryName,
    })
  }
  if (entry.symlink) {
    importIssue('UNSUPPORTED_ARCHIVE', `Symbolic link entry is not supported: ${entryName}`, {
      entryName,
    })
  }
  if (entry.diskNumberStart !== 0) {
    importIssue('UNSUPPORTED_ARCHIVE', `Multi-disk entry is not supported: ${entryName}`, {
      entryName,
    })
  }
  if (
    !Number.isSafeInteger(entry.compressedSize) ||
    !Number.isSafeInteger(entry.uncompressedSize) ||
    entry.compressedSize < 0 ||
    entry.uncompressedSize < 0
  ) {
    importIssue('UNSUPPORTED_ARCHIVE', `Invalid entry size metadata: ${entryName}`, { entryName })
  }
  if (!SUPPORTED_COMPRESSION_METHODS.has(entry.compressionMethod)) {
    importIssue(
      'UNSUPPORTED_ARCHIVE',
      `Unsupported compression method ${entry.compressionMethod}: ${entryName}`,
      { entryName },
    )
  }
  if (entry.uncompressedSize > CGNLD_IMPORT_LIMITS.maxEntryUncompressedBytes) {
    importIssue(
      'ARCHIVE_LIMIT_EXCEEDED',
      `Entry exceeds the expanded-size limit: ${entryName}`,
      { entryName },
    )
  }

  const nextTotal = expandedTotal + entry.uncompressedSize
  if (
    !Number.isSafeInteger(nextTotal) ||
    nextTotal > CGNLD_IMPORT_LIMITS.maxTotalUncompressedBytes
  ) {
    importIssue('ARCHIVE_LIMIT_EXCEEDED', 'The archive exceeds the total expanded-size limit')
  }

  if (entry.uncompressedSize > 0) {
    const ratio =
      entry.compressedSize === 0
        ? Number.POSITIVE_INFINITY
        : entry.uncompressedSize / entry.compressedSize
    if (ratio > CGNLD_IMPORT_LIMITS.maxCompressionRatio) {
      importIssue(
        'ARCHIVE_LIMIT_EXCEEDED',
        `Entry exceeds the compression-ratio limit: ${entryName}`,
        { entryName },
      )
    }
  }

  return nextTotal
}

function assertRequiredEntries(
  files: ReadonlyMap<string, Entry>,
): void {
  for (const requiredName of REQUIRED_JSON_ENTRIES) {
    if (!files.has(requiredName)) {
      importIssue('MISSING_REQUIRED_ENTRY', `Missing required package entry: ${requiredName}`, {
        entryName: requiredName,
      })
    }
  }
}

export async function readCgnldArchive(
  source: CgnldImportSource,
): Promise<CgnldArchiveContents> {
  let reader: ZipReader<Uint8Array> | undefined
  try {
    const bytes = await toUint8Array(source)
    reader = new ZipReader(new Uint8ArrayReader(bytes), {
      strictness: 'strict',
      filenameValidation: 'strict',
      checkCrc32: true,
      checkOverlappingEntry: true,
      useWebWorkers: false,
    })

    const entries: Entry[] = []
    const files = new Map<string, Entry>()
    let expandedTotal = 0

    for await (const entry of reader.getEntriesGenerator()) {
      expandedTotal = validateEntryMetadata(entry, entries.length, expandedTotal)
      entries.push(entry)
      if (!entry.directory) {
        files.set(entry.filename, entry)
      }
    }

    if ((reader.warnings?.length ?? 0) > 0) {
      importIssue('UNSUPPORTED_ARCHIVE', 'The archive contains unsupported structural warnings')
    }

    assertRequiredEntries(files)

    const jsonBytes = new Map<(typeof REQUIRED_JSON_ENTRIES)[number], Uint8Array>()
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
      if (REQUIRED_JSON_ENTRIES.some((name) => name === entry.filename)) {
        jsonBytes.set(entry.filename as (typeof REQUIRED_JSON_ENTRIES)[number], data)
      }
    }

    return Object.freeze({ jsonBytes, files, fileBytes })
  } catch (error) {
    throw classifyArchiveError(error)
  } finally {
    await reader?.close()
  }
}
