/** @vitest-environment jsdom */
/// <reference types="node" />

import { useState } from 'react'
import { Blob as NodeBlob } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import App from '../../src/App'
import { FormalPlaySurface, type FormalPlaySurfaceProps } from '../../src/ui/FormalPlaySurface'
import { createDemoSession, reduceDemoSession, type DemoSessionState } from '../../src/ui/demoSession'
import { applyOperation, type CoreOperation } from '../../src/core'
import { createDefaultFormalDeckView, type FormalDeckView } from '../../src/ui/formalDeckView'
import { createDefaultFormalSettings } from '../../src/ui/formalSettings'
import { createDefaultFormalView } from '../../src/ui/formalView'
import { applyCreatorOperation, createCreatorProject, type CreatorRuntime } from '../../src/creator'
import { buildPlayableDeck, type PlayableCardRuntime } from '../../src/creator-playable'
import { serializePlayableDeck } from '../../src/creator-cgnld'
import { createCreatorAssetStore } from '../../src/ui/creator/assetStore'
import { readCgnldImageDimensions, type CgnldImageDecoder } from '../../src/import'
import { prepareMainImport } from '../../src/ui/mainImportCgnld'

/**
 * Stage 8D — Deck Browse ("山札を見る"): a read-mostly modal over the LIVE
 * `table.deck.instanceIds` (never a copy — see §8), with exactly one
 * Core-mutating action ("取り出す", reusing the new `takeCardFromDeck`
 * operation). `FormalPlaySurface` is tested directly through the same
 * stateful `ControlledFormal` harness established in Stage 8C, plus a few
 * full-`App` tests for the two things that genuinely need App-owned state
 * (the Ctrl+Shift+D lock and the Import-entry lock). Board mocked to a fixed
 * 800x450 rect, matching every prior stage's convention.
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
  readonly initialView?: FormalDeckView
  readonly onSessionChange?: (session: DemoSessionState) => void
  readonly onViewChange?: (view: FormalDeckView) => void
}) {
  const [session, setSession] = useState<DemoSessionState>(props.initialSession ?? createDemoSession())
  const [view, setView] = useState<FormalDeckView>(props.initialView ?? createDefaultFormalDeckView())
  const [boardCardSlots, setBoardCardSlots] = useState<Readonly<Record<string, number>>>({})

  function run(operation: CoreOperation): void {
    setSession((current) => {
      const next = reduceDemoSession(current, operation)
      props.onSessionChange?.(next)
      return next
    })
  }

  function onDeckViewChange(next: FormalDeckView): void {
    setView(next)
    props.onViewChange?.(next)
  }

  return (
    <FormalPlaySurface
      {...baseProps({
        session,
        run,
        deckView: view,
        onDeckViewChange,
        boardCardSlots,
        onBoardCardSlotsChange: setBoardCardSlots,
      })}
    />
  )
}

function deckObject(): HTMLElement {
  return screen.getByTestId('formal-deck-object')
}
function boxOf(el: HTMLElement): { left: number; top: number; width: number; height: number } {
  return {
    left: Number(el.style.left.replace('px', '')),
    top: Number(el.style.top.replace('px', '')),
    width: Number(el.style.width.replace('px', '')),
    height: Number(el.style.height.replace('px', '')),
  }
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

function sessionWithOneBoardCard(): DemoSessionState {
  return drawNTimes(createDemoSession(), 1)
}
function sessionWithThreeBoardCards(): DemoSessionState {
  return drawNTimes(createDemoSession(), 3)
}

/** Deck menu → "山札を見る" → confirm "見る": the full path to an OPEN Browse. */
function openBrowse(): void {
  fireEvent.contextMenu(deckObject())
  fireEvent.click(screen.getByRole('menuitem', { name: '山札を見る' }))
  fireEvent.click(screen.getByRole('button', { name: '見る' }))
}

// --- §35 A-N: entry, modal shell, list, selection, enlarge ------------------

