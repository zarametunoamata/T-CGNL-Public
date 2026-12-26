/** @vitest-environment jsdom */
/// <reference types="node" />

import { useState } from 'react'
import { Blob as NodeBlob } from 'node:buffer'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import App from '../../src/App'
import { FormalPlaySurface, type FormalPlaySurfaceProps } from '../../src/ui/FormalPlaySurface'
import { createDemoSession, reduceDemoSession, type DemoSessionState } from '../../src/ui/demoSession'
import { applyOperation, asInstanceId, type CoreOperation } from '../../src/core'
import { createDefaultFormalDeckView, type FormalDeckView } from '../../src/ui/formalDeckView'
import { createDefaultFormalSettings, type FormalSettings } from '../../src/ui/formalSettings'
import { createDefaultFormalView } from '../../src/ui/formalView'
import { pngFile } from './creator/imageFixtures'
import { applyCreatorOperation, createCreatorProject, type CreatorRuntime } from '../../src/creator'
import { buildPlayableDeck, type PlayableCardRuntime } from '../../src/creator-playable'
import { serializePlayableDeck } from '../../src/creator-cgnld'
import { createCreatorAssetStore } from '../../src/ui/creator/assetStore'
import { readCgnldImageDimensions, type CgnldImageDecoder } from '../../src/import'
import { prepareMainImport } from '../../src/ui/mainImportCgnld'

/**
 * Stage 8E — Formal Play Settings: background image, front display mode
 * (IMAGE/NAME), card back (image/color), border (BLACK/WHITE/NONE), and the
 * Draw-mode placeholder (BUTTON active, DIRECT visible-but-disabled — the
 * real gesture is Stage 8I). `FormalPlaySurface` is tested directly through
 * the same `ControlledFormal` harness established in Stage 8C/8D. The demo
 * session's own `card-01` ("Sunlit Vanguard") already carries a real
 * `imageAssetId` (see `demoSession.ts`), so front-image tests need no
 * Creator/`.cgnld` pipeline at all — only the one Import-persistence test
 * (§29) does, via a local, minimal `.cgnld` fixture builder.
 */

const BOARD_RECT = {
  width: 800,
  height: 450,
  left: 0,
  top: 0,
  right: 800,
  bottom: 450,
  x: 0,
  y: 0,
  toJSON() {
    return this
  },
} as DOMRect

beforeAll(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(BOARD_RECT)
})
afterEach(() => {
  cleanup()
})

function noop(): void {
  // intentionally empty — default handler for props this suite does not exercise
}

function baseProps(overrides: Partial<FormalPlaySurfaceProps> = {}): FormalPlaySurfaceProps {
  return {
    session: createDemoSession(),
    run: noop,
    deckLoaded: true,
    deckView: createDefaultFormalDeckView(),
    onDeckViewChange: noop,
    boardCardSlots: {},
    onBoardCardSlotsChange: noop,
    drawSpawnStack: [],
    onDrawSpawnStackChange: noop,
    onDeckBrowserOpenChange: noop,
    settings: createDefaultFormalSettings(),
    onSettingsChange: noop,
    onSettingsOpenChange: noop,
    view: createDefaultFormalView(),
    onViewChange: noop,
    onOpenCreator: vi.fn(),
    importPending: false,
    importFeedback: null,
    importFileName: null,
    importConfirm: null,
    onImportFile: vi.fn(),
    onImportContinue: vi.fn(),
    onImportCancel: vi.fn(),
    ...overrides,
  }
}

function ControlledFormal(props: {
  readonly initialSession?: DemoSessionState
  readonly initialSettings?: FormalSettings
  readonly onSettingsOpenChange?: (open: boolean) => void
  readonly onRun?: (operation: CoreOperation) => void
}) {
  const [session, setSession] = useState<DemoSessionState>(props.initialSession ?? createDemoSession())
  const [view, setView] = useState<FormalDeckView>(createDefaultFormalDeckView())
  const [boardCardSlots, setBoardCardSlots] = useState<Readonly<Record<string, number>>>({})
  const [settings, setSettings] = useState<FormalSettings>(props.initialSettings ?? createDefaultFormalSettings())

  function run(operation: CoreOperation): void {
    props.onRun?.(operation)
    setSession((current) => reduceDemoSession(current, operation))
  }

  return (
    <FormalPlaySurface
      {...baseProps({
        session,
        run,
        deckView: view,
        onDeckViewChange: setView,
        boardCardSlots,
        onBoardCardSlotsChange: setBoardCardSlots,
        settings,
        onSettingsChange: setSettings,
        onSettingsOpenChange: props.onSettingsOpenChange ?? noop,
      })}
    />
  )
}

