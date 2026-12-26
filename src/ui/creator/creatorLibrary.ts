import { asProjectId, type CreatorProject } from '../../creator'
import { freezeCreatorProject } from '../../creator/model'
import { serializeCgnlp } from '../../creator-export'
import { importCgnlp } from '../../creator-import'
import type { BuildPlayableDeckResult, PlayableDeckBuild } from '../../creator-playable'
import type { SerializeCgnldResult } from '../../creator-cgnld'
import {
  asDeckLibraryId,
  normalizeDeckLibraryTags,
  type DeckLibraryId,
  type DeckLibraryRecord,
  type DeckLibraryRepository,
} from '../../creator-library'
import { createCreatorAssetStore, type CreatorAssetStore } from './assetStore'
import { CREATOR_APP_VERSION, type CreatorSession } from './creatorSession'
import { resolveUniqueDeckName } from './deckNameResolver'

/**
 * The names of every stored deck except `exclude` (the record being written, so
 * a same-record update / self-rename does not collide with itself). Best-effort:
 * a `list()` failure just means "no known collisions" — the write still runs.
 */
async function existingDeckNames(
  repository: DeckLibraryRepository,
  exclude?: DeckLibraryId,
): Promise<readonly string[]> {
  const listed = await repository.list()
  if (!listed.ok) return []
  return listed.value
    .filter((row) => row.libraryId !== exclude)
    .map((row) => row.projectName)
}

/**
 * The application seam between a live {@link CreatorSession} and the Deck
 * Library {@link DeckLibraryRepository}. React components never call the
 * repository (or IndexedDB) directly; they go through these use-cases, which
 * reuse the same `.cgnlp` serializer / importer as file Save and Load.
 */

export interface SaveSessionToLibraryOptions {
  /** Injectable clock, shared by the serializer's `updatedAt` and the record timestamps. */
  readonly now?: () => Date
  /** Injectable id source for a brand-new entry (defaults to `crypto.randomUUID`). */
  readonly createLibraryId?: () => string
  /** Name to confirm for this save; blank/absent falls back to the serializer default. */
  readonly requestedProjectName?: string | null
  /** Library tags for this entry (normalised: trimmed, de-duplicated, no empties). */
  readonly tags?: readonly string[]
  /** Overwrite this existing entry instead of creating a new one. */
  readonly libraryId?: DeckLibraryId
}

export interface SaveSessionToLibrarySuccess {
  readonly ok: true
  /**
   * `true` when the clean session was adopted through the compare-and-swap
   * commit. `false` for a stale save: the record IS written to the Library, but
   * the current CreatorSession had already moved on, so it is left dirty
   * rather than clobbered with the snapshot's clean state.
   */
  readonly committed: boolean
  /** The clean session when `committed`; otherwise the exact input session. */
  readonly session: CreatorSession
  /** The record persisted to the Library (its bytes are the save-time snapshot). */
  readonly record: DeckLibraryRecord
}

export interface SaveSessionToLibraryFailure {
  readonly ok: false
  /** Unchanged: a serialize failure or a failed DB write never advances the session. */
  readonly session: CreatorSession
  readonly error: { readonly code: string; readonly message: string }
}

export type SaveSessionToLibraryResult =
  | SaveSessionToLibrarySuccess
  | SaveSessionToLibraryFailure

export interface LoadSessionFromLibrarySuccess {
  readonly ok: true
  /** A fresh, clean session ready to hand to the whole-session replacement guard. */
  readonly session: CreatorSession
}

export interface LoadSessionFromLibraryFailure {
  readonly ok: false
  readonly error: { readonly code: string; readonly message: string }
}

export type LoadSessionFromLibraryResult =
  | LoadSessionFromLibrarySuccess
  | LoadSessionFromLibraryFailure

function defaultCreateLibraryId(): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
  if (!cryptoApi?.randomUUID) {
    throw new Error('crypto.randomUUID is unavailable')
  }
  return cryptoApi.randomUUID()
}

/**
 * Serialise the session to `.cgnlp v2` bytes, persist them to the Library, and
 * only *after the repository write succeeds* adopt the clean (dirty:false,
 * advanced-metadata) session through the caller's compare-and-swap commit.
 *
 * - serialize failure  -> `{ ok: false }`, session untouched, still dirty.
 * - repository failure  -> `{ ok: false }`, session untouched, still dirty.
 * - repository success, CAS accepted -> `{ ok: true, committed: true }`.
 * - repository success, CAS rejected (session moved on) ->
 *   `{ ok: true, committed: false }`: the Library record stands as a valid
 *   snapshot of the save-time session; the current session stays dirty.
 */