describe('8D — Deck Browse entry and confirmation', () => {
  it('A — the Deck menu offers 「山札を見る」', () => {
    render(<ControlledFormal initialSession={sessionWithThreeBoardCards()} />)
    fireEvent.contextMenu(deckObject())
    expect(screen.getByRole('menuitem', { name: '山札を見る' })).toBeTruthy()
  })

  it('B — selecting it opens a confirmation, not Browse directly', () => {
    render(<ControlledFormal initialSession={sessionWithThreeBoardCards()} />)
    fireEvent.contextMenu(deckObject())
    fireEvent.click(screen.getByRole('menuitem', { name: '山札を見る' }))
    expect(screen.getByTestId('formal-browse-confirm')).toBeTruthy()
    expect(screen.queryByTestId('formal-deck-browser')).toBeNull()
  })

  it('C — Cancel does not open Browse and leaves Core unchanged', () => {
    render(<ControlledFormal initialSession={sessionWithThreeBoardCards()} />)
    const deckCountBefore = screen.getByTestId('deck-count').textContent
    fireEvent.contextMenu(deckObject())
    fireEvent.click(screen.getByRole('menuitem', { name: '山札を見る' }))
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(screen.queryByTestId('formal-deck-browser')).toBeNull()
    expect(screen.queryByTestId('formal-browse-confirm')).toBeNull()
    expect(screen.getByTestId('deck-count').textContent).toBe(deckCountBefore)
  })

  it('D — Confirm ("見る") opens Browse', () => {
    render(<ControlledFormal initialSession={sessionWithThreeBoardCards()} />)
    openBrowse()
    expect(screen.getByTestId('formal-deck-browser')).toBeTruthy()
  })
})

describe('8D — Deck Browse modal shell', () => {
  it('E — the Close button closes Browse', () => {
    render(<ControlledFormal initialSession={sessionWithThreeBoardCards()} />)
    openBrowse()
    fireEvent.click(screen.getByTestId('formal-deck-browser-close'))
    expect(screen.queryByTestId('formal-deck-browser')).toBeNull()
  })

  it('F/G — the outer scrim never closes Browse and never leaks a click to the background', () => {
    render(<ControlledFormal initialSession={sessionWithThreeBoardCards()} />)
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 1, clientX: 400, clientY: 225 })
    expect(deckObject().className).toContain('selected')

    openBrowse()
    fireEvent.pointerDown(screen.getByTestId('formal-deck-browser'), { button: 0, pointerId: 2 })

    expect(screen.getByTestId('formal-deck-browser')).toBeTruthy() // F — not closed
    expect(deckObject().className).toContain('selected') // G — background deselect never fired
  })

  it('H — Escape closes Browse when nothing else (menu/enlarge) is open', () => {
    render(<ControlledFormal initialSession={sessionWithThreeBoardCards()} />)
    openBrowse()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId('formal-deck-browser')).toBeNull()
  })
})

