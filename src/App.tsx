import { useEffect, useReducer, useRef, useState } from 'react'
import type { DeckLibraryId, DeckLibraryRepository } from './creator-library'
import type { CgnldImportWarning } from './import'
import type { CoreOperation, InstanceId } from './core'
import { createDemoSession, reduceDemoSession, type DemoSessionState } from './ui/demoSession'
import { FormalPlaySurface } from './ui/FormalPlaySurface'
import { DeveloperPlaySurface } from './ui/DeveloperPlaySurface'
import {
  CreatorApp,
  type CreatorImportHandler,
  type CreatorSaveHandler,
} from './ui/creator/CreatorApp'
import type { buildPlayableDeck } from './creator-playable'
import type { serializePlayableDeck, SerializeCgnldResult } from './creator-cgnld'
import type {
  PlayCgnldInMainRequest,
  PlayCgnldInMainResult,
} from './ui/creator/creatorLibraryController'
import { createCreatorSession, type CreatorSession } from './ui/creator/creatorSession'
import { createDefaultFormalDeckView, type FormalDeckView } from './ui/formalDeckView'
import { createDefaultFormalSettings, type FormalSettings } from './ui/formalSettings'
import { createDefaultFormalView, type FormalView } from './ui/formalView'
import {
  hasUnsavedChanges,
  projectNameDraftDirty,
  type CreatorUnsavedState,
} from './ui/creator/creatorUnsavedState'
import { useBeforeUnloadGuard } from './ui/creator/useBeforeUnloadGuard'
import {
  importCgnldIntoFreshTable,
  prepareMainImport,
  type MainImportOutcome,
  type MainImportRuntimeOverrides,
  type MainPrepareOutcome,
} from './ui/mainImportCgnld'
import './App.css'

/**
 * App-local action wrapping every Core-operation dispatch (unchanged
 * behavior, via `reduceDemoSession`) plus one Stage 7 addition: adopting a
 * whole new session wholesale after a successful Main `.cgnld` Import. Import
 * cannot go through `reduceDemoSession`/`CoreOperation` because seating an
 * *initial* Deck (`registerDeck`) is a one-time transition on an empty Table,
 * not a repeatable Core operation on the live one — see mainImportCgnld.ts.
 */
type SessionAction =
  | { readonly kind: 'operation'; readonly operation: CoreOperation }
  | { readonly kind: 'replaceSession'; readonly session: DemoSessionState }

function sessionReducer(session: DemoSessionState, action: SessionAction): DemoSessionState {
  if (action.kind === 'replaceSession') return action.session
  return reduceDemoSession(session, action.operation)
}

/** Which play surface is showing. Toggled by Ctrl+Shift+D; not persisted. */
type PlaySurface = 'formal' | 'developer'

/** True when the keyboard event's target is a text field the user is editing. */
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (target.isContentEditable) return true
  // Attribute check too — `isContentEditable` is unreliable outside a browser.
  return target.closest('[contenteditable]:not([contenteditable="false"])') !== null
}

interface AppProps {
  readonly createSession?: () => DemoSessionState
  /** Injectable Creator session for tests; the real Creator session is owned here. */
  readonly createInitialCreatorSession?: () => CreatorSession
  readonly creatorSave?: CreatorSaveHandler
  readonly creatorImport?: CreatorImportHandler
  /**
   * Stage 7 Main `.cgnld` Import boundary for the Play-side file picker: prepare
   * only, so the UI can show the warning-confirmation step before any Core
   * commit. Overridable for tests (e.g. a jsdom-safe image decoder).
   */
  readonly prepareCgnldImport?: (
    file: Blob,
    overrides?: MainImportRuntimeOverrides,
  ) => Promise<MainPrepareOutcome>
  /**
   * One-shot Import used by the Deck Library "play in Main" bridge (warning-free
   * only — its behaviour is unchanged). Overridable for tests.
   */
  readonly importCgnld?: (
    file: Blob,
    overrides?: MainImportRuntimeOverrides,
  ) => Promise<MainImportOutcome>
  /** Deck Library persistence, forwarded to the Creator; defaults to the shared IndexedDB repo. */
  readonly deckLibraryRepository?: DeckLibraryRepository
  /** Stage 5.5 / Stage 6 pipeline stages, forwarded to the Creator; overridable for jsdom tests. */
  readonly creatorBuildPlayableDeck?: typeof buildPlayableDeck
  readonly creatorSerializePlayableDeck?: (
    ...args: Parameters<typeof serializePlayableDeck>
  ) => Promise<SerializeCgnldResult>
  /**
   * Which play surface to start on. Production always starts on `'formal'`; a
   * test that exercises the Developer Mode table (Draw / Board / the labelled
   * "Import .cgnld" input) passes `'developer'` instead of simulating the
   * Ctrl+Shift+D toggle.
   */
  readonly initialSurface?: PlaySurface
}