export async function saveSessionToLibrary(
  session: CreatorSession,
  repository: DeckLibraryRepository,
  commit: (expected: CreatorSession, next: CreatorSession) => boolean,
  options: SaveSessionToLibraryOptions = {},
): Promise<SaveSessionToLibraryResult> {
  let libraryId: DeckLibraryId
  let expectedRecord: DeckLibraryRecord | null = null
  if (options.libraryId !== undefined) {
    libraryId = options.libraryId
    const existing = await repository.get(libraryId)
    if (!existing.ok) {
      return {
        ok: false,
        session,
        error: { code: existing.error.code, message: existing.error.message },
      }
    }
    // An active save is an update, never a create. Remember the exact record
    // seen when the save started; the repository will compare-and-put it in one
    // transaction after serialization. A missing/deleted entry must not be
    // resurrected under the old libraryId.
    if (existing.value === null) {
      return {
        ok: false,
        session,
        error: {
          code: 'LIBRARY_WRITE_CONFLICT',
          message: 'The Library entry no longer exists',
        },
      }
    }
    expectedRecord = existing.value
  } else {
    libraryId = asDeckLibraryId((options.createLibraryId ?? defaultCreateLibraryId)())
  }

  // Deck-name hygiene: a blank name becomes "新規", and a name that collides with
  // another Library entry is auto-suffixed "名前(1)". A same-record update keeps
  // its own name (it is excluded from the comparison set).
  const desiredName = options.requestedProjectName ?? session.project.projectName
  const resolvedName = resolveUniqueDeckName(
    desiredName,
    await existingDeckNames(repository, libraryId),
  )

  const serialized = await serializeCgnlp(session.project, {
    creatorVersion: CREATOR_APP_VERSION,
    resolveAssetBytes: session.assets.toResolver(),
    now: options.now,
    requestedProjectName: resolvedName,
  })
  if (!serialized.ok) {
    return {
      ok: false,
      session,
      error: { code: serialized.error.code, message: serialized.error.message },
    }
  }

  const savedAtIso = (options.now ?? (() => new Date()))().toISOString()

  let createdAt = savedAtIso
  let existingTags: readonly string[] = []
  if (expectedRecord !== null) {
    createdAt = expectedRecord.createdAt
    existingTags = expectedRecord.tags
  }

  const record: DeckLibraryRecord = {
    libraryId,
    projectId: serialized.project.projectId,
    projectName: serialized.project.projectName ?? '',
    cgnlpBytes: serialized.bytes,
    createdAt,
    updatedAt: savedAtIso,
    tags: normalizeDeckLibraryTags(options.tags ?? existingTags),
  }

  const written = await repository.putIfUnchanged(record, expectedRecord)
  if (!written.ok) {
    return {
      ok: false,
      session,
      error: { code: written.error.code, message: written.error.message },
    }
  }
  if (!written.value) {
    return {
      ok: false,
      session,
      error: {
        code: 'LIBRARY_WRITE_CONFLICT',
        message: 'The Library entry changed or was deleted while saving',
      },
    }
  }

  const cleanSession: CreatorSession = Object.freeze({
    project: serialized.project,
    assets: session.assets,
    dirty: false,
  })
  const committed = commit(session, cleanSession)
  return {
    ok: true,
    committed,
    session: committed ? cleanSession : session,
    record,
  }
}

/**
 * Turn a stored Library record back into a `CreatorSession` candidate through
 * the existing `.cgnlp` import path (full schema / reference / migration /
 * Asset-integrity validation — never bypassed). The caller feeds the returned
 * session into the Stage 8-4A replacement guard.
 */
export async function loadSessionFromLibraryRecord(
  record: DeckLibraryRecord,
): Promise<LoadSessionFromLibraryResult> {
  const result = await importCgnlp(record.cgnlpBytes)
  if (!result.ok) {
    return { ok: false, error: { code: result.error.code, message: result.error.message } }
  }
  return {
    ok: true,
    session: Object.freeze({
      project: result.project,
      assets: createCreatorAssetStore(
        [...result.assets].map(([assetId, bytes]) => [String(assetId), bytes] as const),
      ),
      dirty: false,
    }),
  }
}