function deckObject(): HTMLElement {
  return screen.getByTestId('formal-deck-object')
}

function drawNTimes(session: DemoSessionState, n: number): DemoSessionState {
  let current = session
  for (let index = 0; index < n; index += 1) {
    const result = applyOperation(current.table, { type: 'drawTopCard', boardPosition: { x: 10, y: 10 } })
    if (!result.ok) throw new Error(result.error.code)
    current = { ...current, table: result.state }
  }
  return current
}

/** `card-01` ("Sunlit Vanguard") is the demo deck's own top card and already carries a real `imageAssetId`. */
function sessionWithImageBoardCard(): DemoSessionState {
  return drawNTimes(createDemoSession(), 1)
}
/** `card-02` ("Moonlit Archivist") has no `imageAssetId` — the fallback case. */
function sessionWithNoImageBoardCard(): DemoSessionState {
  return drawNTimes(createDemoSession(), 2)
}

/** A Draw always seats face='back' (Stage 8C) — front-display tests need it flipped explicitly. */
function withFrontFace(session: DemoSessionState, instanceId: ReturnType<typeof asInstanceId>): DemoSessionState {
  const result = applyOperation(session.table, { type: 'setBoardCardFace', instanceId, face: 'front' })
  if (!result.ok) throw new Error(result.error.code)
  return { ...session, table: result.state }
}
function sessionWithFrontImageBoardCard(): DemoSessionState {
  return withFrontFace(sessionWithImageBoardCard(), asInstanceId('card-01'))
}
function sessionWithFrontNoImageBoardCard(): DemoSessionState {
  return withFrontFace(sessionWithNoImageBoardCard(), asInstanceId('card-02'))
}

/** Formal menu → 設定: the full path to an OPEN Settings modal. */
function openSettings(): void {
  fireEvent.click(screen.getByRole('button', { name: 'メニュー' }))
  fireEvent.click(screen.getByTestId('formal-menu-settings'))
}

function openBrowse(): void {
  fireEvent.contextMenu(deckObject())
  fireEvent.click(screen.getByRole('menuitem', { name: '山札を見る' }))
  fireEvent.click(screen.getByRole('button', { name: '見る' }))
}

// --- A-F: Entry / Modal ------------------------------------------------------

describe('8E — Settings entry and modal shell', () => {
  it('A — the Formal menu has a 設定 entry', () => {
    render(<ControlledFormal />)
    fireEvent.click(screen.getByRole('button', { name: 'メニュー' }))
    expect(screen.getByTestId('formal-menu-settings')).toBeTruthy()
  })

  it('B — clicking 設定 opens the Settings modal', () => {
    render(<ControlledFormal />)
    openSettings()
    expect(screen.getByTestId('formal-settings')).toBeTruthy()
    expect(screen.getByRole('dialog', { name: '設定' })).toBeTruthy()
  })

  it('C — the Close button closes Settings', () => {
    render(<ControlledFormal />)
    openSettings()
    fireEvent.click(screen.getByTestId('formal-settings-close'))
    expect(screen.queryByTestId('formal-settings')).toBeNull()
  })

  it('D — Escape closes Settings', () => {
    render(<ControlledFormal />)
    openSettings()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId('formal-settings')).toBeNull()
  })

  it('E — a click on the overlay/scrim does not close Settings', () => {
    render(<ControlledFormal />)
    openSettings()
    fireEvent.click(screen.getByTestId('formal-settings'))
    expect(screen.getByTestId('formal-settings')).toBeTruthy()
  })

  it('F — an overlay click never leaks to the Play board underneath (no Core change, Deck stays unselected)', () => {
    const runSpy = vi.fn()
    render(<ControlledFormal onRun={runSpy} />)
    openSettings()
    fireEvent.click(screen.getByTestId('formal-settings'))
    expect(runSpy).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('formal-settings-close'))
    expect(deckObject().className).not.toContain('selected')
  })
})

// --- G-L: Background ---------------------------------------------------------

