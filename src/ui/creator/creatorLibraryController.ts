import { useCallback, useEffect, useRef, useState } from 'react'
import type { CreatorRuntime } from '../../creator'
import {
  createIndexedDbDeckLibraryRepository,
  type DeckLibraryId,
  type DeckLibraryRecordSummary,
  type DeckLibraryRepository,
} from '../../creator-library'
import { confirmSessionProjectName, type CreatorSession } from './creatorSession'
import type { CreatorFeedback } from './creatorViewContext'
import {
  buildCgnldBytesFromRecord,
  duplicateLibraryRecord,
  loadSessionFromLibrary,
  renameLibraryRecord,
  saveSessionToLibrary,
  setLibraryRecordTags,
  type RecordToCgnldDeps,
} from './creatorLibrary'
import { playableConversionMessage } from './playableConversionMessage'

/** Hands finished `.cgnld v1` bytes to Main's Import boundary + Play Table. */
export type PlayCgnldInMainResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }

/**
 * A single Main direct-load attempt. `requestId` comes from the host's
 * per-attempt generation counter, `startedActive` records whether the target
 * was the active deck when the attempt began — both are re-checked against the
 * *latest* Creator state just before the imported result is adopted, so an
 * attempt that raced a Creator edit / deck switch / newer direct-load is
 * dropped rather than seating a stale saved snapshot.
 */
export interface PlayCgnldInMainRequest {
  readonly bytes: Uint8Array
  readonly targetLibraryId: DeckLibraryId
  readonly startedActive: boolean
  readonly requestId: number
}
export type PlayCgnldInMain = (
  request: PlayCgnldInMainRequest,
) => Promise<PlayCgnldInMainResult>

/** Lazily-created shared IndexedDB repository (one per tab). */
let sharedRepository: DeckLibraryRepository | null = null
export function getDefaultDeckLibraryRepository(): DeckLibraryRepository {
  sharedRepository ??= createIndexedDbDeckLibraryRepository()
  return sharedRepository
}

export type DeckLibraryListState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly records: readonly DeckLibraryRecordSummary[] }
  | { readonly kind: 'error'; readonly message: string }

/**
 * Outcome of {@link DeckLibraryUi.saveCurrentForReplacement}. `saved` carries the
 * post-commit session so the caller can chain a whole-session replacement onto
 * it; `stale` means the record was written but the session moved on (do not
 * proceed); `failed` means nothing was written.
 */
export type ReplacementSaveOutcome =
  | { readonly kind: 'saved'; readonly session: CreatorSession }
  | { readonly kind: 'stale' }
  | { readonly kind: 'failed' }

/**
 * Outcome of {@link DeckLibraryUi.ensureSavedForOutput} — the "save first, then
 * put a file out" step the two output buttons share. `ready` carries the session
 * to export from: the untouched current one when nothing needed saving, or the
 * post-commit clean one after a successful write. `stale` = the record was
 * written but the session moved on, so the output must be abandoned rather than
 * emit an out-of-date snapshot. `failed` = nothing was written.
 */
export type EnsureSavedForOutputOutcome =
  | { readonly kind: 'ready'; readonly session: CreatorSession }
  | { readonly kind: 'stale' }
  | { readonly kind: 'failed' }

export interface DeckLibraryUi {
  readonly state: DeckLibraryListState
  /** A Library operation (save / open / rename / duplicate / delete / tag) is running. */
  readonly busy: boolean
  readonly refresh: () => void
  /** "保存" — write the current deck into the Library. Resolves when the write settles. */
  readonly saveCurrent: () => Promise<void>
  /**
   * Save the current session to the Library as part of a "save, then switch
   * decks" flow. Same repository path as {@link saveCurrent}; reports the
   * outcome instead of just showing feedback.
   */
  readonly saveCurrentForReplacement: () => Promise<ReplacementSaveOutcome>
  /**
   * Save the current session to the Library only if it needs it (unregistered,
   * or registered with unsaved changes), then report what the caller should
   * export from. A registered, fully-clean deck is a no-op — no repository
   * write. Shares the exact `saveSessionToLibrary` contract of {@link
   * saveCurrent}: name resolution, association promotion, CAS, stale handling.
   */
  readonly ensureSavedForOutput: () => Promise<EnsureSavedForOutputOutcome>
  readonly open: (libraryId: DeckLibraryId) => void
  readonly rename: (libraryId: DeckLibraryId, newName: string) => void
  readonly duplicate: (libraryId: DeckLibraryId) => void
  readonly remove: (libraryId: DeckLibraryId, displayName: string) => void
  readonly setTags: (libraryId: DeckLibraryId, tags: readonly string[]) => void
  /**
   * Load a saved deck straight into T-CGNL Main / the Play Table, through the
   * formal `.cgnld` boundary. No Library write, no session replacement. When
   * `playInMainAvailable` is false the host did not wire the Main bridge and
   * this is a no-op (the UI should not offer the action).
   */
  readonly playInMain: (libraryId: DeckLibraryId) => void
  readonly playInMainAvailable: boolean
}