/** Fetch a Library entry by id and deserialise it into a session candidate. */
export async function loadSessionFromLibrary(
  repository: DeckLibraryRepository,
  libraryId: DeckLibraryId,
): Promise<LoadSessionFromLibraryResult> {
  const found = await repository.get(libraryId)
  if (!found.ok) {
    return { ok: false, error: { code: found.error.code, message: found.error.message } }
  }
  if (found.value === null) {
    return { ok: false, error: { code: 'LIBRARY_READ_FAILED', message: 'No Library entry for that id' } }
  }
  return loadSessionFromLibraryRecord(found.value)
}

export interface LibraryRecordMutationResult {
  readonly ok: boolean
  readonly record?: DeckLibraryRecord
  readonly error?: { readonly code: string; readonly message: string }
}

export interface LibraryRecordMutationOptions {
  readonly now?: () => Date
  /** id source for a brand-new library entry / project (defaults to `crypto.randomUUID`). */
  readonly createId?: () => string
}

function mutationFail(code: string, message: string): LibraryRecordMutationResult {
  return { ok: false, error: { code, message } }
}

function nowIso(options: LibraryRecordMutationOptions): string {
  return (options.now ?? (() => new Date()))().toISOString()
}

function storeFromImport(assets: ReadonlyMap<string, Uint8Array>): ReturnType<typeof createCreatorAssetStore> {
  return createCreatorAssetStore([...assets].map(([id, bytes]) => [String(id), bytes] as const))
}

/**
 * Renames a stored deck. The Library display name must never diverge from the
 * `.cgnlp` Project name, so this re-serialises the archive with the new name
 * rather than patching metadata. The **only** mutation is the final
 * `repository.put`: a `get` / import / serialize failure leaves the stored
 * conditional write: a `get` / import / serialize failure or a concurrent
 * mutation leaves the stored record exactly as it was.
 */
export async function renameLibraryRecord(
  repository: DeckLibraryRepository,
  libraryId: DeckLibraryId,
  newName: string,
  options: LibraryRecordMutationOptions = {},
): Promise<LibraryRecordMutationResult> {
  const found = await repository.get(libraryId)
  if (!found.ok) return mutationFail(found.error.code, found.error.message)
  if (found.value === null) return mutationFail('LIBRARY_READ_FAILED', 'No Library entry for that id')
  const record = found.value

  // Blank → "新規"; a name that clashes with *another* entry is auto-suffixed.
  // Renaming a deck to its own current name is a no-op (it is excluded here).
  const resolvedName = resolveUniqueDeckName(
    newName,
    await existingDeckNames(repository, libraryId),
  )

  const imported = await importCgnlp(record.cgnlpBytes)
  if (!imported.ok) return mutationFail(imported.error.code, imported.error.message)

  const serialized = await serializeCgnlp(imported.project, {
    creatorVersion: CREATOR_APP_VERSION,
    resolveAssetBytes: storeFromImport(imported.assets).toResolver(),
    requestedProjectName: resolvedName,
    now: options.now,
  })
  if (!serialized.ok) return mutationFail(serialized.error.code, serialized.error.message)

  const nextRecord: DeckLibraryRecord = {
    ...record,
    projectName: serialized.project.projectName ?? resolvedName,
    cgnlpBytes: serialized.bytes,
    updatedAt: nowIso(options),
  }
  const written = await repository.putIfUnchanged(nextRecord, record)
  if (!written.ok) return mutationFail(written.error.code, written.error.message)
  if (!written.value) {
    return mutationFail(
      'LIBRARY_WRITE_CONFLICT',
      'The Library entry changed or was deleted while renaming',
    )
  }
  return { ok: true, record: nextRecord }
}

/**
 * Copies a stored deck into a new Library entry with a **new `libraryId` and a
 * new Creator `projectId`** — it is treated as a separate editable deck. Tags
 * are copied; the copy is not opened. The only mutation is the final
 * unconditional create write to its new id.
 */