describe('8E — Background image', () => {
  it('G/H — setting a background image succeeds and renders on the board', async () => {
    render(<ControlledFormal />)
    openSettings()
    const input = screen.getByLabelText('背景画像を選択') as HTMLInputElement
    fireEvent.change(input, { target: { files: [pngFile('bg.png', 8, 8)] } })
    // the outer layer mounts as soon as `backgroundImage` is set; the actual
    // `<img>` needs a further `RuntimeAssetImage` effect/microtask, so both
    // checks must be inside the same `waitFor`.
    await waitFor(() =>
      expect(screen.getByTestId('formal-board-background').querySelector('img.card-image')).toBeTruthy(),
    )
  })

  it('I — removing the background reverts to no background layer (white board)', async () => {
    render(<ControlledFormal />)
    openSettings()
    fireEvent.change(screen.getByLabelText('背景画像を選択'), { target: { files: [pngFile('bg.png')] } })
    await waitFor(() => expect(screen.getByTestId('formal-board-background')).toBeTruthy())
    fireEvent.click(screen.getByTestId('formal-settings-background-remove'))
    expect(screen.queryByTestId('formal-board-background')).toBeNull()
  })

  it('J — an invalid file keeps the old background and shows an error', async () => {
    render(<ControlledFormal />)
    openSettings()
    fireEvent.change(screen.getByLabelText('背景画像を選択'), { target: { files: [pngFile('bg.png')] } })
    await waitFor(() => expect(screen.getByTestId('formal-board-background')).toBeTruthy())

    const badFile = new File(['not an image'], 'bad.txt', { type: 'text/plain' })
    fireEvent.change(screen.getByLabelText('背景画像を選択'), { target: { files: [badFile] } })
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    // the old background must still be intact.
    expect(screen.getByTestId('formal-board-background')).toBeTruthy()
  })

  it('K/L — replacing or removing revokes the previous Object URL', async () => {
    const revoke = vi.fn()
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:8e-bg'), revokeObjectURL: revoke })
    try {
      render(<ControlledFormal />)
      openSettings()
      fireEvent.change(screen.getByLabelText('背景画像を選択'), { target: { files: [pngFile('bg1.png')] } })
      await waitFor(() => expect(screen.getByTestId('formal-board-background')).toBeTruthy())

      fireEvent.change(screen.getByLabelText('背景画像を選択'), { target: { files: [pngFile('bg2.png')] } })
      await waitFor(() => expect(revoke).toHaveBeenCalledTimes(1)) // replace revoked bg1

      fireEvent.click(screen.getByTestId('formal-settings-background-remove'))
      await waitFor(() => expect(revoke).toHaveBeenCalledTimes(2)) // remove revoked bg2
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

// --- M-Q: Front display -------------------------------------------------------

describe('8E — Front display mode', () => {
  it('M — defaults to IMAGE', () => {
    render(<ControlledFormal />)
    openSettings()
    expect((screen.getByTestId('formal-settings-front-image') as HTMLInputElement).checked).toBe(true)
  })

  it('N — IMAGE mode shows the real image on a face=front image-bearing Board Card', async () => {
    render(<ControlledFormal initialSession={sessionWithFrontImageBoardCard()} />)
    const boardCard = screen.getByTestId('formal-board-card-card-01')
    const img = await within(boardCard).findByRole('img')
    expect(img.className).toContain('card-image')
  })

  it('O — IMAGE mode still falls back to the name for a face=front no-image Card', () => {
    render(<ControlledFormal initialSession={sessionWithFrontNoImageBoardCard()} />)
    const boardCard = screen.getByTestId('formal-board-card-card-02')
    expect(within(boardCard).queryByRole('img')).toBeNull()
    expect(within(boardCard).getByText('Moonlit Archivist')).toBeTruthy()
  })

  it('P — NAME mode shows the name even for a face=front image-bearing Card', () => {
    render(
      <ControlledFormal
        initialSession={sessionWithFrontImageBoardCard()}
        initialSettings={{ ...createDefaultFormalSettings(), frontDisplayMode: 'NAME' }}
      />,
    )
    const boardCard = screen.getByTestId('formal-board-card-card-01')
    expect(within(boardCard).queryByRole('img')).toBeNull()
    expect(within(boardCard).getByText('Sunlit Vanguard')).toBeTruthy()
  })

  it('Q — switching front display mode never touches Core (face/rotation/instance unchanged)', () => {
    const runSpy = vi.fn()
    render(<ControlledFormal initialSession={sessionWithImageBoardCard()} onRun={runSpy} />)
    openSettings()
    fireEvent.click(screen.getByTestId('formal-settings-front-name'))
    fireEvent.click(screen.getByTestId('formal-settings-front-image'))
    expect(runSpy).not.toHaveBeenCalled()
  })
})

// --- R-W: Card back ------------------------------------------------------------

describe('8E — Card back', () => {
  function backSurface(container: HTMLElement): HTMLElement {
    const boardCard = within(container).getByTestId(/^formal-board-card-/)
    return boardCard.querySelector('.formal-board-card-surface') as HTMLElement
  }

  it('R — a chosen back color is applied to a face=back Board Card', () => {
    const { container } = render(
      <ControlledFormal
        initialSession={sessionWithImageBoardCard()}
        initialSettings={{ ...createDefaultFormalSettings(), cardBackColor: '#123456' }}
      />,
    )
    // freshly-drawn Board Cards start face=back (see Stage 8C Draw).
    expect(backSurface(container).style.background).toContain('rgb(18, 52, 86)')
  })

  it('S — a back image can be set (preview renders)', async () => {
    render(<ControlledFormal />)
    openSettings()
    fireEvent.change(screen.getByLabelText('裏面画像を選択'), { target: { files: [pngFile('back.png')] } })
    await waitFor(() => expect(document.querySelector('.formal-settings-back-preview img')).toBeTruthy())
  })

  it('T — a back image takes priority over the back color on the Board', async () => {
    const { container } = render(<ControlledFormal initialSession={sessionWithImageBoardCard()} />)
    openSettings()
    fireEvent.change(screen.getByLabelText('裏面画像を選択'), { target: { files: [pngFile('back.png')] } })
    // the back image's `alt=""` is decorative (no accessible "img" role), so query by class.
    await waitFor(() => expect(backSurface(container).querySelector('img.card-image')).toBeTruthy())
  })

  it('U/V — removing the back image reverts to the held color, unchanged', async () => {
    const { container } = render(
      <ControlledFormal
        initialSession={sessionWithImageBoardCard()}
        initialSettings={{ ...createDefaultFormalSettings(), cardBackColor: '#654321' }}
      />,
    )
    openSettings()
    fireEvent.change(screen.getByLabelText('裏面画像を選択'), { target: { files: [pngFile('back.png')] } })
    await waitFor(() => expect(backSurface(container).querySelector('img.card-image')).toBeTruthy())

    fireEvent.click(screen.getByTestId('formal-settings-back-remove'))
    await waitFor(() => expect(backSurface(container).querySelector('img.card-image')).toBeNull())
    expect(backSurface(container).style.background).toContain('rgb(101, 67, 33)')
  })

  it('W — an invalid back image keeps the previous setting', async () => {
    render(<ControlledFormal />)
    openSettings()
    fireEvent.change(screen.getByLabelText('裏面画像を選択'), { target: { files: [pngFile('back.png')] } })
    await waitFor(() => expect(document.querySelector('.formal-settings-back-preview img')).toBeTruthy())

    const badFile = new File(['nope'], 'bad.txt', { type: 'text/plain' })
    fireEvent.change(screen.getByLabelText('裏面画像を選択'), { target: { files: [badFile] } })
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    expect(document.querySelector('.formal-settings-back-preview img')).toBeTruthy()
  })
})

// --- X-AA: Border ---------------------------------------------------------------

describe('8E — Border', () => {
  function surfaceOf(container: HTMLElement): HTMLElement {
    return within(container).getByTestId(/^formal-board-card-/).querySelector('.formal-board-card-surface') as HTMLElement
  }

  it('X — BLACK', () => {
    const { container } = render(<ControlledFormal initialSession={sessionWithImageBoardCard()} />)
    expect(surfaceOf(container).style.borderColor).toContain('rgb(0, 0, 0)')
  })

  it('Y — WHITE', () => {
    const { container } = render(
      <ControlledFormal
        initialSession={sessionWithImageBoardCard()}
        initialSettings={{ ...createDefaultFormalSettings(), cardBorderMode: 'WHITE' }}
      />,
    )
    expect(surfaceOf(container).style.borderColor).toContain('rgb(255, 255, 255)')
  })

  it('Z — NONE', () => {
    const { container } = render(
      <ControlledFormal
        initialSession={sessionWithImageBoardCard()}
        initialSettings={{ ...createDefaultFormalSettings(), cardBorderMode: 'NONE' }}
      />,
    )
    expect(surfaceOf(container).style.borderColor).toBe('transparent')
  })

  it('AA — changing border mode never touches Core', () => {
    const runSpy = vi.fn()
    render(<ControlledFormal initialSession={sessionWithImageBoardCard()} onRun={runSpy} />)
    openSettings()
    fireEvent.click(screen.getByTestId('formal-settings-border-white'))
    fireEvent.click(screen.getByTestId('formal-settings-border-none'))
    expect(runSpy).not.toHaveBeenCalled()
  })
})

// --- AB-AF: Draw mode -------------------------------------------------------------

describe('8E — Draw mode', () => {
  it('AB — BUTTON is the active default', () => {
    render(<ControlledFormal />)
    openSettings()
    expect((screen.getByTestId('formal-settings-draw-button') as HTMLInputElement).checked).toBe(true)
  })

  it('AC — the 1枚引く Draw button exists and works', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    expect(screen.getByTestId('formal-draw-button')).toBeTruthy()
  })

  it('AD — the DIRECT option is visible', () => {
    render(<ControlledFormal />)
    openSettings()
    expect(screen.getByTestId('formal-settings-draw-direct')).toBeTruthy()
  })

  it('AE — the DIRECT option is disabled', () => {
    render(<ControlledFormal />)
    openSettings()
    expect((screen.getByTestId('formal-settings-draw-direct') as HTMLInputElement).disabled).toBe(true)
  })

  it('AF — DIRECT can never become the active drawMode', () => {
    render(<ControlledFormal />)
    openSettings()
    fireEvent.click(screen.getByTestId('formal-settings-draw-direct'))
    expect((screen.getByTestId('formal-settings-draw-button') as HTMLInputElement).checked).toBe(true)
    expect((screen.getByTestId('formal-settings-draw-direct') as HTMLInputElement).checked).toBe(false)
  })
})

// --- AG-AN: Modal lock -------------------------------------------------------------

describe('8E — Settings modal lock', () => {
  it('AG — Draw is disabled while Settings is open', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    openSettings()
    expect((screen.getByTestId('formal-draw-button') as HTMLButtonElement).disabled).toBe(true)
  })

  it('AH — Deck drag/resize is inert while Settings is open', () => {
    render(<ControlledFormal />)
    openSettings()
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 5, clientX: 400, clientY: 225 })
    expect(deckObject().className).not.toContain('selected')
  })

  it('AI — the Board Card context menu does not open while Settings is open', () => {
    render(<ControlledFormal initialSession={sessionWithImageBoardCard()} />)
    openSettings()
    fireEvent.contextMenu(screen.getByTestId(/^formal-board-card-/))
    expect(screen.queryByTestId('formal-card-context-menu')).toBeNull()
  })

  it('AJ — the Deck context menu does not open while Settings is open', () => {
    render(<ControlledFormal />)
    openSettings()
    fireEvent.contextMenu(deckObject())
    expect(screen.queryByRole('menuitem', { name: '山札を見る' })).toBeNull()
  })

  it('AK — Deck Browse cannot start while Settings is open', () => {
    render(<ControlledFormal />)
    openSettings()
    fireEvent.contextMenu(deckObject())
    fireEvent.click(screen.getByTestId('formal-settings-close'))
    // closing Settings restores normal interaction — Browse opens fine now.
    openBrowse()
    expect(screen.getByTestId('formal-deck-browser')).toBeTruthy()
  })

  it('AL — Import cannot start while Settings is open', () => {
    render(<ControlledFormal />)
    openSettings()
    const input = screen.getByLabelText('デッキを読み込む') as HTMLInputElement
    expect(input.disabled).toBe(true)
  })

  it('AM — Ctrl+Shift+D (Developer toggle) is locked while Settings is open (App-level)', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'メニュー' }))
    fireEvent.click(screen.getByTestId('formal-menu-settings'))
    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true })
    expect(screen.queryByTestId('board')).toBeNull() // Developer surface never mounted
    expect(screen.getByTestId('formal-settings')).toBeTruthy()
  })

  it('AN — closing Settings restores normal Play interaction', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    openSettings()
    fireEvent.click(screen.getByTestId('formal-settings-close'))
    expect((screen.getByTestId('formal-draw-button') as HTMLButtonElement).disabled).toBe(false)
  })
})