export interface UseDeckLibraryDeps {
  readonly repository: DeckLibraryRepository
  readonly session: CreatorSession
  readonly commitSession: (expected: CreatorSession, next: CreatorSession) => boolean
  readonly activeLibraryId: DeckLibraryId | null
  readonly projectNameDraft: string
  readonly runtime?: Partial<CreatorRuntime>
  readonly onFeedback: (feedback: CreatorFeedback | null) => void
  /**
   * Hands a loaded candidate to CreatorApp's whole-session replacement flow: the
   * unsaved-deck prompt (if needed), the CAS commit, project-scoped UI reset,
   * and `activeLibraryId` update. Fire-and-forget — the actual switch may wait
   * on the user's dialog choice.
   */
  readonly requestSessionReplacementFromLibrary: (
    candidate: CreatorSession,
    libraryId: DeckLibraryId,
  ) => void
  /**
   * Compare-and-set for the Library association. A Library operation is async, so
   * a handler started under one CreatorApp mount can complete after a *later*
   * mount has already moved the association (opened a different deck). The write
   * only lands if the association is still `expected` at completion time —
   * `expected` is the entry the operation started on, `next` is the value to set.
   * Returns whether it applied. Never let a stale completion clobber a newer
   * association.
   */
  readonly commitActiveLibraryId: (
    expected: DeckLibraryId | null,
    next: DeckLibraryId | null,
  ) => boolean
  readonly onProjectNameSynced: (name: string) => void
  /** Stage 5.5 / Stage 6 pipeline stages for the "play in Main" `.cgnld` bridge. */
  readonly buildPlayableDeck: RecordToCgnldDeps['buildPlayableDeck']
  readonly serializePlayableDeck: RecordToCgnldDeps['serializePlayableDeck']
  /**
   * Present only when the host (App) can seat a `.cgnld` at the Play Table.
   * Given a {@link PlayCgnldInMainRequest} it runs Main's own `prepare` ->
   * `commit` Import boundary and, only if the request is still current, switches
   * to the Play Table.
   */
  readonly playCgnldInMain?: PlayCgnldInMain
  /**
   * Host-owned (App-lifetime) per-attempt id source. Called once when a Main
   * direct load actually starts; the returned id is threaded to
   * {@link PlayCgnldInMain} so a later attempt (or none) can invalidate an
   * earlier still-in-flight one.
   */
  readonly beginDirectLoad?: () => number
  /**
   * True when the current CreatorSession has unsaved edits (session dirty, an
   * un-confirmed name, or an un-applied Template draft). Used only to refuse a
   * "play in Main" on the *active* deck, so a stale saved snapshot is never
   * sent silently.
   */
  readonly currentSessionHasUnsavedChanges: boolean
  /**
   * Called when the deck the current CreatorSession is editing has just been
   * deleted from the Library (and the association was still pointing at it).
   * CreatorApp uses this to drop that session and close the workspace, so the
   * deleted deck is not left behind as an unsaved "作成中" draft.
   */
  readonly onActiveDeckDeleted?: () => void
}

const MESSAGES: Record<string, string> = {
  LIBRARY_UNAVAILABLE: 'このブラウザではデッキライブラリを利用できません。',
  LIBRARY_OPEN_FAILED: 'デッキライブラリを開けませんでした。',
  LIBRARY_READ_FAILED: 'デッキライブラリの読み込みに失敗しました。',
  LIBRARY_WRITE_FAILED: 'デッキライブラリへの保存に失敗しました。',
  LIBRARY_WRITE_CONFLICT: 'デッキが変更または削除されたため、操作を完了できませんでした。',
  LIBRARY_DELETE_FAILED: 'デッキの削除に失敗しました。',
  LIBRARY_QUOTA_EXCEEDED: 'ブラウザの保存容量が不足しています。',
  INVALID_PROJECT_NAME: 'デッキ名を入力してください。',
  DIRECT_LOAD_UNSAVED: '未保存の変更があります。本体へ読み込む前にデッキを保存してください。',
  DIRECT_LOAD_STALE: 'デッキの状態が変更されたため、本体への読み込みを中止しました。',
}