export async function duplicateLibraryRecord(
  repository: DeckLibraryRepository,
  libraryId: DeckLibraryId,
  options: LibraryRecordMutationOptions = {},
): Promise<LibraryRecordMutationResult> {
  const found = await repository.get(libraryId)
  if (!found.ok) return mutationFail(found.error.code, found.error.message)
  if (found.value === null) return mutationFail('LIBRARY_READ_FAILED', 'No Library entry for that id')
  const record = found.value

  const imported = await importCgnlp(record.cgnlpBytes)
  if (!imported.ok) return mutationFail(imported.error.code, imported.error.message)

  const createId = options.createId ?? defaultCreateLibraryId
  const duplicatedProject = freezeCreatorProject({
    ...imported.project,
    projectId: asProjectId(createId()),
  })
  // A duplicate is a brand-new entry, so it always resolves against the whole
  // Library. Same-series suffixing keeps it as "名前(1)", never "名前 のコピー".
  const resolvedName = resolveUniqueDeckName(
    record.projectName,
    await existingDeckNames(repository),
  )
  const serialized = await serializeCgnlp(duplicatedProject, {
    creatorVersion: CREATOR_APP_VERSION,
    resolveAssetBytes: storeFromImport(imported.assets).toResolver(),
    requestedProjectName: resolvedName,
    now: options.now,
  })
  if (!serialized.ok) return mutationFail(serialized.error.code, serialized.error.message)

  const stamp = nowIso(options)
  const nextRecord: DeckLibraryRecord = {
    libraryId: asDeckLibraryId(createId()),
    projectId: serialized.project.projectId,
    projectName: serialized.project.projectName ?? '',
    cgnlpBytes: serialized.bytes,
    createdAt: stamp,
    updatedAt: stamp,
    tags: normalizeDeckLibraryTags([...record.tags]),
  }
  const written = await repository.put(nextRecord)
  if (!written.ok) return mutationFail(written.error.code, written.error.message)
  return { ok: true, record: nextRecord }
}

/**
 * Replaces the tags of a stored deck. Tags are Library metadata only, so this
 * touches neither `cgnlpBytes` nor `updatedAt` — just the `tags` array,
 * normalised (trimmed, de-duplicated, no empties).
 */
export async function setLibraryRecordTags(
  repository: DeckLibraryRepository,
  libraryId: DeckLibraryId,
  tags: readonly string[],
): Promise<LibraryRecordMutationResult> {
  const found = await repository.get(libraryId)
  if (!found.ok) return mutationFail(found.error.code, found.error.message)
  if (found.value === null) return mutationFail('LIBRARY_READ_FAILED', 'No Library entry for that id')

  const nextRecord: DeckLibraryRecord = {
    ...found.value,
    tags: normalizeDeckLibraryTags(tags),
  }
  const written = await repository.putIfUnchanged(nextRecord, found.value)
  if (!written.ok) return mutationFail(written.error.code, written.error.message)
  if (!written.value) {
    return mutationFail(
      'LIBRARY_WRITE_CONFLICT',
      'The Library entry changed or was deleted while updating tags',
    )
  }
  return { ok: true, record: nextRecord }
}

/** Injectable Stage 5.5 / Stage 6 pipeline stages for {@link buildCgnldBytesFromRecord}. */
export interface RecordToCgnldDeps {
  readonly buildPlayableDeck: (
    project: CreatorProject,
    assets: CreatorAssetStore,
  ) => Promise<BuildPlayableDeckResult>
  readonly serializePlayableDeck: (deck: PlayableDeckBuild) => Promise<SerializeCgnldResult>
}

export type RecordToCgnldResult =
  | { readonly ok: true; readonly bytes: Uint8Array; readonly fileName: string }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }

/**
 * Turns a stored {@link DeckLibraryRecord} into finished `.cgnld v1` bytes,
 * strictly through the formal Stage 5.5 -> Stage 6 pipeline that file Export
 * already uses: `.cgnlp` import -> {@link buildPlayableDeck} -> {@link
 * serializePlayableDeck}. It is deliberately Repository-free and never touches
 * the current session — the caller feeds the returned bytes to Main's own
 * `.cgnld` Import boundary. Any stage failing aborts with that stage's error;
 * no partial artefact is returned.
 */
export async function buildCgnldBytesFromRecord(
  record: DeckLibraryRecord,
  deps: RecordToCgnldDeps,
): Promise<RecordToCgnldResult> {
  const loaded = await loadSessionFromLibraryRecord(record)
  if (!loaded.ok) return { ok: false, error: loaded.error }

  const built = await deps.buildPlayableDeck(loaded.session.project, loaded.session.assets)
  if (!built.ok) {
    return { ok: false, error: { code: built.error.code, message: built.error.message } }
  }

  const serialized = await deps.serializePlayableDeck(built.deck)
  if (!serialized.ok) {
    return { ok: false, error: { code: serialized.error.code, message: serialized.error.message } }
  }
  return { ok: true, bytes: serialized.bytes, fileName: serialized.fileName }
}
