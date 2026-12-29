import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CardContentId, CreatorRuntime, TemplateId } from '../../creator'
import {
  confirmSessionProjectName,
  createCreatorSession,
  importSession,
  registerSessionImageAsset,
  saveSession,
  setSessionCardImageAsset,
  type CreatorSaveResult,
  type CreatorSession,
  type CreatorSessionEditResult,
  type CreatorImportResult,
} from './creatorSession'
import { triggerDownload } from './download'
import { useTouchLayout } from '../useTouchLayout'
import {
  INITIAL_CREATOR_MODE,
  type CardEditReturnView,
  type CreatorMode,
} from './creatorMode'
import type { CreatorFeedback, CreatorViewContext } from './creatorViewContext'
import {
  hasUnsavedChanges,
  projectNameDraftDirty,
  type CreatorUnsavedState,
} from './creatorUnsavedState'
import {
  confirmLeaveTemplateDraft,
  shouldPromptForReplacement,
} from './creatorSessionReplacement'
import type { DeckLibraryId, DeckLibraryRepository } from '../../creator-library'
import {
  getDefaultDeckLibraryRepository,
  useDeckLibrary,
  type PlayCgnldInMain,
} from './creatorLibraryController'
import { CreatorNavigation } from './CreatorNavigation'
import { playableConversionMessage } from './playableConversionMessage'
import { HelpDialog } from '../help/HelpDialog'
import { ReplacementSaveDialog } from './ReplacementSaveDialog'
import { BulkImageImportDialog } from './BulkImageImportDialog'
import { createSessionImageCards } from './bulkImageCards'
import { DeckListView } from './DeckListView'
import { CardListView } from './CardListView'
import { EditorView } from './EditorView'
import { DeckView } from './DeckView'
import type { CardPngRenderer } from './renderer'
import { clearCardThumbnailImageCache } from './cardThumbnailCache'
import { useBeforeUnloadGuard } from './useBeforeUnloadGuard'
import { buildPlayableDeck as buildPlayableDeckDefault } from '../../creator-playable'
import type { BuildPlayableDeckResult } from '../../creator-playable'
import {
  downloadCgnld as downloadCgnldDefault,
  serializePlayableDeck as serializePlayableDeckDefault,
} from '../../creator-cgnld'
import type { DownloadCgnldResult, SerializeCgnldResult } from '../../creator-cgnld'
import './creator.css'

export type CreatorSaveHandler = (
  session: CreatorSession,
  options: { readonly requestedProjectName?: string | null },
) => Promise<CreatorSaveResult>

export type CreatorImportHandler = (
  session: CreatorSession,
  source: Blob,
) => Promise<CreatorImportResult>

export type CreatorImageRegisterHandler = (
  session: CreatorSession,
  cardContentId: CardContentId,
  file: Blob,
) => Promise<CreatorSessionEditResult>

interface CreatorAppProps {
  /** Owned by the parent so it survives view switches. */
  readonly session: CreatorSession
  /**
   * Compare-and-swap session update. `expected` is the session the caller
   * started from; the parent adopts `next` only if it still holds `expected`,
   * and returns whether it did. A stale async result therefore no-ops instead
   * of overwriting newer edits.
   */
  readonly commitSession: (expected: CreatorSession, next: CreatorSession) => boolean
  /**
   * Whether a deck is actually open for editing. `false` (the Deck-Library-only
   * state) hides the deck-name field, the output toolbar and the "作成中"
   * pseudo-row, and keeps navigation on the Library. It flips to `true` the
   * moment the user starts a workspace (新しいデッキ / 編集用ファイルを読み込む /
   * opening a saved deck). Omitted → treated as open (standalone / unit tests
   * that pass their own session).
   */
  readonly workspaceOpen?: boolean
  /** Told when a workspace has just been started, so the owner can flip its flag. */
  readonly onWorkspaceOpened?: () => void
  /**
   * Told when the workspace has just been torn down (the deck being edited was
   * deleted from the Library), so the owner can flip its flag back. Omitted →
   * the flag is tracked internally, mirroring {@link workspaceOpen}.
   */
  readonly onWorkspaceClosed?: () => void
  readonly save?: CreatorSaveHandler
  readonly runImport?: CreatorImportHandler
  readonly registerImage?: CreatorImageRegisterHandler
  /**
   * Stage 6 `.cgnld` export pipeline, each stage independently injectable for
   * tests. Read-only: none of these ever call `commitSession`.
   */
  readonly buildPlayableDeck?: typeof buildPlayableDeckDefault
  readonly serializePlayableDeck?: (
    ...args: Parameters<typeof serializePlayableDeckDefault>
  ) => Promise<SerializeCgnldResult>
  readonly downloadCgnld?: (bytes: Uint8Array, fileName: string) => DownloadCgnldResult
  /** Injected id/clock source for deterministic tests. */
  readonly runtime?: Partial<CreatorRuntime>
  readonly renderPng?: CardPngRenderer
  readonly onExitToPlayTable?: () => void
  /** Deck Library persistence; defaults to the shared IndexedDB repository. */
  readonly deckLibraryRepository?: DeckLibraryRepository
  /**
   * Which Deck Library entry the current session is associated with. Optional:
   * when a persistent owner (App) supplies it, the association — and so the
   * `beforeunload` guard that depends on it — outlives a Creator/Play surface
   * switch. Omitted (standalone / tests) it is kept in local state instead, and
   * the `beforeunload` guard is armed here.
   */
  readonly activeLibraryId?: DeckLibraryId | null
  readonly onActiveLibraryIdChange?: (id: DeckLibraryId | null) => void
  /**
   * Compare-and-set for the association, used by async Library operations whose
   * completion may land after a later mount changed it. When the owner supplies
   * it the check runs against the owner's latest value; without it, a local
   * ref-backed check is used.
   */
  readonly commitActiveLibraryId?: (
    expected: DeckLibraryId | null,
    next: DeckLibraryId | null,
  ) => boolean
  /** Project-name input draft, liftable to the persistent owner (see above). */
  readonly projectNameDraft?: string
  readonly onProjectNameDraftChange?: (draft: string) => void
  /** Un-applied Template editor draft flag, liftable to the persistent owner. */
  readonly templateDraftDirty?: boolean
  readonly onTemplateDraftDirtyChange?: (dirty: boolean) => void
  /**
   * Host bridge that seats finished `.cgnld v1` bytes at T-CGNL Main / the Play
   * Table through Main's own Import boundary, and switches the surface to Play
   * only when its own final re-check confirms the attempt is still current.
   * When omitted (or without `beginLibraryDeckDirectLoad`), the Deck Library
   * offers no "play in Main" action.
   */
  readonly playLibraryDeckInMain?: PlayCgnldInMain
  /** Host-owned per-attempt id source paired with {@link playLibraryDeckInMain}. */
  readonly beginLibraryDeckDirectLoad?: () => number
}