function libraryMessage(code: string, fallback: string): string {
  return MESSAGES[code] ?? fallback
}

/** Shown the instant "このデッキで遊ぶ" is pressed, before the Playable build starts. */
const DIRECT_LOAD_PREPARING_MESSAGE = '本体を準備しています…'

/**
 * Give the browser one rendering opportunity before a long, synchronous-feeling
 * task, so a just-set feedback line actually paints instead of the build running
 * back-to-back with the React commit. `requestAnimationFrame` alone is not a
 * reliable paint fence (it can be idle-throttled), so a short timeout caps the
 * wait — the goal is only "don't dive straight into the build", not a guaranteed
 * present.
 */
function yieldToPaint(): Promise<void> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      resolve()
    }
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => finish())
    }
    setTimeout(finish, 32)
  })
}

/**
 * Owns the Deck Library list state and every Library operation. It is the only
 * place `.cgnlp` serialize/import, the repository, and the session CAS meet for
 * the Library — `DeckListView` just renders this and forwards user intent.
 */
export function useDeckLibrary(deps: UseDeckLibraryDeps): DeckLibraryUi {
  const {
    repository,
    session,
    commitSession,
    activeLibraryId,
    projectNameDraft,
    runtime,
    onFeedback,
    requestSessionReplacementFromLibrary,
    commitActiveLibraryId,
    onProjectNameSynced,
    buildPlayableDeck,
    serializePlayableDeck,
    playCgnldInMain,
    beginDirectLoad,
    currentSessionHasUnsavedChanges,
    onActiveDeckDeleted,
  } = deps

  const [state, setState] = useState<DeckLibraryListState>({ kind: 'loading' })
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)

  const refresh = useCallback((): void => {
    void repository.list().then((result) => {
      setState(
        result.ok
          ? { kind: 'ready', records: result.value }
          : { kind: 'error', message: libraryMessage(result.error.code, 'デッキライブラリを読み込めませんでした。') },
      )
    })
  }, [repository])

  useEffect(() => {
    refresh()
  }, [refresh])

  async function withBusy(run: () => Promise<void>): Promise<void> {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      await run()
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  function fail(code: string, fallback: string): void {
    onFeedback({ kind: 'error', message: libraryMessage(code, fallback) })
  }

  /**
   * The single Library-write core shared by "保存", "save then switch decks", and
   * "save then put a file out". Serialises the current session to `.cgnlp`,
   * persists it (create when unregistered, conditional overwrite when active),
   * and — only on a committed write — syncs the resolved name and, for an
   * unregistered save, promotes the association through its CAS.
   *
   * It shows the failure feedback itself (so every caller reports errors the
   * same way) but leaves success / stale messaging and `refresh()` to the
   * caller, since those differ per flow. Must be called inside {@link withBusy}.
   */
  async function persistCurrentSession(): Promise<
    | { readonly kind: 'saved'; readonly session: CreatorSession; readonly created: boolean }
    | { readonly kind: 'stale' }
    | { readonly kind: 'failed' }
  > {
    // Snapshot the association at the start. Only an *unregistered* save promotes
    // it; an active save just rewrites its record and must never touch it — not
    // even to "restore" it, which a stale completion from an earlier mount would
    // otherwise do after the deck was deleted or another was opened.
    const expectedActiveLibraryId = activeLibraryId
    const result = await saveSessionToLibrary(session, repository, commitSession, {
      now: runtime?.now,
      createLibraryId: runtime?.createUuid,
      requestedProjectName: projectNameDraft.trim() || null,
      libraryId: expectedActiveLibraryId ?? undefined,
    })
    if (!result.ok) {
      fail(result.error.code, 'デッキライブラリへの保存に失敗しました。')
      return { kind: 'failed' }
    }
    if (!result.committed) {
      // The record IS written, but the current session moved on while the write
      // ran, so it was not cleaned. Do not sync name / promote association.
      return { kind: 'stale' }
    }
    onProjectNameSynced(result.session.project.projectName ?? '')
    // Promote only if this save started unregistered — and even then only if the
    // association is still null now (a later mount may have opened a deck while
    // the write ran).
    if (expectedActiveLibraryId === null) {
      commitActiveLibraryId(null, result.record.libraryId)
    }
    return {
      kind: 'saved',
      session: result.session,
      created: expectedActiveLibraryId === null,
    }
  }

  async function saveCurrent(): Promise<void> {
    await withBusy(async () => {
      // Leave any current feedback on screen until it is directly replaced by
      // the success / error message below — no "message → blank → message" flash.
      const outcome = await persistCurrentSession()
      if (outcome.kind === 'failed') return
      // The record was written in both the committed and the stale case.
      refresh()
      onFeedback({
        kind: 'ok',
        message:
          outcome.kind === 'stale'
            ? 'デッキをライブラリに保存しました（編集は続行中です）。'
            : 'デッキをライブラリに保存しました。',
      })
    })
  }

  async function saveCurrentForReplacement(): Promise<ReplacementSaveOutcome> {
    let outcome: ReplacementSaveOutcome = { kind: 'failed' }
    await withBusy(async () => {
      onFeedback(null)
      const result = await persistCurrentSession()
      if (result.kind === 'failed') {
        outcome = { kind: 'failed' }
        return
      }
      if (result.kind === 'stale') {
        outcome = { kind: 'stale' }
        return
      }
      refresh()
      outcome = { kind: 'saved', session: result.session }
    })
    return outcome
  }

  async function ensureSavedForOutput(): Promise<EnsureSavedForOutputOutcome> {
    let outcome: EnsureSavedForOutputOutcome = { kind: 'failed' }
    await withBusy(async () => {
      // Clean shortcut: a registered deck with no unsaved changes is already the
      // saved snapshot — export straight from it, no repository write.
      if (activeLibraryId !== null && !currentSessionHasUnsavedChanges) {
        outcome = { kind: 'ready', session }
        return
      }
      // Keep any current feedback visible; the caller replaces it directly.
      const result = await persistCurrentSession()
      if (result.kind === 'failed') {
        outcome = { kind: 'failed' }
        return
      }
      if (result.kind === 'stale') {
        outcome = { kind: 'stale' }
        return
      }
      refresh()
      outcome = { kind: 'ready', session: result.session }
    })
    return outcome
  }

  function open(libraryId: DeckLibraryId): void {
    void withBusy(async () => {
      onFeedback(null)
      const loaded = await loadSessionFromLibrary(repository, libraryId)
      if (!loaded.ok) {
        // Invalid record: surface an error, but never show the unsaved prompt.
        fail(loaded.error.code, 'このデッキデータを読み込めませんでした。')
        return
      }
      requestSessionReplacementFromLibrary(loaded.session, libraryId)
    })
  }

  function rename(libraryId: DeckLibraryId, newName: string): void {
    void withBusy(async () => {
      onFeedback(null)
      const result = await renameLibraryRecord(repository, libraryId, newName, {
        now: runtime?.now,
      })
      if (!result.ok) {
        fail(result.error?.code ?? 'LIBRARY_WRITE_FAILED', 'デッキ名の変更に失敗しました。')
        return
      }

      // The Library record is already renamed in storage. For the *active*
      // entry we also sync the open session's name through the normal CAS —
      // using the *resolved* name (auto-suffix / "新規" fallback), not the raw
      // input, so the workspace and the Library never diverge.
      const resolvedName = result.record?.projectName ?? newName.trim()
      if (libraryId === activeLibraryId) {
        const named = confirmSessionProjectName(session, resolvedName)
        const synced = named.ok && commitSession(session, named.session)
        if (synced && named.ok) {
          onProjectNameSynced(named.session.project.projectName ?? resolvedName)
          onFeedback({ kind: 'ok', message: 'デッキ名を変更しました。' })
        } else {
          // The current session moved on while the rename ran, so it no longer
          // matches the renamed record. Drop the association — but only if it is
          // still this entry. A later mount may have opened a different deck; its
          // association must survive this stale completion.
          const dropped = commitActiveLibraryId(libraryId, null)
          onFeedback({
            kind: 'ok',
            message: dropped
              ? 'デッキ名はライブラリで変更されました。編集中のデッキが更新されていたため、ライブラリとの関連付けを解除しました。'
              : 'デッキ名はライブラリで変更されました。',
          })
        }
      } else {
        onFeedback({ kind: 'ok', message: 'デッキ名を変更しました。' })
      }
      refresh()
    })
  }

  function duplicate(libraryId: DeckLibraryId): void {
    void withBusy(async () => {
      onFeedback(null)
      const result = await duplicateLibraryRecord(repository, libraryId, {
        now: runtime?.now,
        createId: runtime?.createUuid,
      })
      if (!result.ok) {
        fail(result.error?.code ?? 'LIBRARY_WRITE_FAILED', 'デッキの複製に失敗しました。')
        return
      }
      onFeedback({ kind: 'ok', message: 'デッキを複製しました。' })
      refresh()
    })
  }

  function remove(libraryId: DeckLibraryId, displayName: string): void {
    const label = displayName.trim().length > 0 ? displayName : 'このデッキ'
    if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
      if (!window.confirm(`「${label}」をライブラリから削除しますか？`)) return
    }
    const startedActive = libraryId === activeLibraryId
    void withBusy(async () => {
      onFeedback(null)
      const result = await repository.delete(libraryId)
      if (!result.ok) {
        fail(result.error.code, 'デッキの削除に失敗しました。')
        return
      }
      // Clear the association iff it still points at the deck we just deleted.
      // A cross-mount race (this deck was active when delete started, another
      // deck opened since) must not lose the newer association.
      const clearedActive = commitActiveLibraryId(libraryId, null)
      onFeedback({ kind: 'ok', message: 'デッキをライブラリから削除しました。' })
      // If that was the deck being edited, tell CreatorApp to drop its session
      // and close the workspace — otherwise the deleted deck lingers as an
      // unsaved "作成中" draft. Gated so a stale cross-mount delete (a newer deck
      // is active now) leaves the newer workspace alone.
      if (startedActive && clearedActive) onActiveDeckDeleted?.()
      refresh()
    })
  }

  function setTags(libraryId: DeckLibraryId, tags: readonly string[]): void {
    void withBusy(async () => {
      const result = await setLibraryRecordTags(repository, libraryId, tags)
      if (!result.ok) {
        fail(result.error?.code ?? 'LIBRARY_WRITE_FAILED', 'タグの更新に失敗しました。')
        return
      }
      refresh()
    })
  }

  /**
   * Loads a *saved* Library entry into T-CGNL Main via the formal `.cgnld`
   * boundary — never a Creator-to-Core shortcut. It performs no Library write
   * and never replaces the current CreatorSession: the saved `.cgnlp` snapshot
   * is imported, made playable, serialised to `.cgnld v1`, and handed to Main's
   * own `prepare` -> `commit` Import.
   *
   * The start-time "active + unsaved" refusal is only a fast path. The pipeline
   * is async and the user can round-trip to the Creator and edit while it runs,
   * so the imported result is adopted **only if** the host's final re-check
   * (this attempt still current, and if it started on the active deck that deck
   * is still active and still clean) passes. Otherwise nothing changes and the
   * Deck Library screen stays.
   */
  function playInMain(libraryId: DeckLibraryId): void {
    if (!playCgnldInMain || !beginDirectLoad) return
    const startedActive = libraryId === activeLibraryId
    void withBusy(async () => {
      const requestId = beginDirectLoad()
      onFeedback(null)
      // Fast path: an active deck with unsaved edits right now. (The final
      // re-check in the host covers edits made *after* this point.)
      if (startedActive && currentSessionHasUnsavedChanges) {
        onFeedback({ kind: 'error', message: MESSAGES.DIRECT_LOAD_UNSAVED })
        return
      }
      // Stage 9C-1A: acknowledge the press immediately (this screen's own busy
      // state — no global pending, no Creator-wide disable), then let it paint
      // before the render-heavy build begins.
      onFeedback({ kind: 'ok', message: DIRECT_LOAD_PREPARING_MESSAGE })
      await yieldToPaint()
      const found = await repository.get(libraryId)
      if (!found.ok) {
        fail(found.error.code, 'デッキを読み込めませんでした。')
        return
      }
      if (found.value === null) {
        onFeedback({ kind: 'error', message: '対象のデッキが見つかりませんでした。' })
        return
      }
      const cgnld = await buildCgnldBytesFromRecord(found.value, {
        buildPlayableDeck,
        serializePlayableDeck,
      })
      if (!cgnld.ok) {
        onFeedback({ kind: 'error', message: playableConversionMessage(cgnld.error.code) })
        return
      }
      const played = await playCgnldInMain({
        bytes: cgnld.bytes,
        targetLibraryId: libraryId,
        startedActive,
        requestId,
      })
      if (!played.ok) {
        fail(played.error.code, '本体への読み込みに失敗しました。')
        return
      }
      // Success: the host has switched to the Play Table. No Library / session
      // mutation happened here.
    })
  }

  return {
    state,
    busy,
    refresh,
    saveCurrent,
    saveCurrentForReplacement,
    ensureSavedForOutput,
    open,
    rename,
    duplicate,
    remove,
    setTags,
    playInMain,
    playInMainAvailable: playCgnldInMain !== undefined && beginDirectLoad !== undefined,
  }
}