describe('8D — Card list order and selection', () => {
  it('I — the Card list follows the Deck order exactly (top first)', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openBrowse()
    const cards = screen.getAllByTestId(/^formal-deck-browser-card-/)
    expect(cards.map((card) => card.getAttribute('data-testid'))).toEqual([
      'formal-deck-browser-card-card-02',
      'formal-deck-browser-card-card-03',
      'formal-deck-browser-card-card-04',
    ])
  })

  it('J — opening Browse alone never sorts/reverses/shuffles the Deck order', () => {
    const session = sessionWithOneBoardCard()
    const originalOrder = session.table.deck?.instanceIds ?? []
    render(<ControlledFormal initialSession={session} />)
    openBrowse()
    expect(screen.getByTestId('deck-count').textContent).toBe(`${originalOrder.length}枚`)
    const cards = screen.getAllByTestId(/^formal-deck-browser-card-/)
    expect(cards.map((card) => card.getAttribute('data-testid'))).toEqual(
      originalOrder.map((id) => `formal-deck-browser-card-${id}`),
    )
  })

  it('K — selecting a Card only changes UI selection state, never Core', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openBrowse()
    const before = screen.getByTestId('deck-count').textContent
    fireEvent.click(screen.getByTestId('formal-deck-browser-card-card-02'))
    expect(screen.getByTestId('formal-deck-browser-card-card-02').className).toContain('selected')
    expect(screen.getByTestId('deck-count').textContent).toBe(before)
  })

  it('L — double-clicking a Card enlarges it', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openBrowse()
    fireEvent.doubleClick(screen.getByTestId('formal-deck-browser-card-card-02'))
    expect(screen.getByTestId('formal-deck-browser-enlarge')).toBeTruthy()
  })

  it('M — Escape while enlarged closes ONLY the enlarge, keeping selection and Browse open', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openBrowse()
    fireEvent.doubleClick(screen.getByTestId('formal-deck-browser-card-card-02'))
    expect(screen.getByTestId('formal-deck-browser-enlarge')).toBeTruthy()

    fireEvent.keyDown(window, { key: 'Escape' })

    expect(screen.queryByTestId('formal-deck-browser-enlarge')).toBeNull()
    expect(screen.getByTestId('formal-deck-browser')).toBeTruthy()
    expect(screen.getByTestId('formal-deck-browser-card-card-02').className).toContain('selected')
  })

  it('N — a second Escape then closes Browse itself', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openBrowse()
    fireEvent.doubleClick(screen.getByTestId('formal-deck-browser-card-card-02'))
    fireEvent.keyDown(window, { key: 'Escape' }) // closes enlarge
    fireEvent.keyDown(window, { key: 'Escape' }) // closes Browse
    expect(screen.queryByTestId('formal-deck-browser')).toBeNull()
  })
})

// --- §35 O-Y: take-out ------------------------------------------------------

describe('8D — take out ("取り出す")', () => {
  it('O — right-click on a Card opens the Browse menu with 取り出す', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openBrowse()
    fireEvent.contextMenu(screen.getByTestId('formal-deck-browser-card-card-02'))
    expect(screen.getByRole('menuitem', { name: '取り出す' })).toBeTruthy()
  })

  it('P/Q/R/U/V/W — takes exactly the target instance to the Board (back, 0°, frontmost), Browse stays open with transient state cleared, and Deck count updates', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openBrowse()
    fireEvent.click(screen.getByTestId('formal-deck-browser-card-card-03')) // select
    fireEvent.contextMenu(screen.getByTestId('formal-deck-browser-card-card-03'))
    fireEvent.click(screen.getByRole('menuitem', { name: '取り出す' }))

    // P — exactly card-03 left the Browse list; siblings remain
    expect(screen.queryByTestId('formal-deck-browser-card-card-03')).toBeNull()
    expect(screen.getByTestId('formal-deck-browser-card-card-02')).toBeTruthy()
    expect(screen.getByTestId('formal-deck-browser-card-card-04')).toBeTruthy()

    // Q/R — card-03 appears on the Board, back-face, unrotated, frontmost (latest MRU)
    const takenCard = screen.getByTestId('formal-board-card-card-03')
    expect(takenCard.getAttribute('data-face')).toBe('back')
    expect(takenCard.getAttribute('data-rotation')).toBe('0')
    const boardCards = screen.getAllByTestId(/^formal-board-card-/)
    expect(boardCards[boardCards.length - 1].getAttribute('data-testid')).toBe('formal-board-card-card-03')

    // W — Deck count decremented by exactly 1 (3 -> 2)
    expect(screen.getByTestId('formal-deck-browser-count').textContent).toBe('2枚')
    expect(screen.getByTestId('deck-count').textContent).toBe('2枚')

    // U — Browse remains open
    expect(screen.getByTestId('formal-deck-browser')).toBeTruthy()

    // V — the Browse Card menu (its own transient state) is cleared
    expect(screen.queryByTestId('formal-deck-browser-card-menu')).toBeNull()
  })

  it('S — taking a Card out never moves an existing Board Card', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const before = boxOf(screen.getByTestId('formal-board-card-card-01'))
    openBrowse()
    fireEvent.contextMenu(screen.getByTestId('formal-deck-browser-card-card-03'))
    fireEvent.click(screen.getByRole('menuitem', { name: '取り出す' }))
    expect(boxOf(screen.getByTestId('formal-board-card-card-01'))).toEqual(before)
  })

  it('T — the newly taken-out Card receives its own on-board slot placement', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openBrowse()
    fireEvent.contextMenu(screen.getByTestId('formal-deck-browser-card-card-03'))
    fireEvent.click(screen.getByRole('menuitem', { name: '取り出す' }))
    const newCardBox = boxOf(screen.getByTestId('formal-board-card-card-03'))
    const existingBox = boxOf(screen.getByTestId('formal-board-card-card-01'))
    expect(newCardBox).not.toEqual(existingBox)
    expect(Number.isNaN(newCardBox.left)).toBe(false)
    expect(Number.isNaN(newCardBox.top)).toBe(false)
  })

  it('X — taking out the very last Deck card empties the list but keeps Browse open', () => {
    const session = drawNTimes(createDemoSession(), 3) // deck: [card-04] only
    render(<ControlledFormal initialSession={session} />)
    openBrowse()
    fireEvent.contextMenu(screen.getByTestId('formal-deck-browser-card-card-04'))
    fireEvent.click(screen.getByRole('menuitem', { name: '取り出す' }))

    expect(screen.getByTestId('formal-deck-browser-empty')).toBeTruthy()
    expect(screen.getByTestId('formal-deck-browser')).toBeTruthy()
    expect(screen.getByTestId('formal-deck-browser-close')).toBeTruthy()
  })

  it('Y — no path (open, take out, or close) ever shuffles the Deck', () => {
    const session = drawNTimes(createDemoSession(), 1) // deck: [card-02, card-03, card-04]
    render(<ControlledFormal initialSession={session} />)
    openBrowse()
    fireEvent.contextMenu(screen.getByTestId('formal-deck-browser-card-card-03'))
    fireEvent.click(screen.getByRole('menuitem', { name: '取り出す' }))

    // the remaining cards' RELATIVE order is exactly preserved
    const remaining = screen.getAllByTestId(/^formal-deck-browser-card-/).map((c) => c.getAttribute('data-testid'))
    expect(remaining).toEqual(['formal-deck-browser-card-card-02', 'formal-deck-browser-card-card-04'])

    fireEvent.click(screen.getByTestId('formal-deck-browser-close'))
    expect(screen.getByTestId('deck-count').textContent).toBe('2枚')
  })
})