/**
 * Global "the whole Creator is frozen" state — a session-replacing Load or a
 * Card-image pick. `.cgnlp` / `.cgnld` output deliberately does NOT use this:
 * an output serialises from a snapshot, so the rest of the Creator can stay
 * live. Output progress lives in `outputBusy` instead (Stage 9B-4 flicker fix).
 */
type Pending = 'idle' | 'importing' | 'image'

/** Which output (if any) is in flight. Read only by the two output toolbar buttons. */
type OutputBusy = 'idle' | 'cgnlp' | 'cgnld'

/**
 * A whole-session replacement the user asked for while the current deck had
 * unsaved work. The intent is stashed here while the "unsaved deck" dialog is
 * open, and run (or dropped) once they choose. Candidates for Library Open /
 * file Load are already built — the dialog never rebuilds them.
 */
type PendingReplacement =
  | { readonly kind: 'new-project' }
  | {
      readonly kind: 'library-open'
      readonly candidate: CreatorSession
      readonly libraryId: DeckLibraryId
    }
  | { readonly kind: 'file-load'; readonly candidate: CreatorSession }

/** Shown when a "save first, then switch" flow could not sync the saved session. */
const STALE_SAVE_ABORT_MESSAGE =
  'デッキはライブラリに保存しましたが、編集中のデッキが変化していたため切り替えを中止しました。'

/** Shown when Save / Export is attempted with an un-applied Template draft. */
const APPLY_TEMPLATE_FIRST_MESSAGE =
  'テンプレートに未適用の変更があります。先に「テンプレートの変更を適用」で適用してください。'

/**
 * Shown when a file output's pre-save wrote the Library record but the working
 * session had moved on in the meantime, so the output is abandoned rather than
 * emitting an out-of-date snapshot.
 */
const OUTPUT_SAVE_STALE_MESSAGE =
  'デッキはライブラリに保存しましたが、編集中のデッキが変化していたため出力を中止しました。'

/** Result copy for a Bulk Image D&D import (`added` created, `failed` rejected). */
function bulkImageDropFeedback(added: number, failed: number): string {
  if (added === 0) return '画像を読み込めませんでした。'
  if (failed === 0) return `${added}枚のカードを追加しました。`
  return `${added}枚のカードを追加しました。${failed}枚は追加できませんでした。`
}