function App({
  createSession = createDemoSession,
  createInitialCreatorSession,
  creatorSave,
  creatorImport,
  prepareCgnldImport = prepareMainImport,
  importCgnld = importCgnldIntoFreshTable,
  deckLibraryRepository,
  creatorBuildPlayableDeck,
  creatorSerializePlayableDeck,
  initialSurface = 'formal',
}: AppProps) {
  const [session, dispatch] = useReducer(sessionReducer, undefined, createSession)
  const [view, setView] = useState<'play' | 'creator'>('play')
  const [surface, setSurface] = useState<PlaySurface>(initialSurface)
  // The Formal surface shows the "デッキを読み込む" entry until a real `.cgnld`
  // Deck has been seated (file Import or Deck Library "play in Main"). The demo
  // deck that ships in the initial session is a Developer-Mode fixture and does
  // not flip this.
  const [deckLoaded, setDeckLoaded] = useState(false)
  /**
   * Stage 8B — the Formal Deck's position / size / selection. Pure App-owned
   * VIEW state: it never touches Core's `TableState`, so it survives a Formal
   * ⇄ Developer round trip unchanged (Developer never reads it) and resets to
   * a fresh default whenever a *new* Deck is seated (import or Library load),
   * same as `deckLoaded`.
   */
  const [formalDeckView, setFormalDeckView] = useState<FormalDeckView>(createDefaultFormalDeckView)
  /**
   * Hands-on fix — each Board Card's stable `instanceId -> render slot`
   * mapping, App-owned for the same reason `formalDeckView` is: it must
   * survive a Formal ⇄ Developer round trip (Developer never reads it) and
   * reset to empty whenever a *new* Deck is seated, same as `deckLoaded` /
   * `formalDeckView`. `FormalPlaySurface` reconciles it during render
   * (`resolveBoardCardSlots`) — this is just the persisted storage.
   */
  const [boardCardSlots, setBoardCardSlots] = useState<Readonly<Record<string, number>>>({})
  /**
   * Hands-on Follow-up 6 §30-§51, reshaped by the Follow-up 6 Limited
   * Blocking Fix (B-1) — the Draw Micro-Cascade's Active Spawn Stack,
   * App-owned for the exact same reason `boardCardSlots` is just above: it
   * must survive a Formal ⇄ Developer round trip unchanged (Developer never
   * reads it) and reset to empty whenever a *new* Deck is seated, same as
   * `boardCardSlots`/`formalDeckView`. An ORDERED LIST of member instance
   * ids (B-1 — never an `id -> index` map: that shape let an existing
   * member's own permanent index silently collide with the next Draw's
   * separately-computed "active count" step the instant a hole opened; a
   * member's cascade step is now simply its own current position in this
   * list). `FormalPlaySurface` reconciles it during render
   * (`resolveSpawnStack`) — this is just the persisted storage.
   */
  const [drawSpawnStack, setDrawSpawnStack] = useState<readonly InstanceId[]>([])
  /**
   * Stage 8D — whether Formal's Deck Browse modal is open. App-owned purely
   * so the Ctrl+Shift+D listener just below (registered here, outside
   * FormalPlaySurface's own tree) can ignore the chord while Browse is open
   * (§28) — Browse's own richer state (selection/enlarge/menu) stays local
   * to FormalPlaySurface; this is the one boolean App needs.
   */
  const [deckBrowserOpen, setDeckBrowserOpen] = useState(false)
  /**
   * Stage 8E — Formal Play Settings. `formalSettings` is App-owned (§8), like
   * `formalDeckView` / `boardCardSlots`: it must survive a Formal ⇄ Developer
   * round trip and a fresh `.cgnld` Import unchanged (§29) — neither of which
   * touches this state at all, so persistence falls out for free. `settingsOpen`
   * mirrors `deckBrowserOpen` — App only needs the boolean, for the Ctrl+Shift+D
   * guard below; the modal's own richer (none, this stage) transient state
   * would stay local to FormalPlaySurface.
   */
  const [formalSettings, setFormalSettings] = useState<FormalSettings>(createDefaultFormalSettings)
  const [settingsOpen, setSettingsOpen] = useState(false)
  /**
   * Stage 8F — Formal Play's Zoom/Pan/Fit camera. App-owned for the exact
   * same reason as `formalDeckView`: it must survive a Formal ⇄ Developer
   * round trip and a fresh `.cgnld` Import unchanged (§28/§32/§33) — neither
   * of which touches this state, so persistence falls out for free, same as
   * `formalSettings`. The transient Pan gesture itself stays local to
   * `FormalPlaySurface`, exactly like Deck drag/resize.
   */
  const [formalView, setFormalView] = useState<FormalView>(createDefaultFormalView)

  // Ctrl+Shift+D toggles the Formal ⇄ Developer play surface. Ignored while a
  // text field is focused, once per press (never on key auto-repeat), or
  // while Formal's Deck Browse or Settings is open (§31). Only active on the
  // play view — never steals the chord from the Creator.
  useEffect(() => {
    if (view !== 'play') return
    function onKeyDown(event: KeyboardEvent): void {
      if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey) return
      if (event.key !== 'D' && event.key !== 'd') return
      if (event.repeat) return
      if (isEditableTarget(event.target)) return
      if (deckBrowserOpen || settingsOpen) return
      event.preventDefault()
      setSurface((current) => (current === 'formal' ? 'developer' : 'formal'))
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [view, deckBrowserOpen, settingsOpen])
  const [creatorSession, setCreatorSession] = useState<CreatorSession>(
    createInitialCreatorSession ?? (() => createCreatorSession()),
  )
  /**
   * Whether the Creator is *working on a deck* right now. It starts closed: the
   * Deck Creator opens on the Deck Library with no auto-generated Project, no
   * "作成中" pseudo-row and nothing dirty. It turns on only when the user picks a
   * start method (新しいデッキ / 編集用ファイルを読み込む / a saved deck).
   * `createInitialCreatorSession` is a test seam — passing one means "start with
   * that workspace already open".
   */
  const [creatorWorkspaceOpen, setCreatorWorkspaceOpen] = useState(
    createInitialCreatorSession != null,
  )
  // Compare-and-swap guard: a CreatorSession update is only adopted when the
  // parent still holds the exact session the caller started from, so a stale
  // async result from an earlier (possibly unmounted) CreatorApp cannot clobber
  // newer edits.
  const creatorSessionRef = useRef<CreatorSession>(creatorSession)
  function commitCreatorSession(expected: CreatorSession, next: CreatorSession): boolean {
    if (creatorSessionRef.current !== expected) return false
    creatorSessionRef.current = next
    setCreatorSession(next)
    return true
  }

  // Creator state whose lifetime must match the CreatorSession (owned here), not
  // the CreatorApp mount: the Library association and the two UI-only unsaved
  // drafts. Holding them here keeps the association intact across a Creator/Play
  // switch, and lets the `beforeunload` guard below stay armed while the Play
  // Table is showing but the Creator session is still unsaved.
  const [creatorActiveLibraryId, setCreatorActiveLibraryId] = useState<DeckLibraryId | null>(null)
  // Mirror the association in a ref so an async Library-operation completion can
  // check the *current* value, not the one its closure captured. A rename/delete
  // started under an earlier CreatorApp mount must not clear (or repoint) an
  // association that a later mount has since changed by opening another deck.
  const creatorActiveLibraryIdRef = useRef<DeckLibraryId | null>(null)
  function adoptCreatorActiveLibraryId(next: DeckLibraryId | null): void {
    creatorActiveLibraryIdRef.current = next
    setCreatorActiveLibraryId(next)
  }
  function commitCreatorActiveLibraryId(
    expected: DeckLibraryId | null,
    next: DeckLibraryId | null,
  ): boolean {
    if (creatorActiveLibraryIdRef.current !== expected) return false
    creatorActiveLibraryIdRef.current = next
    setCreatorActiveLibraryId(next)
    return true
  }
  const [creatorProjectNameDraft, setCreatorProjectNameDraft] = useState(
    () => creatorSession.project.projectName ?? '',
  )
  const [creatorTemplateDraftDirty, setCreatorTemplateDraftDirty] = useState(false)
  // Ref mirrors kept in lockstep with the two draft setters (the session and
  // association already have ref mirrors above). An async Main-import completion
  // must read the *current* unsaved state, not a value a passive effect has not
  // synced yet — see `creatorHasUnsavedNow`.
  const creatorProjectNameDraftRef = useRef(creatorProjectNameDraft)
  const creatorTemplateDraftDirtyRef = useRef(false)
  function trackCreatorProjectNameDraft(next: string): void {
    creatorProjectNameDraftRef.current = next
    setCreatorProjectNameDraft(next)
  }
  function trackCreatorTemplateDraftDirty(next: boolean): void {
    creatorTemplateDraftDirtyRef.current = next
    setCreatorTemplateDraftDirty(next)
  }

  // With no deck open there is nothing to lose: the pseudo-row, the dirty
  // indicator and the browser-leave guard are all silent until a workspace
  // actually exists.
  const creatorUnsaved: CreatorUnsavedState = creatorWorkspaceOpen
    ? {
        sessionDirty: creatorSession.dirty,
        projectNameDraftDirty: projectNameDraftDirty(
          creatorProjectNameDraft,
          creatorSession.project.projectName,
        ),
        templateDraftDirty: creatorTemplateDraftDirty,
        unregistered: creatorActiveLibraryId === null,
      }
    : {
        sessionDirty: false,
        projectNameDraftDirty: false,
        templateDraftDirty: false,
        unregistered: false,
      }
  // Persistent across the Creator/Play surface switch — the unsaved CreatorSession
  // lives here, so its browser-leave protection must too.
  useBeforeUnloadGuard(creatorWorkspaceOpen && hasUnsavedChanges(creatorUnsaved))

  /**
   * The current unsaved answer, computed only from ref mirrors that every
   * setter updates synchronously — safe to call from an async import completion
   * without waiting for a render / passive effect to flush.
   */
  function creatorHasUnsavedNow(): boolean {
    if (!creatorWorkspaceOpen) return false
    return hasUnsavedChanges({
      sessionDirty: creatorSessionRef.current.dirty,
      projectNameDraftDirty: projectNameDraftDirty(
        creatorProjectNameDraftRef.current,
        creatorSessionRef.current.project.projectName,
      ),
      templateDraftDirty: creatorTemplateDraftDirtyRef.current,
      unregistered: creatorActiveLibraryIdRef.current === null,
    })
  }

  // One App-lifetime generation for *every* attempt that replaces the Main
  // session — Deck Library direct load and `.cgnld` file Import alike. Each
  // attempt takes an id when it starts; only the attempt whose id is still the
  // latest is adopted when it completes.
  const mainImportGenerationRef = useRef(0)
  function beginMainImport(): number {
    mainImportGenerationRef.current += 1
    return mainImportGenerationRef.current
  }
  // Why an in-flight direct load was dropped. It is set by the host because the
  // CreatorApp that launched the load may have unmounted (Creator/Play round
  // trip) before it completed, so its own feedback channel is gone.
  const [directLoadNotice, setDirectLoadNotice] = useState<string | null>(null)
  function beginDirectLoad(): number {
    setDirectLoadNotice(null)
    return beginMainImport()
  }

  // `importPending` covers both "preparing" and the (synchronous) "committing"
  // step — it disables the picker and the confirmation buttons meanwhile.
  const [importPending, setImportPending] = useState(false)
  const [importFeedback, setImportFeedback] = useState<string | null>(null)
  /** The name of the file the current Import attempt is about, for display only. */
  const [importFileName, setImportFileName] = useState<string | null>(null)
  /**
   * A prepared `.cgnld` with recoverable warnings, held for the user's
   * Continue / Cancel decision. `generation` is the Main-import generation the
   * prepare ran under: a newer file selection invalidates it. Non-null only
   * while the confirmation panel is showing. The `Ref` mirror is nulled
   * synchronously the instant Continue / Cancel runs, so a same-tick second
   * click sees "nothing held" before React has re-rendered the panel away.
   */
  type ImportConfirm = {
    readonly warnings: readonly CgnldImportWarning[]
    readonly commit: () => MainImportOutcome
    readonly generation: number
  }
  const [importConfirm, setImportConfirmState] = useState<ImportConfirm | null>(null)
  const importConfirmRef = useRef<ImportConfirm | null>(null)
  function setImportConfirm(next: ImportConfirm | null): void {
    importConfirmRef.current = next
    setImportConfirmState(next)
  }
  function run(operation: CoreOperation): void {
    dispatch({ kind: 'operation', operation })
  }

  /**
   * Adopt a committed `.cgnld` Import as the whole Play session — but only if
   * `generation` is still the latest Main-import attempt. A stale or failed
   * commit never calls `dispatch`, so the live session (and any Board state on
   * it) is left exactly as it was — see mainImportCgnld.ts.
   */
  function adoptImportedSession(outcome: MainImportOutcome, generation: number): void {
    if (generation !== mainImportGenerationRef.current) return
    if (!outcome.ok) {
      setImportFeedback(`${outcome.error.code}: ${outcome.error.message}`)
      return
    }
    dispatch({
      kind: 'replaceSession',
      session: {
        table: outcome.state,
        status: { kind: 'success', message: 'Imported .cgnld' },
        runtimeAssets: outcome.runtimeAssets,
      },
    })
    setImportFeedback('Imported .cgnld')
    setDeckLoaded(true)
    setFormalDeckView(createDefaultFormalDeckView())
    setBoardCardSlots({})
    setDrawSpawnStack([])
  }

  /**
   * Play-side file picker. Prepares the `.cgnld` through Main's Import boundary,
   * then: a hard failure is shown and nothing is committed; a warning-free
   * package commits straight away; a package with recoverable warnings is held
   * for the Continue / Cancel confirmation (`importConfirm`) — never auto
   * committed. Every attempt joins the shared Main-import generation, so a later
   * selection or Deck Library direct load makes an earlier result (and an
   * earlier held candidate) stale.
   */
  async function onImportCgnldFile(file: Blob): Promise<void> {
    // A new selection joins the shared Main-import generation and supersedes any
    // earlier attempt (its prepare result and any held confirmation). No
    // re-entrancy ref: the generation check is the single source of truth, and
    // the picker `<input>` is `disabled` while a prepare is in flight.
    const requestId = beginMainImport()
    setImportPending(true)
    setImportFeedback(null)
    setImportConfirm(null)
    setImportFileName(file instanceof File ? file.name : null)
    try {
      const prepared = await prepareCgnldImport(file)
      if (requestId !== mainImportGenerationRef.current) {
        // A newer import started meanwhile; drop this without touching Main.
        return
      }
      if (!prepared.ok) {
        setImportFeedback(`${prepared.error.code}: ${prepared.error.message}`)
        return
      }
      if (prepared.warnings.length === 0) {
        adoptImportedSession(prepared.commit(), requestId)
        return
      }
      setImportConfirm({
        warnings: prepared.warnings,
        commit: prepared.commit,
        generation: requestId,
      })
    } finally {
      // Only the latest attempt owns the pending flag.
      if (requestId === mainImportGenerationRef.current) setImportPending(false)
    }
  }

  /** Confirmation "このまま続行" — commit the held Prepared Candidate as-is. */
  function onImportConfirmContinue(): void {
    const held = importConfirmRef.current
    // Consume the handle synchronously: a same-tick second click sees `null`
    // here before React has removed the panel, so it never reaches `commit()`.
    setImportConfirm(null)
    if (!held) return
    if (held.generation !== mainImportGenerationRef.current) return // a newer selection won
    setImportPending(true)
    try {
      adoptImportedSession(held.commit(), held.generation)
    } finally {
      setImportPending(false)
    }
  }

  /** Confirmation "取消" — drop the candidate (GC'd, no Core call); Table unchanged. */
  function onImportConfirmCancel(): void {
    setImportConfirm(null)
    setImportFeedback(null)
    setImportFileName(null)
  }

  /**
   * The Deck Library's "play in Main" bridge. It receives finished `.cgnld v1`
   * bytes the Creator built through the formal Stage 5.5 -> Stage 6 pipeline and
   * seats them at a fresh Play Table through Main's own Import boundary — the
   * exact `prepareCgnldImport` -> `commitPreparedCgnldImport` path a file Import
   * uses (via `importCgnld`), never a Creator-to-Core shortcut.
   *
   * The pipeline is async and the user can round-trip to the Creator meanwhile.
   * Before adopting the result this re-checks, against the *latest* Creator
   * state: this attempt is still the current one, and — if it started on the
   * active deck — that deck is still active and still clean. A failed check
   * drops the result: no dispatch, no view switch, nothing else.
   */
  async function playLibraryDeckInMain(
    request: PlayCgnldInMainRequest,
  ): Promise<PlayCgnldInMainResult> {
    const { bytes, targetLibraryId, startedActive, requestId } = request
    // No re-entrancy gate here: the Creator's own per-screen busy state prevents
    // a double click, and the generation check below makes an overlap with a
    // newer attempt safe — only the latest one is ever adopted.
    try {
      const source = new Blob([bytes.slice().buffer as ArrayBuffer], {
        type: 'application/octet-stream',
      })
      const result = await importCgnld(source)
      if (!result.ok) {
        return { ok: false, error: { code: result.error.code, message: result.error.message } }
      }

      const STALE = 'デッキの状態が変更されたため、本体への読み込みを中止しました。'
      const UNSAVED = '未保存の変更があります。本体へ読み込む前にデッキを保存してください。'

      // A stale generation means this attempt is no longer the user's current
      // action: drop it completely — no Main mutation and no UI feedback either,
      // so it cannot "win last" over the newer attempt's feedback.
      if (requestId !== mainImportGenerationRef.current) {
        return { ok: false, error: { code: 'DIRECT_LOAD_STALE', message: STALE } }
      }

      // From here on this IS the latest attempt, so it owns `directLoadNotice`:
      // it may leave a notice when its own re-check invalidates it.
      const abort = (code: string, message: string): PlayCgnldInMainResult => {
        setDirectLoadNotice(message)
        return { ok: false, error: { code, message } }
      }
      if (startedActive) {
        if (creatorActiveLibraryIdRef.current !== targetLibraryId) {
          return abort('DIRECT_LOAD_STALE', STALE)
        }
        if (creatorHasUnsavedNow()) {
          return abort('DIRECT_LOAD_UNSAVED', UNSAVED)
        }
      }

      setDirectLoadNotice(null)
      dispatch({
        kind: 'replaceSession',
        session: {
          table: result.state,
          status: { kind: 'success', message: 'デッキライブラリから読み込みました' },
          runtimeAssets: result.runtimeAssets,
        },
      })
      setImportFeedback(null)
      setDeckLoaded(true)
      setFormalDeckView(createDefaultFormalDeckView())
      setBoardCardSlots({})
      setDrawSpawnStack([])
      setView('play')
      return { ok: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Main import failed'
      return { ok: false, error: { code: 'IMPORT_FAILED', message } }
    }
  }

  if (view === 'creator') {
    return (
      <>
        {directLoadNotice ? (
          <p className="direct-load-notice" role="alert" data-testid="direct-load-notice">
            {directLoadNotice}
          </p>
        ) : null}
        <CreatorApp
          session={creatorSession}
          commitSession={commitCreatorSession}
          workspaceOpen={creatorWorkspaceOpen}
          onWorkspaceOpened={() => setCreatorWorkspaceOpen(true)}
          onWorkspaceClosed={() => setCreatorWorkspaceOpen(false)}
          save={creatorSave}
          runImport={creatorImport}
          onExitToPlayTable={() => setView('play')}
          deckLibraryRepository={deckLibraryRepository}
          activeLibraryId={creatorActiveLibraryId}
          onActiveLibraryIdChange={adoptCreatorActiveLibraryId}
          commitActiveLibraryId={commitCreatorActiveLibraryId}
          projectNameDraft={creatorProjectNameDraft}
          onProjectNameDraftChange={trackCreatorProjectNameDraft}
          templateDraftDirty={creatorTemplateDraftDirty}
          onTemplateDraftDirtyChange={trackCreatorTemplateDraftDirty}
          buildPlayableDeck={creatorBuildPlayableDeck}
          serializePlayableDeck={creatorSerializePlayableDeck}
          playLibraryDeckInMain={playLibraryDeckInMain}
          beginLibraryDeckDirectLoad={beginDirectLoad}
        />
      </>
    )
  }

  const importProps = {
    importPending,
    importFeedback,
    importFileName,
    importConfirm,
    onImportFile: (file: File) => void onImportCgnldFile(file),
    onImportContinue: onImportConfirmContinue,
    onImportCancel: onImportConfirmCancel,
  }

  if (surface === 'developer') {
    return (
      <DeveloperPlaySurface
        session={session}
        run={run}
        onOpenCreator={() => setView('creator')}
        {...importProps}
      />
    )
  }

  return (
    <FormalPlaySurface
      session={session}
      run={run}
      deckLoaded={deckLoaded}
      deckView={formalDeckView}
      onDeckViewChange={setFormalDeckView}
      boardCardSlots={boardCardSlots}
      onBoardCardSlotsChange={setBoardCardSlots}
      drawSpawnStack={drawSpawnStack}
      onDrawSpawnStackChange={setDrawSpawnStack}
      onDeckBrowserOpenChange={setDeckBrowserOpen}
      settings={formalSettings}
      onSettingsChange={setFormalSettings}
      onSettingsOpenChange={setSettingsOpen}
      view={formalView}
      onViewChange={setFormalView}
      onOpenCreator={() => setView('creator')}
      {...importProps}
    />
  )
}

export default App