// --- §35 AE-AG: Esc priority, Close cleanup, Stage 8C regression ------------

describe('8D — Escape priority, Close cleanup, and placement regression', () => {
  it('AE — Escape priority: Browse menu, then enlarge, then Browse itself, one step per press', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openBrowse()
    fireEvent.doubleClick(screen.getByTestId('formal-deck-browser-card-card-02'))
    fireEvent.contextMenu(screen.getByTestId('formal-deck-browser-card-card-02'))
    expect(screen.getByTestId('formal-deck-browser-card-menu')).toBeTruthy()
    expect(screen.getByTestId('formal-deck-browser-enlarge')).toBeTruthy()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId('formal-deck-browser-card-menu')).toBeNull()
    expect(screen.getByTestId('formal-deck-browser-enlarge')).toBeTruthy()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId('formal-deck-browser-enlarge')).toBeNull()
    expect(screen.getByTestId('formal-deck-browser')).toBeTruthy()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId('formal-deck-browser')).toBeNull()
  })

  it('AF — the Close button clears selection/enlarge/menu transient state (verified via a fresh reopen)', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openBrowse()
    fireEvent.click(screen.getByTestId('formal-deck-browser-card-card-02'))
    fireEvent.click(screen.getByTestId('formal-deck-browser-close'))

    openBrowse()
    expect(screen.getByTestId('formal-deck-browser-card-card-02').className).not.toContain('selected')
    expect(screen.queryByTestId('formal-deck-browser-enlarge')).toBeNull()
  })

  it('AG — Stage 8C stable placement still holds after a Browse take-out (regression)', () => {
    const session = sessionWithThreeBoardCards() // board: 01,02,03; deck: [card-04]
    render(<ControlledFormal initialSession={session} />)
    const before = {
      p1: boxOf(screen.getByTestId('formal-board-card-card-01')),
      p2: boxOf(screen.getByTestId('formal-board-card-card-02')),
      p3: boxOf(screen.getByTestId('formal-board-card-card-03')),
    }

    openBrowse()
    fireEvent.contextMenu(screen.getByTestId('formal-deck-browser-card-card-04'))
    fireEvent.click(screen.getByRole('menuitem', { name: '取り出す' }))
    fireEvent.click(screen.getByTestId('formal-deck-browser-close'))

    // Flip an EXISTING card (a real MRU bump) — every position, including the
    // newly taken-out Card's, must stay exactly where it was.
    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    fireEvent.click(screen.getByRole('menuitem', { name: '表裏を切り替える' }))

    expect(boxOf(screen.getByTestId('formal-board-card-card-01'))).toEqual(before.p1)
    expect(boxOf(screen.getByTestId('formal-board-card-card-02'))).toEqual(before.p2)
    expect(boxOf(screen.getByTestId('formal-board-card-card-03'))).toEqual(before.p3)
  })
})