export function CreatorApp({
  session,
  commitSession,
  workspaceOpen: workspaceOpenProp,
  onWorkspaceOpened,
  onWorkspaceClosed,
  save = (current, options) => saveSession(current, options),
  runImport = (current, source) => importSession(current, source),
  registerImage = (current, cardContentId, file) =>
    registerSessionImageAsset(current, cardContentId, file, runtime),
  buildPlayableDeck = buildPlayableDeckDefault,
  serializePlayableDeck = serializePlayableDeckDefault,
  downloadCgnld = downloadCgnldDefault,
  runtime,
  renderPng,
  onExitToPlayTable,
  deckLibraryRepository,
  activeLibraryId: activeLibraryIdProp,
  onActiveLibraryIdChange,
  commitActiveLibraryId: commitActiveLibraryIdProp,
  projectNameDraft: projectNameDraftProp,
  templateDraftDirty: templateDraftDirtyProp,
  onProjectNameDraftChange,
  onTemplateDraftDirtyChange,
  playLibraryDeckInMain,
  beginLibraryDeckDirectLoad,
}: CreatorAppProps) {
  const [pending, setPending] = useState<Pending>('idle')
  const [outputBusy, setOutputBusy] = useState<OutputBusy>('idle')
  const [feedback, setFeedback] = useState<CreatorFeedback | null>(null)
  const [modeState, setMode] = useState<CreatorMode>(INITIAL_CREATOR_MODE)

  /**
   * "Is a deck open for editing?" — also "controlled or uncontrolled": App holds
   * it so it survives a Creator/Play switch; standalone it lives here (default
   * open). `onWorkspaceOpened` / `onWorkspaceClosed` notify the owner either way.
   */
  const [ownWorkspaceOpen, setOwnWorkspaceOpen] = useState(workspaceOpenProp ?? true)
  const workspaceOpen = workspaceOpenProp !== undefined ? workspaceOpenProp : ownWorkspaceOpen
  const setWorkspaceOpen = useCallback(
    (open: boolean): void => {
      if (open) onWorkspaceOpened?.()
      else onWorkspaceClosed?.()
      if (workspaceOpenProp === undefined) setOwnWorkspaceOpen(open)
    },
    [onWorkspaceOpened, onWorkspaceClosed, workspaceOpenProp],
  )

  // With no deck open there is nowhere else to be: every screen except the Deck
  // Library needs a workspace, so `mode` is pinned to `deck-list` until one opens.
  const mode: CreatorMode = workspaceOpen ? modeState : INITIAL_CREATOR_MODE

  /**
   * `activeLibraryId`, the Project-name draft, and the Template-draft flag are
   * "controlled or uncontrolled": a persistent owner (App) can hold them so they
   * survive a Creator/Play surface switch; without an owner they live here.
   */
  const [ownActiveLibraryId, setOwnActiveLibraryId] = useState<DeckLibraryId | null>(null)
  const ownActiveLibraryIdRef = useRef<DeckLibraryId | null>(null)
  const activeLibraryId =
    activeLibraryIdProp !== undefined ? activeLibraryIdProp : ownActiveLibraryId
  const setActiveLibraryId = useCallback(
    (id: DeckLibraryId | null): void => {
      if (onActiveLibraryIdChange) onActiveLibraryIdChange(id)
      else {
        ownActiveLibraryIdRef.current = id
        setOwnActiveLibraryId(id)
      }
    },
    [onActiveLibraryIdChange],
  )
  /**
   * Compare-and-set the association from an async Library-operation completion.
   * A stale handler from an earlier mount only writes if the association is still
   * `expected` right now (owner's value, or the local ref).
   */
  const commitActiveLibraryId = useCallback(
    (expected: DeckLibraryId | null, next: DeckLibraryId | null): boolean => {
      if (commitActiveLibraryIdProp) return commitActiveLibraryIdProp(expected, next)
      if (ownActiveLibraryIdRef.current !== expected) return false
      ownActiveLibraryIdRef.current = next
      setOwnActiveLibraryId(next)
      return true
    },
    [commitActiveLibraryIdProp],
  )

  const [ownProjectNameDraft, setOwnProjectNameDraft] = useState(session.project.projectName ?? '')
  const projectNameDraft =
    projectNameDraftProp !== undefined ? projectNameDraftProp : ownProjectNameDraft
  const setProjectNameDraft = useCallback(
    (draft: string): void => {
      if (onProjectNameDraftChange) onProjectNameDraftChange(draft)
      else setOwnProjectNameDraft(draft)
    },
    [onProjectNameDraftChange],
  )

  const [ownTemplateDraftDirty, setOwnTemplateDraftDirty] = useState(false)
  const templateDraftDirty =
    templateDraftDirtyProp !== undefined ? templateDraftDirtyProp : ownTemplateDraftDirty
  const setTemplateDraftDirty = useCallback(
    (dirty: boolean): void => {
      if (onTemplateDraftDirtyChange) onTemplateDraftDirtyChange(dirty)
      else setOwnTemplateDraftDirty(dirty)
    },
    [onTemplateDraftDirtyChange],
  )

  /** Non-null while the "unsaved deck" dialog is open, holding the deferred switch. */
  const [pendingReplacement, setPendingReplacement] = useState<PendingReplacement | null>(null)
  /** Non-null while the Bulk Image D&D confirmation is open (image candidates only). */
  const [pendingImageDrop, setPendingImageDrop] = useState<{ readonly files: readonly File[] } | null>(
    null,
  )
  /**
   * Session-scoped UI selection for the Card list toolbar. Lives here (not in
   * CardListView) so it survives an editor round-trip.
   */
  const [selectedCardId, setSelectedCardId] = useState<CardContentId | null>(null)
  const busyRef = useRef(false)

  const libraryRepository = useMemo(
    () => deckLibraryRepository ?? getDefaultDeckLibraryRepository(),
    [deckLibraryRepository],
  )

  const project = session.project
  const busy = pending !== 'idle'

  // The single "is it safe to leave this Project?" snapshot. Kept in a ref too,
  // so an async replacement (Load) can re-check it right before committing. With
  // no workspace open there is no Project to lose — everything reads clean, so
  // "新しいデッキ" / Load / Library Open run without a guard prompt.
  const unsaved: CreatorUnsavedState = workspaceOpen
    ? {
        sessionDirty: session.dirty,
        projectNameDraftDirty: projectNameDraftDirty(projectNameDraft, project.projectName),
        templateDraftDirty,
        // Not in the Deck Library: switching decks would discard it for good.
        unregistered: activeLibraryId === null,
      }
    : {
        sessionDirty: false,
        projectNameDraftDirty: false,
        templateDraftDirty: false,
        unregistered: false,
      }
  const unsavedRef = useRef(unsaved)
  useEffect(() => {
    unsavedRef.current = unsaved
  })

  /**
   * "保存" is offered only when it would do something: an unregistered deck (a
   * first Library write), or a registered deck with unsaved work. A registered,
   * fully-clean deck has nothing to save, so the button is disabled — visually
   * and functionally. Mirrors the whole unsaved model, not just `session.dirty`.
   */
  const saveEnabled = hasUnsavedChanges(unsaved)

  // Leaving the document itself (tab/window close, reload, external navigation)
  // cannot use the in-app 3-way dialog, so a native `beforeunload` guard covers
  // it while there is unsaved work. When a persistent owner (App) manages the
  // Library association it also owns that guard — there it survives a
  // Creator/Play surface switch; standalone, this surface owns it.
  const ownsLeaveGuard = onActiveLibraryIdChange === undefined
  useBeforeUnloadGuard(ownsLeaveGuard && hasUnsavedChanges(unsaved))

  /** Wipe every piece of Project-scoped UI state after adopting another session. */
  function resetProjectScopedUiState(next: CreatorSession): void {
    setMode({ kind: 'card-list' })
    setProjectNameDraft(next.project.projectName ?? '')
    setTemplateDraftDirty(false)
    setSelectedCardId(null)
    setFeedback(null)
  }

  /**
   * The deck currently open for editing was just deleted from the Deck Library.
   * Do NOT keep its session around — with no association it would render as an
   * unsaved "作成中" draft (a ghost of the deleted deck). Swap in a fresh session
   * and close the workspace, landing on the Deck Library exactly as at startup.
   * The controller has already cleared the association and shown "削除しました".
   */
  function handleActiveDeckDeleted(): void {
    const fresh = createCreatorSession(runtime)
    if (!commitSession(session, fresh)) return
    // Stage 9C-10 — synchronous, same tick as the commit above, so the clear
    // is guaranteed to run before React even starts rendering the fresh
    // Project's own CardThumbnails (see the doc comment on `performReplacement`
    // below for the full race this replaces).
    clearCardThumbnailImageCache()
    setMode(INITIAL_CREATOR_MODE)
    setProjectNameDraft(fresh.project.projectName ?? '')
    setTemplateDraftDirty(false)
    setSelectedCardId(null)
    setWorkspaceOpen(false)
  }

  const navigate = useCallback(
    (next: CreatorMode): void => {
      if (busy) return
      // Leaving an editor (Template, or Card appearance) with an un-applied
      // layout draft is a data-loss event even though `session.dirty` is still
      // false. Both editors report through `templateDraftDirty`.
      if (
        templateDraftDirty &&
        mode.kind === 'editor' &&
        !confirmLeaveTemplateDraft(window.confirm)
      ) {
        return
      }
      // Opening a card editor also selects that card in the list, so returning
      // from the editor keeps it selected.
      if (next.kind === 'editor' && next.target.kind === 'card') {
        setSelectedCardId(next.target.cardContentId)
        // Pin the "back" view at entry (Stage 9B-6): the view we are leaving,
        // or — for an editor→editor hop — whatever the first editor recorded.
        // Never recomputed from the live mode while the editor is open.
        let returnTo: CardEditReturnView = 'card-list'
        if (next.returnTo !== undefined) returnTo = next.returnTo
        else if (mode.kind === 'deck-view') returnTo = 'deck-view'
        else if (mode.kind === 'editor' && mode.returnTo) returnTo = mode.returnTo
        setMode({ ...next, returnTo })
        return
      }
      setMode(next)
    },
    [busy, templateDraftDirty, mode],
  )

  const onTargetMissing = useCallback((): void => {
    setTemplateDraftDirty(false)
    setMode({ kind: 'card-list' })
  }, [setTemplateDraftDirty])

  /**
   * Stage 9C-5 — carry straight into the Template editor on a Template just made
   * from a Card. The Card editor has already dealt with any dirty appearance
   * draft (confirm + discard), so this deliberately bypasses the leave-draft
   * guard and clears the flag as it switches mode.
   */
  const editTemplateFromCard = useCallback(
    (templateId: TemplateId): void => {
      setTemplateDraftDirty(false)
      setMode({ kind: 'editor', target: { kind: 'template', templateId } })
    },
    [setTemplateDraftDirty],
  )

  /**
   * Leaving the Creator entirely (back to the Core play table) also drops an
   * un-applied Template draft, so it goes through the same UI-only leave guard
   * as an in-Creator navigation. It is *not* a whole-session replacement, so it
   * does not consult `confirmDiscardForReplacement` / `session.dirty`.
   */
  function requestExitToPlayTable(): void {
    if (!onExitToPlayTable) return
    if (templateDraftDirty && !confirmLeaveTemplateDraft(window.confirm)) return
    onExitToPlayTable()
  }

  /** Commit a session-wrapper result through the CAS guard, surfacing any error. */
  function applyResult(result: CreatorSessionEditResult): boolean {
    if (!result.ok) {
      setFeedback({ kind: 'error', message: `${result.error.code}: ${result.error.message}` })
      return false
    }
    const committed = commitSession(session, result.session)
    if (committed && result.changed) setFeedback(null)
    return committed
  }

  const ctx: CreatorViewContext = useMemo(
    () => ({
      session,
      runtime,
      busy,
      applyResult,
      setFeedback,
      navigate,
      selectedCardId,
      selectCard: setSelectedCardId,
    }),
    // applyResult closes over `session` (a dep); navigate is a stable useCallback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session, runtime, busy, navigate, selectedCardId],
  )

  function confirmProjectName(): void {
    if (busy) return
    const result = confirmSessionProjectName(session, projectNameDraft)
    if (!result.ok) {
      setFeedback({ kind: 'error', message: result.error.message })
      return
    }
    if (!commitSession(session, result.session)) return
    setProjectNameDraft(result.session.project.projectName ?? '')
    if (result.changed) setFeedback(null)
  }

  /**
   * Carry out a stashed replacement against `expected` (the session the switch
   * should build on — the current one for "保存しない", or the post-save one for
   * "保存する"). Candidates for Library Open / file Load are already built.
   */
  /**
   * Stage 9C-10 — `clearCardThumbnailImageCache()` used to run in a `useEffect`
   * keyed on `project.projectId`, i.e. *after* React had already committed the
   * new Project's tree. On that same commit, a child `CardThumbnail`'s own
   * effect (which kicks off `resolveCardThumbnailImage`, capturing the *current*
   * cache generation) runs *before* an ancestor `CreatorApp`'s effect — so the
   * new Project's very first decode could capture the pre-clear generation,
   * then lose the race: the clear bumps the generation a moment later, the
   * decode resolves after that, sees a generation mismatch, and is discarded
   * as "stale" even though it belongs to the brand-new Project. Nothing was
   * actually lost (the Asset bytes/metadata round-tripped correctly) — only
   * the thumbnail never got a bitmap, and nothing here ever retries it.
   * Calling the clear synchronously, right after each successful
   * `commitSession`, fixes this: it runs in the same synchronous tick as the
   * state update that will (eventually, batched) render the new tree, so it is
   * unconditionally done before that tree's own CardThumbnails so much as
   * mount — no effect-ordering race is possible. `commitSession`'s own CAS
   * check happens first, so a *rejected* replacement (stale `expected`) never
   * clears the still-current Project's cache.
   */
  function performReplacement(intent: PendingReplacement, expected: CreatorSession): void {
    if (intent.kind === 'new-project') {
      const fresh = createCreatorSession(runtime)
      if (!commitSession(expected, fresh)) return
      clearCardThumbnailImageCache()
      resetProjectScopedUiState(fresh)
      setActiveLibraryId(null)
      setWorkspaceOpen(true)
      setMode({ kind: 'card-list' })
      return
    }
    if (intent.kind === 'library-open') {
      if (!commitSession(expected, intent.candidate)) return
      clearCardThumbnailImageCache()
      resetProjectScopedUiState(intent.candidate)
      setActiveLibraryId(intent.libraryId)
      setWorkspaceOpen(true)
      setFeedback({ kind: 'ok', message: 'デッキを開きました。' })
      return
    }
    // file-load — an external file is never auto-associated with a Library entry.
    if (!commitSession(expected, intent.candidate)) return
    clearCardThumbnailImageCache()
    resetProjectScopedUiState(intent.candidate)
    setActiveLibraryId(null)
    setWorkspaceOpen(true)
    setMode({ kind: 'card-list' })
    setFeedback({ kind: 'ok', message: '編集用ファイルを読み込みました' })
  }

  /**
   * Entry point for every whole-session replacement. Clean + registered -> run
   * it now. Otherwise stash the intent and open the "unsaved deck" dialog; the
   * candidate (if any) is kept as-is until the user chooses.
   */
  function requestReplacement(intent: PendingReplacement): void {
    if (busy || pendingReplacement !== null) return
    if (!shouldPromptForReplacement(unsavedRef.current)) {
      performReplacement(intent, session)
      return
    }
    setPendingReplacement(intent)
  }

  function onNewDeck(): void {
    requestReplacement({ kind: 'new-project' })
  }

  /** Hand a loaded Library candidate to the shared replacement flow. */
  function requestSessionReplacementFromLibrary(
    candidate: CreatorSession,
    libraryId: DeckLibraryId,
  ): void {
    requestReplacement({ kind: 'library-open', candidate, libraryId })
  }

  /** Dialog choice "キャンセル": stay on the current deck, no side effects. */
  function onReplacementCancel(): void {
    setPendingReplacement(null)
  }

  /** Dialog choice "保存しない": run the stashed switch on the current session. */
  function onReplacementDiscard(): void {
    const intent = pendingReplacement
    if (!intent) return
    setPendingReplacement(null)
    performReplacement(intent, session)
  }

  /**
   * Dialog choice "保存する": save the current deck to the Library first, then —
   * only on a committed save — run the stashed switch on the post-save session.
   * An un-applied Template draft blocks Save (existing contract), a save failure
   * keeps everything, and a stale save (record written, session moved on) aborts
   * the switch rather than adopting an out-of-date candidate.
   */
  async function onReplacementSave(): Promise<void> {
    const intent = pendingReplacement
    if (!intent) return
    if (templateDraftDirty) {
      setFeedback({ kind: 'error', message: APPLY_TEMPLATE_FIRST_MESSAGE })
      setPendingReplacement(null)
      return
    }
    const outcome = await library.saveCurrentForReplacement()
    if (outcome.kind === 'failed') {
      // The controller already surfaced the error.
      setPendingReplacement(null)
      return
    }
    if (outcome.kind === 'stale') {
      setFeedback({ kind: 'ok', message: STALE_SAVE_ABORT_MESSAGE })
      setPendingReplacement(null)
      return
    }
    performReplacement(intent, outcome.session)
    setPendingReplacement(null)
  }

  /**
   * "保存" — writes the current deck into the Deck Library (not a file). A no-op
   * for a registered, fully-clean deck (the button is also disabled then), and
   * refused while any Save / output is already in flight. The actual
   * double-write guard is `useDeckLibrary`'s own synchronous busy ref inside
   * `saveCurrent`, so a burst of clicks before React re-disables the button
   * still only reaches one repository write. A plain Library save does not
   * freeze Creator navigation.
   */
  function onSaveToLibrary(): void {
    if (busyRef.current || library.busy) return
    if (!saveEnabled) return
    if (templateDraftDirty) {
      setFeedback({ kind: 'error', message: APPLY_TEMPLATE_FIRST_MESSAGE })
      return
    }
    void library.saveCurrent()
  }

  /**
   * "編集用ファイルを出力" — save the deck to the Library first (unless it is
   * already a clean registered deck), then serialise that saved snapshot to a
   * `.cgnlp` and hand the browser the download. A failed or stale pre-save
   * aborts: no file is emitted. An un-applied Template draft blocks it before
   * anything happens.
   */
  async function onExportCgnlp(): Promise<void> {
    if (busyRef.current || library.busy) return
    if (templateDraftDirty) {
      setFeedback({ kind: 'error', message: APPLY_TEMPLATE_FIRST_MESSAGE })
      return
    }
    busyRef.current = true
    // Output-local busy only — NOT the global `pending`. `busyRef` (above) is
    // the double-run guard; `outputBusy` just marks the two output buttons.
    // The rest of the Creator (card list, nav, デッキ名, templates) stays live:
    // the file is serialised from a snapshot, so mid-output edits are safe and
    // simply belong to the next output.
    setOutputBusy('cgnlp')
    // Do NOT clear the current feedback here: leaving it visible until the
    // success / error message replaces it avoids a "message → blank → message"
    // pill flash during the sub-100ms operation.
    try {
      const saved = await library.ensureSavedForOutput()
      if (saved.kind === 'failed') return
      if (saved.kind === 'stale') {
        setFeedback({ kind: 'ok', message: OUTPUT_SAVE_STALE_MESSAGE })
        return
      }
      const result = await save(saved.session, {
        requestedProjectName: saved.session.project.projectName ?? null,
      })
      if (!result.ok) {
        setFeedback({ kind: 'error', message: `${result.error.code}: ${result.error.message}` })
        return
      }
      triggerDownload(result.downloadUrl, result.fileName)
      setFeedback({ kind: 'ok', message: `編集用ファイルを書き出しました（${result.fileName}）` })
    } finally {
      busyRef.current = false
      setOutputBusy('idle')
    }
  }

  /**
   * `.cgnlp` Load — a whole-session replacement. The file bytes are parsed
   * first (that is a user action); the candidate is then handed to the shared
   * replacement flow, which may open the "unsaved deck" dialog. A parse failure
   * never prompts and never touches the current session.
   */
  async function onImportFile(file: Blob): Promise<void> {
    if (busyRef.current) return
    busyRef.current = true
    setPending('importing')
    setFeedback(null)
    const expected = session
    let candidate: CreatorSession | undefined
    try {
      const result = await runImport(expected, file)
      if (result.ok) {
        candidate = result.session
      } else {
        setFeedback({ kind: 'error', message: `${result.error.code}: ${result.error.message}` })
      }
    } finally {
      busyRef.current = false
      setPending('idle')
    }
    if (candidate) requestReplacement({ kind: 'file-load', candidate })
  }

  /** A drop of files onto the Card list — filtered to image candidates by the list. */
  function onImagesDropped(files: readonly File[]): void {
    if (busyRef.current || pendingImageDrop !== null) return
    if (files.length === 0) {
      setFeedback({ kind: 'error', message: '読み込める画像がありません。' })
      return
    }
    setPendingImageDrop({ files })
  }

  function cancelImageDrop(): void {
    // A complete no-op: nothing was created, the session is untouched.
    setPendingImageDrop(null)
  }

  async function runImageDrop(fitToAspectRatio: boolean): Promise<void> {
    const pending = pendingImageDrop
    if (!pending || busyRef.current) return
    busyRef.current = true
    setPending('image')
    setFeedback(null)
    const expected = session
    try {
      const result = await createSessionImageCards(
        expected,
        pending.files,
        { fitToAspectRatio },
        runtime,
      )
      if (result.added > 0) {
        if (!commitSession(expected, result.session)) return
        setFeedback({
          kind: result.failed > 0 ? 'error' : 'ok',
          message: bulkImageDropFeedback(result.added, result.failed),
        })
      } else {
        setFeedback({ kind: 'error', message: bulkImageDropFeedback(0, result.failed) })
      }
    } finally {
      busyRef.current = false
      setPending('idle')
      setPendingImageDrop(null)
    }
  }

  async function onPickImage(cardContentId: CardContentId, file: Blob): Promise<void> {
    if (busyRef.current) return
    busyRef.current = true
    setPending('image')
    setFeedback(null)
    const expected = session
    try {
      const result = await registerImage(expected, cardContentId, file)
      if (!result.ok) {
        setFeedback({ kind: 'error', message: `${result.error.code}: ${result.error.message}` })
        return
      }
      if (!commitSession(expected, result.session)) return
      if (result.changed) setFeedback({ kind: 'ok', message: '画像を追加しました' })
    } finally {
      busyRef.current = false
      setPending('idle')
    }
  }

  /**
   * "プレイ用ファイルを出力" — save the deck to the Library first (unless it is
   * already a clean registered deck), then run the saved snapshot through the
   * Stage 5.5 → Stage 6 `.cgnld` pipeline and download it. A failed or stale
   * pre-save aborts with no file. The snapshot is taken from the *saved* session
   * the pre-save reports, so the emitted deck carries the resolved name.
   */
  async function onExportCgnld(): Promise<void> {
    if (busyRef.current || library.busy) return
    if (templateDraftDirty) {
      setFeedback({ kind: 'error', message: APPLY_TEMPLATE_FIRST_MESSAGE })
      return
    }
    busyRef.current = true
    setOutputBusy('cgnld') // output-local only — see `onExportCgnlp`
    // Keep any current feedback visible until it is directly replaced (no blank flash).
    try {
      const saved = await library.ensureSavedForOutput()
      if (saved.kind === 'failed') return
      if (saved.kind === 'stale') {
        setFeedback({ kind: 'ok', message: OUTPUT_SAVE_STALE_MESSAGE })
        return
      }
      const { project: snapshotProject, assets: snapshotAssets } = saved.session
      const built: BuildPlayableDeckResult = await buildPlayableDeck(snapshotProject, snapshotAssets)
      if (!built.ok) {
        setFeedback({ kind: 'error', message: playableConversionMessage(built.error.code) })
        return
      }
      const serialized = await serializePlayableDeck(built.deck)
      if (!serialized.ok) {
        setFeedback({ kind: 'error', message: playableConversionMessage(serialized.error.code) })
        return
      }
      const downloaded = downloadCgnld(serialized.bytes, serialized.fileName)
      if (!downloaded.ok) {
        setFeedback({ kind: 'error', message: playableConversionMessage(downloaded.error.code) })
        return
      }
      setFeedback({
        kind: 'ok',
        message: `プレイ用ファイルを書き出しました（${serialized.fileName}）`,
      })
    } finally {
      busyRef.current = false
      setOutputBusy('idle')
    }
  }

  // Editor image wiring: derived from the current mode's target Card.
  const editorCardId =
    mode.kind === 'editor' && mode.target.kind === 'card' ? mode.target.cardContentId : null
  const editorCard = editorCardId ? project.cardContents[editorCardId] : undefined
  const editorImageName =
    editorCard?.imageAssetId != null
      ? (project.assets[editorCard.imageAssetId]?.fileName ?? editorCard.imageAssetId)
      : null

  function onRemoveEditorImage(): void {
    if (busy || !editorCardId) return
    applyResult(setSessionCardImageAsset(session, editorCardId, null))
  }

  const library = useDeckLibrary({
    repository: libraryRepository,
    session,
    commitSession,
    activeLibraryId,
    projectNameDraft,
    runtime,
    onFeedback: setFeedback,
    requestSessionReplacementFromLibrary,
    commitActiveLibraryId,
    onProjectNameSynced: setProjectNameDraft,
    buildPlayableDeck,
    serializePlayableDeck,
    playCgnldInMain: playLibraryDeckInMain,
    beginDirectLoad: beginLibraryDeckDirectLoad,
    currentSessionHasUnsavedChanges: hasUnsavedChanges(unsaved),
    onActiveDeckDeleted: handleActiveDeckDeleted,
  })

  /**
   * A Save / output is briefly in flight. The toolbar actions are still
   * `disabled` (native, non-interactive) during it, but a button that is
   * disabled *only* for this reason is tagged `data-busy` so CSS can keep it
   * looking like an enabled button — no `opacity: 0.5` flash for the sub-100ms
   * window. `保存` is tagged only when it would otherwise be enabled, so a
   * clean deck's "保存" keeps its normal unavailable appearance throughout.
   *
   * `outputBusy` is output-local — it disables ONLY these three buttons, never
   * the global `busy` (which would freeze the whole Creator and cause a wide
   * one-frame `disabled` fan-out — the Stage 9B-4 flicker).
   */
  const touchLayout = useTouchLayout()
  const [helpOpen, setHelpOpen] = useState(false)

  // Phase 4-B — a phone screen shows a fraction of the page, and the button that
  // switches screens is often pinned far below its top. Start each screen where
  // its content starts, and go back to the card that was being edited.
  const mainRef = useRef<HTMLElement>(null)
  const shownModeRef = useRef(modeState)
  useEffect(() => {
    const from = shownModeRef.current
    shownModeRef.current = modeState
    if (!touchLayout || from === modeState) return
    const main = mainRef.current
    const selectedRow = main?.querySelector(".creator-card-row[data-selected='true']")
    if (from.kind === 'editor' && modeState.kind === 'card-list' && selectedRow) {
      selectedRow.scrollIntoView?.({ block: 'center' })
    } else if (modeState.kind === 'editor') {
      main?.querySelector('.creator-nav')?.scrollIntoView?.()
    } else {
      main?.scrollIntoView?.()
    }
  }, [modeState, touchLayout])

  const toolbarBusy = busy || library.busy || outputBusy !== 'idle'

  return (
    <main
      ref={mainRef}
      className={touchLayout ? 'creator-app creator-touch' : 'creator-app'}
      data-mode={mode.kind}
    >
      <header className="creator-header">
        <h1>Deck Creator</h1>
        <div className="creator-header-actions">
          <button type="button" className="link creator-help-button" onClick={() => setHelpOpen(true)}>
            使い方
          </button>
          {onExitToPlayTable ? (
            <button type="button" className="link" onClick={requestExitToPlayTable}>
              Core play table
            </button>
          ) : null}
        </div>
      </header>
      {helpOpen ? (
        <HelpDialog onClose={() => setHelpOpen(false)} returnFocusTo=".creator-help-button" />
      ) : null}

      {/*
        Non-visual probe: unsaved state plus the developer-facing project
        metadata (name / revision / updatedAt / pending) that the user must not
        see but automation still reads. Always in the tree, every mode.
      */}
      <span
        className="creator-visually-hidden"
        data-testid="creator-unsaved"
        data-session-dirty={session.dirty}
        data-name-draft-dirty={unsaved.projectNameDraftDirty}
        data-template-draft-dirty={templateDraftDirty}
        data-has-unsaved={hasUnsavedChanges(unsaved)}
        data-project-name={project.projectName ?? ''}
        data-revision={project.revision}
        data-updated-at={project.updatedAt ?? ''}
        data-pending={pending}
      />

      {/*
        The editing screens' top toolbar. "保存" writes the current deck into
        the Deck Library; the other two only put a file out and never change the
        save state. Starting a new edit target (新しいデッキ / 編集用ファイルを
        読み込む / opening a saved deck) is a Deck Library action instead.
      */}
      {workspaceOpen && mode.kind !== 'deck-list' ? (
        <>
          <section className="creator-actions" aria-label="Actions">
            <button
              type="button"
              onClick={onSaveToLibrary}
              disabled={toolbarBusy || !saveEnabled}
              data-busy={toolbarBusy && saveEnabled ? 'true' : undefined}
            >
              保存
            </button>
            <button
              type="button"
              onClick={() => void onExportCgnlp()}
              disabled={toolbarBusy}
              data-busy={toolbarBusy ? 'true' : undefined}
            >
              編集用ファイルを出力
            </button>
            <button
              type="button"
              onClick={() => void onExportCgnld()}
              disabled={toolbarBusy}
              data-busy={toolbarBusy ? 'true' : undefined}
            >
              プレイ用ファイルを出力
            </button>
          </section>

          <section className="creator-project" aria-label="Project">
            <label>
              デッキ名
              <input
                type="text"
                value={projectNameDraft}
                disabled={busy}
                onChange={(event) => setProjectNameDraft(event.target.value)}
                onBlur={confirmProjectName}
              />
            </label>
            <span className="creator-meta" data-dirty={session.dirty} role="status">
              {activeLibraryId === null
                ? 'デッキライブラリに未保存'
                : session.dirty
                  ? '未保存の変更があります'
                  : '保存済み'}
            </span>
          </section>
        </>
      ) : null}

      {/*
        Feedback lives in a permanently-mounted, fixed-height slot so a message
        appearing or clearing never re-flows the toolbar / navigation / card
        list below it (Stage 9B-4 layout-shift fix). This wrapper is a pure
        layout element — it carries no role or aria-live of its own; the inner
        <p role="alert"> is added / removed exactly as before, so the screen
        reader announcement contract is unchanged.
      */}
      <div className="creator-feedback-slot" data-testid="creator-feedback-slot">
        {feedback ? (
          <p className="creator-feedback" role="alert" data-feedback-kind={feedback.kind}>
            {feedback.message}
          </p>
        ) : null}
      </div>

      {pendingReplacement !== null ? (
        <ReplacementSaveDialog
          busy={library.busy}
          onSave={() => void onReplacementSave()}
          onDiscard={onReplacementDiscard}
          onCancel={onReplacementCancel}
        />
      ) : null}

      {pendingImageDrop !== null ? (
        <BulkImageImportDialog
          count={pendingImageDrop.files.length}
          busy={busy}
          onConfirm={(fit) => void runImageDrop(fit)}
          onCancel={cancelImageDrop}
        />
      ) : null}

      <CreatorNavigation
        mode={mode}
        busy={busy}
        projectName={project.projectName}
        onNavigate={navigate}
      />

      {mode.kind === 'deck-list' ? (
        <DeckListView
          ctx={ctx}
          hasWorkspace={workspaceOpen}
          onNewDeck={onNewDeck}
          onImportFile={onImportFile}
          library={library}
          activeLibraryId={activeLibraryId}
          sessionDirty={session.dirty}
        />
      ) : null}
      {mode.kind === 'card-list' ? (
        <CardListView
          ctx={ctx}
          onImagesDropped={onImagesDropped}
          imageImportBusy={pendingImageDrop !== null || pending === 'image'}
        />
      ) : null}
      {mode.kind === 'editor' ? (
        <EditorView
          ctx={ctx}
          target={mode.target}
          imageName={editorImageName}
          onPickImage={(file) => {
            if (editorCardId) void onPickImage(editorCardId, file)
          }}
          onRemoveImage={onRemoveEditorImage}
          onTargetMissing={onTargetMissing}
          onTemplateDraftDirtyChange={setTemplateDraftDirty}
          onEditTemplate={editTemplateFromCard}
          renderPng={renderPng}
        />
      ) : null}
      {mode.kind === 'deck-view' ? <DeckView ctx={ctx} renderPng={renderPng} /> : null}
    </main>
  )
}

export default CreatorApp