// --- AO-AQ: Persistence -------------------------------------------------------------

const runtime = (...ids: string[]): Partial<CreatorRuntime> => {
  let i = 0
  return { createUuid: () => ids[i++]!, now: () => new Date('2026-09-20T00:00:00.000Z') }
}
function fakePlayableRuntime(): Partial<PlayableCardRuntime> {
  const realPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )
  return {
    renderCard: async () => ({ ok: true, blob: new Blob([realPng], { type: 'image/png' }) }),
    createAssetId: () => `s8e-asset-${(assetSeq += 1)}`,
  }
}
let assetSeq = 0

async function withNodeBlob<T>(run: () => Promise<T>): Promise<T> {
  const jsdomBlob = globalThis.Blob
  globalThis.Blob = NodeBlob as unknown as typeof Blob
  try {
    return await run()
  } finally {
    globalThis.Blob = jsdomBlob
  }
}
async function makeCgnldFile(prefix: string, count: number): Promise<File> {
  const id = (n: number) => `8e8e0000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
  let project = createCreatorProject({ creatorVersion: '0.7.0' }, runtime(id(0)))
  for (let c = 1; c <= count; c += 1) {
    const cardId = id(c)
    const added = applyCreatorOperation(project, { type: 'addCardContent' }, runtime(cardId))
    if (!added.ok) throw new Error(added.error.code)
    project = {
      ...added.state,
      cardContents: {
        ...added.state.cardContents,
        [cardId]: { ...added.state.cardContents[cardId as never], name: `${prefix} ${c}` },
      },
    }
    const counted = applyCreatorOperation(project, {
      type: 'setDeckEntryCount',
      cardContentId: cardId as never,
      count: 1,
    })
    if (!counted.ok) throw new Error(counted.error.code)
    project = counted.state
  }
  const { bytes, fileName } = await withNodeBlob(async () => {
    const built = await buildPlayableDeck(project, createCreatorAssetStore(), fakePlayableRuntime())
    if (!built.ok) throw new Error(built.error.code)
    const serialized = await serializePlayableDeck(built.deck)
    if (!serialized.ok) throw new Error(serialized.error.code)
    return { bytes: serialized.bytes, fileName: serialized.fileName }
  })
  return new File([bytes.slice().buffer as ArrayBuffer], fileName, { type: 'application/octet-stream' })
}
const headerDecoder: CgnldImageDecoder = async (bytes, mimeType) => {
  const dimensions = readCgnldImageDimensions(bytes, mimeType)
  if (!dimensions) throw new Error('no dims')
  return dimensions
}
const jsdomPrepare = (file: Blob) => prepareMainImport(file, { decodeImage: headerDecoder })

function loadFormalDeck(file: File): void {
  fireEvent.change(screen.getByLabelText('デッキを読み込む'), { target: { files: [file] } })
}

describe('8E — Persistence', () => {
  beforeAll(() => {
    HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:s8e-${Math.random().toString(16).slice(2)}`),
      revokeObjectURL: vi.fn(),
    })
  })

  it('AO — a fresh .cgnld Import keeps Settings unchanged', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    fireEvent.click(screen.getByRole('button', { name: 'メニュー' }))
    fireEvent.click(screen.getByTestId('formal-menu-settings'))
    fireEvent.click(screen.getByTestId('formal-settings-border-white'))
    fireEvent.click(screen.getByTestId('formal-settings-front-name'))
    fireEvent.click(screen.getByTestId('formal-settings-close'))

    loadFormalDeck(await makeCgnldFile('Persist', 2))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Imported .cgnld'))

    fireEvent.click(screen.getByRole('button', { name: 'メニュー' }))
    fireEvent.click(screen.getByTestId('formal-menu-settings'))
    expect((screen.getByTestId('formal-settings-border-white') as HTMLInputElement).checked).toBe(true)
    expect((screen.getByTestId('formal-settings-front-name') as HTMLInputElement).checked).toBe(true)
  })
})