// --- §35 AB-AD: modal lock (FormalPlaySurface-level) ------------------------

describe('8D — modal lock: Draw / Deck drag-resize / Board Card context', () => {
  it('AB — Draw is disabled and inert while Browse is open', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openBrowse()
    const drawButton = screen.getByTestId('formal-draw-button') as HTMLButtonElement
    expect(drawButton.disabled).toBe(true)
    const before = screen.queryAllByTestId(/^formal-board-card-/).length
    fireEvent.click(drawButton)
    expect(screen.queryAllByTestId(/^formal-board-card-/)).toHaveLength(before)
  })

  it('AC — Deck drag/resize is inert while Browse is open', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openBrowse()
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 5, clientX: 400, clientY: 225 })
    expect(deckObject().className).not.toContain('selected')
  })

  it('AD — the (outer) Board Card context menu does not open while Browse is open', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openBrowse()
    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    expect(screen.queryByTestId('formal-card-context-menu')).toBeNull()
  })
})

// --- §35 Z/AA: App-level modal lock (Developer toggle / Import) -------------

const runtime = (...ids: string[]): Partial<CreatorRuntime> => {
  let i = 0
  return { createUuid: () => ids[i++]!, now: () => new Date('2026-09-16T00:00:00.000Z') }
}
function fakePlayableRuntime(): Partial<PlayableCardRuntime> {
  const realPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )
  return {
    renderCard: async () => ({ ok: true, blob: new Blob([realPng], { type: 'image/png' }) }),
    createAssetId: () => `s8d-asset-${(assetSeq += 1)}`,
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
let fixtureSeq = 0
async function makeCgnldFile(prefix: string, count: number): Promise<File> {
  const batch = fixtureSeq++
  const id = (n: number) => `8d8d0000-0000-4000-8000-${(batch * 100 + n).toString(16).padStart(12, '0')}`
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

describe('8D — App-level modal lock: Developer toggle / Import', () => {
  beforeAll(() => {
    HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:s8d-${Math.random().toString(16).slice(2)}`),
      revokeObjectURL: vi.fn(),
    })
  })

  it('Z — Ctrl+Shift+D does not switch to Developer Mode while Browse is open', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('BrowseZ', 2))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Imported .cgnld'))

    fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札を見る' }))
    fireEvent.click(screen.getByRole('button', { name: '見る' }))
    expect(screen.getByTestId('formal-deck-browser')).toBeTruthy()

    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true })

    expect(screen.queryByTestId('board')).toBeNull() // Developer surface never mounted
    expect(screen.getByTestId('formal-deck-browser')).toBeTruthy() // Browse still open
  })

  it('AA — Import cannot start while Browse is open (entry point itself is locked)', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('BrowseAA', 2))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Imported .cgnld'))

    fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札を見る' }))
    fireEvent.click(screen.getByRole('button', { name: '見る' }))

    const input = screen.getByLabelText('デッキを読み込む') as HTMLInputElement
    expect(input.disabled).toBe(true)

    const secondFile = await makeCgnldFile('BrowseAA2', 3)
    fireEvent.change(input, { target: { files: [secondFile] } })

    // the original 2-card Deck must be completely unaffected by the blocked attempt.
    expect(screen.getByTestId('formal-deck-browser-count').textContent).toBe('2枚')
  })
})

// --- Stage 8D B-1: Enlarge image containing block ---------------------------
//
// QA FAIL: the shared `.card-image` rule (used by BOTH Developer Mode and the
// Formal Board Card surface, and now also this Browse enlarge overlay) is
// `position: absolute; inset: 0; width/height: 100%`. `.formal-deck-browser-
// enlarge` had no `position`, so the image's containing block skipped past it
// to the `position: fixed` `.formal-deck-browser-enlarge-backdrop` and
// rendered at viewport scale — the exact same shape as the Stage 8B Board
// Card containment bug. Fix: a dedicated, explicitly-sized wrapper,
// `.formal-deck-browser-enlarge-image` (`position: relative`), between the
// panel and `RuntimeAssetImage`/fallback — the fallback (`<strong>`) branch is
// left outside the wrapper, unaffected.

describe('8D B-1 — Enlarge image containing block (CSS contract)', () => {
  it('B-1-A — the dedicated enlarge-image wrapper is a positioned containing block', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')
    const wrapperRule = css.match(/\.formal-deck-browser-enlarge-image\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(wrapperRule).toMatch(/position:\s*relative/)
  })
})

describe('8D B-1 — fallback (no-image) Card enlarge', () => {
  it('B-1-B — a fallback Card still enlarges unbroken, with no img rendered', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openBrowse()
    fireEvent.doubleClick(screen.getByTestId('formal-deck-browser-card-card-02'))
    const panel = screen.getByTestId('formal-deck-browser-enlarge')
    expect(within(panel).queryByRole('img')).toBeNull()
    expect(within(panel).getByRole('button', { name: '閉じる' })).toBeTruthy()
  })
})

describe('8D B-1 — Enlarge image containment (real image asset)', () => {
  beforeAll(() => {
    HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:s8d-b1-${Math.random().toString(16).slice(2)}`),
      revokeObjectURL: vi.fn(),
    })
  })

  it('B-1-C — an image-bearing Card enlarges with img.card-image contained inside the dedicated wrapper', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('B1Image', 2))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Imported .cgnld'))

    fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札を見る' }))
    fireEvent.click(screen.getByRole('button', { name: '見る' }))

    const cards = screen.getAllByTestId(/^formal-deck-browser-card-/)
    fireEvent.doubleClick(cards[0]!)

    const panel = screen.getByTestId('formal-deck-browser-enlarge')
    const img = await within(panel).findByRole('img')
    expect(img.className).toContain('card-image')

    const wrapper = img.closest('.formal-deck-browser-enlarge-image')
    expect(wrapper).not.toBeNull()
    expect(panel.contains(wrapper)).toBe(true)
    // the dedicated wrapper — not the fixed backdrop — must be the img's
    // positioned containing block, so the image can never escape the panel.
    expect(wrapper!.contains(img)).toBe(true)
  })

  it('B-1-D — Close remains usable while an image Card is enlarged', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('B1Close', 2))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Imported .cgnld'))

    fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札を見る' }))
    fireEvent.click(screen.getByRole('button', { name: '見る' }))

    const cards = screen.getAllByTestId(/^formal-deck-browser-card-/)
    fireEvent.doubleClick(cards[0]!)
    await within(screen.getByTestId('formal-deck-browser-enlarge')).findByRole('img')

    fireEvent.click(within(screen.getByTestId('formal-deck-browser-enlarge')).getByRole('button', { name: '閉じる' }))
    expect(screen.queryByTestId('formal-deck-browser-enlarge')).toBeNull()
    expect(screen.getByTestId('formal-deck-browser')).toBeTruthy()
  })
})
