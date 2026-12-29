/** @vitest-environment jsdom */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { useState } from 'react'
import { act, cleanup, createEvent, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyOperation, type CoreOperation, type InstanceId } from '../../src/core'
import { FormalPlaySurface } from '../../src/ui/FormalPlaySurface'
import { createDemoSession, reduceDemoSession, type DemoSessionState } from '../../src/ui/demoSession'
import { clampCardWidth, createDefaultFormalDeckView } from '../../src/ui/formalDeckView'
import { createDefaultFormalSettings } from '../../src/ui/formalSettings'
import { createDefaultFormalView } from '../../src/ui/formalView'

/**
 * Phase 4-A — Formal Play on touch devices. jsdom has no layout and applies no
 * stylesheet, so sizes and overflow are checked in a real browser; these tests
 * cover behaviour, the PC/touch split, and the few CSS rules it depends on.
 */

let boardSize = { width: 667, height: 375 }
let touch = true
let mediaListeners: Set<() => void>

beforeEach(() => {
  boardSize = { width: 667, height: 375 }
  touch = true
  mediaListeners = new Set()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ ...boardSize, left: 0, top: 0, right: boardSize.width, bottom: boardSize.height, x: 0, y: 0 }) as DOMRect,
  )
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return touch
    },
    addEventListener: (_: string, listener: () => void) => mediaListeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => mediaListeners.delete(listener),
  }))
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function sessionWithBoardCards(count: number): DemoSessionState {
  let session = createDemoSession()
  for (let index = 0; index < count; index += 1) {
    const result = applyOperation(session.table, {
      type: 'drawTopCard',
      boardPosition: { x: 200 + index * 300, y: 200 },
    })
    if (!result.ok) throw new Error(result.error.code)
    session = { ...session, table: result.state }
  }
  return session
}

let latest: DemoSessionState

function Harness({ initial }: { readonly initial: DemoSessionState }) {
  const [session, setSession] = useState(initial)
  const [deckView, setDeckView] = useState(createDefaultFormalDeckView())
  const [view, setView] = useState(createDefaultFormalView())
  const [slots, setSlots] = useState<Readonly<Record<string, number>>>({})
  const [stack, setStack] = useState<readonly InstanceId[]>([])
  const [settings, setSettings] = useState(createDefaultFormalSettings())
  return (
    <FormalPlaySurface
      session={session}
      run={(operation: CoreOperation) => {
        setSession((current) => {
          latest = reduceDemoSession(current, operation)
          return latest
        })
      }}
      deckLoaded
      deckView={deckView}
      onDeckViewChange={setDeckView}
      boardCardSlots={slots}
      onBoardCardSlotsChange={setSlots}
      drawSpawnStack={stack}
      onDrawSpawnStackChange={setStack}
      onDeckBrowserOpenChange={() => {}}
      settings={settings}
      onSettingsChange={setSettings}
      onSettingsOpenChange={() => {}}
      view={view}
      onViewChange={setView}
      onOpenCreator={() => {}}
      importPending={false}
      importFeedback={null}
      importFileName={null}
      importConfirm={null}
      onImportFile={() => {}}
      onImportContinue={() => {}}
      onImportCancel={() => {}}
    />
  )
}

function renderPlay(cardCount = 1): readonly string[] {
  latest = sessionWithBoardCards(cardCount)
  const ids = Object.keys(latest.table.boardCards)
  render(<Harness initial={latest} />)
  return ids
}

const card = (id: string): HTMLElement => screen.getByTestId(`formal-board-card-${id}`)
const layer = (): HTMLElement => screen.getByTestId('formal-deck-loaded')
const transform = (): string => screen.getByTestId('formal-view-transform').style.transform
const cardButton = (): HTMLButtonElement => screen.getByTestId('formal-touch-card-button')
const boardCard = (id: string) => latest.table.boardCards[id as InstanceId]
const deckCount = (): number => latest.table.deck?.instanceIds.length ?? 0
const cardName = (id: string): string => {
  const instance = latest.table.cardInstances[id as InstanceId]
  return latest.table.cardContents[instance.contentId].name
}

type Pointer = { readonly pointerId?: number; readonly isPrimary?: boolean; readonly pointerType?: string }
const at = (x: number, y: number, pointer: Pointer = {}) => ({
  pointerId: 1,
  pointerType: 'touch',
  isPrimary: true,
  button: 0,
  clientX: x,
  clientY: y,
  ...pointer,
})
function tapCard(id: string): void {
  fireEvent.pointerDown(card(id), at(130, 130))
  fireEvent.pointerUp(card(id), at(130, 130))
}
function choose(name: string): void {
  fireEvent.click(screen.getByRole('menuitem', { name }))
}
function openCardMenu(id: string): void {
  tapCard(id)
  fireEvent.click(cardButton())
}
function openDeckMenu(): void {
  fireEvent.click(screen.getByTestId('formal-touch-deck-button'))
}

describe('PC layout is unchanged', () => {
  it('renders no touch controls and keeps the pointer-anchored menus with their original items', () => {
    touch = false
    const [id] = renderPlay()
    expect(screen.getByTestId('formal-play').className).toBe('formal-play')
    expect(screen.queryByTestId('formal-touch-actions')).toBeNull()
    expect(screen.queryByTestId('formal-orientation-hint')).toBeNull()
    expect(screen.getByTestId('formal-view-controls')).toBeTruthy()

    fireEvent.contextMenu(card(id), { clientX: 100, clientY: 90 })
    const menu = screen.getByTestId('formal-card-context-menu')
    expect(menu.className).toBe('formal-context-menu')
    expect([menu.style.left, menu.style.top]).toEqual(['100px', '90px'])
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      '表裏を切り替える',
      '90°回転',
      '正位置に戻す',
      '山札の上へ戻す',
      '山札の下へ戻す',
      '取り除く',
    ])

    fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      '山札を見る',
      'シャッフル',
      '盤面上のカードをすべて戻してシャッフル',
    ])
  })

  it('leaves room for the whole Card menu above the bottom-right edge of the board', () => {
    touch = false
    const [id] = renderPlay()
    fireEvent.contextMenu(card(id), { clientX: 660, clientY: 370 })
    const menu = screen.getByTestId('formal-card-context-menu')
    // The real menu measures 180 x 230.
    expect(Number.parseFloat(menu.style.left)).toBeLessThanOrEqual(667 - 180)
    expect(Number.parseFloat(menu.style.top)).toBeLessThanOrEqual(375 - 230)
  })

  it('still starts a mouse Card move after 6px', () => {
    touch = false
    const [id] = renderPlay()
    const before = boardCard(id).position
    fireEvent.pointerDown(card(id), at(130, 130, { pointerType: 'mouse' }))
    fireEvent.pointerMove(card(id), at(137, 130, { pointerType: 'mouse' }))
    fireEvent.pointerUp(card(id), at(137, 130, { pointerType: 'mouse' }))
    expect(boardCard(id).position).not.toEqual(before)
  })
})

describe('Card menu by visible button', () => {
  it('needs a selected Card, then names it and offers every action plus close', () => {
    const [id] = renderPlay()
    expect(cardButton().disabled).toBe(true)
    openCardMenu(id)
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      '詳細を見る',
      '表裏を切り替える',
      '90°回転',
      '正位置に戻す',
      '山札の上へ戻す',
      '山札の下へ戻す',
      '取り除く',
    ])
    fireEvent.click(screen.getByTestId('formal-touch-menu-close'))
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('names a face-up Card but does not reveal a face-down one', () => {
    const [id] = renderPlay()
    openCardMenu(id)
    if (boardCard(id).face === 'front') choose('表裏を切り替える')
    else fireEvent.click(screen.getByTestId('formal-touch-menu-close'))
    fireEvent.click(cardButton())
    expect(screen.getByTestId('formal-touch-menu-title').textContent).toBe('裏向きのカード')
    choose('表裏を切り替える')
    fireEvent.click(cardButton())
    expect(screen.getByTestId('formal-touch-menu-title').textContent).toBe(cardName(id))
  })

  it('flips, rotates, resets and opens Card Detail', () => {
    const [id] = renderPlay()
    const face = boardCard(id).face
    openCardMenu(id)
    choose('表裏を切り替える')
    expect(boardCard(id).face).not.toBe(face)
    fireEvent.click(cardButton())
    choose('90°回転')
    expect(boardCard(id).rotation).toBe(90)
    fireEvent.click(cardButton())
    choose('正位置に戻す')
    expect([boardCard(id).face, boardCard(id).rotation]).toEqual(['front', 0])
    fireEvent.click(cardButton())
    choose('詳細を見る')
    expect(screen.getByTestId('formal-card-detail')).toBeTruthy()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it.each([
    ['山札の上へ戻す', 0],
    ['山札の下へ戻す', -1],
  ] as const)('%s returns the Card to that end of the deck', (name, index) => {
    const [id] = renderPlay()
    openCardMenu(id)
    choose(name)
    expect(latest.table.deck?.instanceIds.at(index)).toBe(id)
    expect(cardButton().disabled).toBe(true)
  })

  it('removes only after an explicit confirmation, which a stray tap beside it cannot dismiss', () => {
    const [id] = renderPlay()
    openCardMenu(id)
    choose('取り除く')
    const confirm = screen.getByTestId('formal-remove-confirm')
    fireEvent.pointerDown(confirm, at(3, 3))
    expect(screen.getByTestId('formal-remove-confirm')).toBeTruthy()
    expect(boardCard(id)).toBeTruthy()
    fireEvent.click(within(confirm).getByRole('button', { name: '取り除く' }))
    expect(boardCard(id)).toBeUndefined()
  })
})

describe('Deck menu by visible button', () => {
  it('draws, and shuffles without losing a Card', () => {
    renderPlay(0)
    const total = deckCount()
    openDeckMenu()
    expect(screen.getByTestId('formal-touch-menu-title').textContent).toBe(`山札（${total}枚）`)
    choose('1枚引く')
    expect(deckCount()).toBe(total - 1)
    const before = [...(latest.table.deck?.instanceIds ?? [])].sort()
    openDeckMenu()
    choose('シャッフル')
    expect([...(latest.table.deck?.instanceIds ?? [])].sort()).toEqual(before)
  })

  it('returns every Card and shuffles after confirmation', () => {
    renderPlay(2)
    openDeckMenu()
    choose('盤面上のカードをすべて戻してシャッフル')
    fireEvent.click(screen.getByRole('button', { name: '戻してシャッフル' }))
    expect(Object.keys(latest.table.boardCards)).toHaveLength(0)
  })

  it('browses, enlarges and takes a Card out with single taps only', () => {
    renderPlay(0)
    openDeckMenu()
    choose('山札を見る')
    fireEvent.click(screen.getByRole('button', { name: '見る' }))
    const actions = within(screen.getByTestId('formal-deck-browser-actions'))
    const enlarge = actions.getByRole<HTMLButtonElement>('button', { name: '拡大する' })
    const takeOut = actions.getByRole<HTMLButtonElement>('button', { name: '取り出す' })
    expect([enlarge.disabled, takeOut.disabled]).toEqual([true, true])

    const target = latest.table.deck!.instanceIds[2]
    fireEvent.click(screen.getByTestId(`formal-deck-browser-card-${target}`))
    fireEvent.click(enlarge)
    const enlarged = within(screen.getByTestId('formal-deck-browser-enlarge'))
    fireEvent.click(enlarged.getByRole('button', { name: '閉じる' }))
    fireEvent.click(takeOut)
    expect(boardCard(target)).toBeTruthy()
    expect(latest.table.deck!.instanceIds).not.toContain(target)
  })
})

describe('Touch gestures', () => {
  it('treats a wobble under 10px as a tap and moves the Card beyond it', () => {
    const [id] = renderPlay()
    const before = boardCard(id).position
    fireEvent.pointerDown(card(id), at(130, 130))
    fireEvent.pointerMove(card(id), at(138, 130))
    fireEvent.pointerUp(card(id), at(138, 130))
    expect(boardCard(id).position).toEqual(before)
    fireEvent.pointerDown(card(id), at(130, 130))
    fireEvent.pointerMove(card(id), at(230, 160))
    fireEvent.pointerUp(card(id), at(230, 160))
    expect(boardCard(id).position.x).toBeGreaterThan(before.x)
  })

  it('does not nudge the Deck on a wobbly tap', () => {
    renderPlay()
    const deck = screen.getByTestId('formal-deck-object')
    const left = deck.style.left
    fireEvent.pointerDown(deck, at(330, 190))
    fireEvent.pointerMove(deck, at(337, 190))
    expect(deck.style.left).toBe(left)
    fireEvent.pointerMove(deck, at(380, 190))
    expect(deck.style.left).not.toBe(left)
  })

  it('pans from empty board', () => {
    renderPlay()
    const before = transform()
    fireEvent.pointerDown(layer(), at(500, 300))
    fireEvent.pointerMove(layer(), at(440, 280))
    fireEvent.pointerUp(layer(), at(440, 280))
    expect(transform()).not.toBe(before)
  })

  it('ignores a second finger while a Card is being moved', () => {
    const [id, other] = renderPlay(2)
    const view = transform()
    const [before, otherBefore] = [boardCard(id).position, boardCard(other).position]
    const second = { pointerId: 2, isPrimary: false }
    fireEvent.pointerDown(card(id), at(130, 130))
    fireEvent.pointerMove(card(id), at(200, 150))
    fireEvent.pointerDown(card(other), at(300, 130, second))
    fireEvent.pointerMove(card(other), at(400, 200, second))
    fireEvent.pointerUp(card(other), at(400, 200, second))
    fireEvent.pointerDown(layer(), at(500, 300, second))
    fireEvent.pointerMove(layer(), at(400, 300, second))
    fireEvent.pointerUp(card(id), at(200, 150))
    expect(boardCard(id).position).not.toEqual(before)
    expect(boardCard(other).position).toEqual(otherBefore)
    expect(transform()).toBe(view)
  })

  it('a long press opens the same menu and drops the press behind it', () => {
    const [id] = renderPlay()
    const before = boardCard(id).position
    fireEvent.pointerDown(card(id), at(130, 130))
    fireEvent.contextMenu(card(id), { clientX: 130, clientY: 130 })
    expect(screen.getByTestId('formal-touch-menu-title')).toBeTruthy()
    fireEvent.pointerMove(card(id), at(230, 130))
    fireEvent.pointerUp(card(id), at(230, 130))
    expect(boardCard(id).position).toEqual(before)
    expect(screen.getByTestId('formal-touch-menu-title')).toBeTruthy()
  })

  it('suppresses the browser menu on empty board, on touch only', () => {
    renderPlay()
    expect(fireEvent.contextMenu(layer())).toBe(false)
    cleanup()
    touch = false
    renderPlay()
    expect(fireEvent.contextMenu(layer())).toBe(true)
  })

  it('closes the menu on a completed tap outside, not on the way down', () => {
    const [id] = renderPlay()
    openCardMenu(id)
    const backdrop = screen.getByTestId('formal-touch-menu-backdrop')
    fireEvent.pointerDown(backdrop, at(3, 3))
    expect(screen.queryByRole('menu')).toBeTruthy()
    fireEvent.click(backdrop)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(cardButton().disabled).toBe(false)
  })
})

describe('Rotating the device', () => {
  it('keeps Cards, selection, View and an open menu, and returns to the same placement', () => {
    const [id] = renderPlay(2)
    openCardMenu(id)
    choose('90°回転')
    fireEvent.pointerDown(layer(), at(500, 300))
    fireEvent.pointerMove(layer(), at(440, 280))
    fireEvent.pointerUp(layer(), at(440, 280))
    openCardMenu(id)
    const table = latest.table
    const landscape = { left: card(id).style.left, view: transform() }

    boardSize = { width: 375, height: 210.9375 }
    act(() => {
      window.dispatchEvent(new Event('resize'))
      mediaListeners.forEach((listener) => listener())
    })
    expect(latest.table).toBe(table)
    expect(card(id).dataset.selected).toBe('true')
    expect(card(id).dataset.rotation).toBe('90')
    expect(screen.getByTestId('formal-card-context-menu')).toBeTruthy()
    expect(Number.parseFloat(card(id).style.left) / 375).toBeCloseTo(Number.parseFloat(landscape.left) / 667, 2)

    boardSize = { width: 667, height: 375 }
    act(() => {
      window.dispatchEvent(new Event('resize'))
    })
    expect(card(id).style.left).toBe(landscape.left)
    expect(transform()).toBe(landscape.view)
  })
})

describe('View controls, Deck resize and styles', () => {
  it('folds the View panel away until asked for', () => {
    renderPlay()
    expect(screen.queryByTestId('formal-view-controls')).toBeNull()
    fireEvent.click(screen.getByTestId('formal-touch-view-toggle'))
    expect(screen.getByTestId('formal-view-controls')).toBeTruthy()
    fireEvent.click(screen.getByTestId('formal-view-lock-button'))
    fireEvent.click(screen.getByTestId('formal-touch-view-toggle'))
    fireEvent.click(screen.getByTestId('formal-touch-view-toggle'))
    expect(screen.getByTestId('formal-view-lock-button').getAttribute('aria-pressed')).toBe('true')
  })

  it('accepts a smaller minimum Deck width only when one is given', () => {
    expect(clampCardWidth(50, boardSize)).toBe(63)
    expect(clampCardWidth(50, boardSize, 40)).toBe(50)
  })

  it('keeps the CSS rules touch input and the PC/touch split depend on', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')
    expect(css).toMatch(/\.formal-deck-loaded \{[^}]*touch-action: none;/)
    expect(css).toMatch(/\.touch-layout \.formal-board \{\s*width: min\(100%, calc\(100dvh \* 16 \/ 9\)\);\s*\}/)
    expect(css).toMatch(/\.formal-touch-menu \{[^}]*max-height: calc\(100dvh - 16px\);/)
    expect(css).toMatch(/overscroll-behavior: none;/)
  })
})

/** M-01/M-02 regressions, plus the boundary cases asked for in L-03. */
const deck = (): HTMLElement => screen.getByTestId('formal-deck-object')
const deckBox = (): readonly string[] => [deck().style.left, deck().style.top, deck().style.width]
const drawButton = (): HTMLElement => screen.getByTestId('formal-draw-button')
const second = { pointerId: 2, isPrimary: false }
/** A real tap: unlike a bare `fireEvent.click`, it has a press and a non-zero `detail`. */
function tapWith(element: HTMLElement, pointer: Pointer = {}): void {
  fireEvent.pointerDown(element, at(20, 20, pointer))
  fireEvent.pointerUp(element, at(20, 20, pointer))
  fireEvent.click(element, { detail: 1 })
}
function setVisibility(state: DocumentVisibilityState): void {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)
  fireEvent(document, new Event('visibilitychange'))
}

const gestures = {
  'Deck move': {
    start: () => {
      fireEvent.pointerDown(deck(), at(330, 190))
      fireEvent.pointerMove(deck(), at(400, 230))
    },
    target: deck,
  },
  'Deck resize': {
    start: () => {
      fireEvent.pointerDown(screen.getByTestId('formal-deck-resize-handle'), at(360, 150))
      fireEvent.pointerMove(layer(), at(420, 150))
    },
    target: () => screen.getByTestId('formal-deck-resize-handle'),
  },
  'Card move': {
    start: () => {
      const element = card(Object.keys(latest.table.boardCards)[0])
      fireEvent.pointerDown(element, at(130, 130))
      fireEvent.pointerMove(element, at(230, 160))
    },
    target: () => card(Object.keys(latest.table.boardCards)[0]),
  },
  'Card rotation': {
    start: () => {
      const handle = screen.getByLabelText('カードを回転')
      fireEvent.pointerDown(handle, at(130, 90))
      fireEvent.pointerMove(handle, at(230, 130))
    },
    target: () => screen.getByLabelText('カードを回転'),
  },
  Pan: {
    start: () => {
      fireEvent.pointerDown(layer(), at(500, 300))
      fireEvent.pointerMove(layer(), at(440, 280))
    },
    target: layer,
  },
} as const
type GestureName = keyof typeof gestures
const gestureNames = Object.keys(gestures) as GestureName[]

const interruptions: Readonly<Record<string, (name: GestureName) => void>> = {
  rotation: () => fireEvent(window, new Event('resize')),
  'focus loss': () => fireEvent(window, new Event('blur')),
  'page hidden': () => setVisibility('hidden'),
  'lost capture': (name) => fireEvent.lostPointerCapture(gestures[name].target(), { pointerId: 1 }),
  'lost capture after the element is gone': () =>
    fireEvent(document, Object.assign(new Event('lostpointercapture'), { pointerId: 1 })),
  pointercancel: (name) => fireEvent.pointerCancel(gestures[name].target(), at(0, 0)),
}

/** Renders with both the Card and the Deck selected, so both handles exist. */
function renderReady(): string {
  const [id] = renderPlay()
  tapCard(id)
  fireEvent.pointerDown(deck(), at(330, 190))
  fireEvent.pointerUp(deck(), at(330, 190))
  return id
}
const snapshot = (id: string) => ({
  deck: deckBox(),
  position: boardCard(id).position,
  rotation: boardCard(id).rotation,
  left: card(id).style.left,
  surface: card(id).querySelector<HTMLElement>('.formal-board-card-surface')?.style.transform,
  view: transform(),
})

describe('M-01 — an interrupted gesture is released and rolled back', () => {
  describe.each(gestureNames)('%s', (name) => {
    it.each(Object.keys(interruptions))('by %s, after which normal input works', (interruption) => {
      const id = renderReady()
      const before = snapshot(id)
      gestures[name].start()
      expect(snapshot(id)).not.toEqual(before) // the gesture really was in progress
      interruptions[interruption](name)
      expect(snapshot(id)).toEqual(before)

      // The finger is still down: neither moving nor lifting it does anything.
      fireEvent.pointerMove(layer(), at(560, 60))
      fireEvent.pointerUp(layer(), at(560, 60))
      expect(snapshot(id)).toEqual(before)

      // The next ordinary operations all start.
      const next = { pointerId: 9 }
      fireEvent.pointerDown(deck(), at(330, 190, next))
      fireEvent.pointerMove(deck(), at(400, 190, next))
      fireEvent.pointerUp(deck(), at(400, 190, next))
      expect(deckBox()).not.toEqual(before.deck)
      fireEvent.pointerDown(card(id), at(130, 130, next))
      fireEvent.pointerMove(card(id), at(230, 160, next))
      fireEvent.pointerUp(card(id), at(230, 160, next))
      expect(boardCard(id).position).not.toEqual(before.position)
      const count = deckCount()
      tapWith(drawButton(), next)
      expect(deckCount()).toBe(count - 1)
    })
  })

  it('keeps the result of a gesture that ended normally when capture is then released', () => {
    const id = renderReady()
    const before = snapshot(id)
    gestures['Deck move'].start()
    fireEvent.pointerUp(deck(), at(400, 230))
    const moved = deckBox()
    fireEvent.lostPointerCapture(deck(), { pointerId: 1 })
    expect(moved).not.toEqual(before.deck)
    expect(deckBox()).toEqual(moved)
  })

  it('does not treat a hand-over of capture between elements, or another pointer losing it, as an interruption', () => {
    renderReady()
    HTMLElement.prototype.setPointerCapture = () => {}
    HTMLElement.prototype.hasPointerCapture = () => true
    try {
      const before = transform()
      gestures.Pan.start()
      fireEvent.lostPointerCapture(deck(), { pointerId: 1 })
      expect(transform()).not.toBe(before)
      fireEvent.lostPointerCapture(deck(), { pointerId: 7 })
      expect(transform()).not.toBe(before)
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'setPointerCapture')
      Reflect.deleteProperty(HTMLElement.prototype, 'hasPointerCapture')
    }
  })

  it('a rotation mid-move restores the Deck and fits it on the new board', () => {
    renderReady()
    const ratio = Number.parseFloat(deckBox()[0]) / 667
    gestures['Deck move'].start()
    boardSize = { width: 375, height: 210.9375 }
    fireEvent(window, new Event('resize'))
    expect(Number.parseFloat(deckBox()[0]) / 375).toBeCloseTo(ratio, 3)
  })
})

describe('M-02 — another finger cannot operate controls during a gesture', () => {
  it.each(gestureNames)('%s blocks draw, both menus, the View toggle and the main menu', (name) => {
    const id = renderReady()
    const count = deckCount()
    gestures[name].start()
    const during = snapshot(id)
    for (const control of [
      drawButton(),
      screen.getByTestId('formal-touch-deck-button'),
      cardButton(),
      screen.getByTestId('formal-touch-view-toggle'),
      screen.getByLabelText('メニュー'),
    ]) {
      tapWith(control, second)
    }
    expect(deckCount()).toBe(count)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.queryByTestId('formal-view-controls')).toBeNull()
    expect(snapshot(id)).toEqual(during) // the first gesture carries on

    fireEvent.pointerUp(gestures[name].target(), at(400, 230))
    tapWith(drawButton())
    expect(deckCount()).toBe(count - 1)
  })

  it('blocks View buttons and the zoom slider while a Card is moved', () => {
    const id = renderReady()
    tapWith(screen.getByTestId('formal-touch-view-toggle'))
    const slider = screen.getByTestId<HTMLInputElement>('formal-view-zoom-slider')
    const before = transform()
    gestures['Card move'].start()
    tapWith(screen.getByTestId('formal-view-zoom-in'), second)
    fireEvent.pointerDown(slider, at(20, 20, second))
    fireEvent.change(slider, { target: { value: '2' } })
    expect(transform()).toBe(before)
    fireEvent.pointerUp(card(id), at(230, 160))
    fireEvent.pointerUp(slider, at(20, 20, second))
    fireEvent.pointerDown(slider, at(20, 20))
    fireEvent.change(slider, { target: { value: '2' } })
    expect(transform()).not.toBe(before)
  })

  it('a press that landed during the gesture stays inert even if it lifts afterwards', () => {
    const id = renderReady()
    const count = deckCount()
    gestures['Card move'].start()
    fireEvent.pointerDown(drawButton(), at(20, 20, second))
    fireEvent.pointerUp(card(id), at(230, 160))
    fireEvent.click(drawButton(), { detail: 1 })
    expect(deckCount()).toBe(count)
    tapWith(drawButton())
    expect(deckCount()).toBe(count - 1)
  })

  it('a button already held when the gesture starts does not fire during it', () => {
    renderReady()
    const count = deckCount()
    fireEvent.pointerDown(drawButton(), at(20, 20))
    fireEvent.pointerDown(deck(), at(330, 190, second))
    fireEvent.pointerMove(deck(), at(400, 230, second))
    fireEvent.click(drawButton(), { detail: 1 })
    expect(deckCount()).toBe(count)
  })

  it('a second finger double-tapping the Deck does not draw', () => {
    renderReady()
    const count = deckCount()
    gestures['Card move'].start()
    fireEvent.pointerDown(deck(), at(330, 190, second))
    fireEvent.doubleClick(deck(), { detail: 2 })
    expect(deckCount()).toBe(count)
  })
})

/** `pointerId` as current browsers put it on a click; without one, a browser whose click is still a plain MouseEvent. */
function clickFrom(element: HTMLElement, pointerId?: number): void {
  const event = createEvent.click(element, { detail: 1 })
  if (pointerId !== undefined) Object.defineProperty(event, 'pointerId', { value: pointerId })
  fireEvent(element, event)
}
const third = { pointerId: 3 }

describe('M-02 — a blocked press is remembered until its own click', () => {
  /** Finger 2 presses and lifts on Draw while finger 1 moves a Card; its click has not arrived yet. */
  function blockedTapWithLateClick(): number {
    const id = renderReady()
    const count = deckCount()
    gestures['Card move'].start()
    fireEvent.pointerDown(drawButton(), at(20, 20, second))
    fireEvent.pointerUp(drawButton(), at(20, 20, second))
    fireEvent.pointerUp(card(id), at(230, 160))
    return count
  }

  describe.each([
    ['with pointerId on clicks', true],
    ['without pointerId on clicks', false],
  ])('%s', (_, hasId) => {
    const click = (pointerId: number): void => clickFrom(drawButton(), hasId ? pointerId : undefined)

    it.each([
      ['before the new finger lifts', false],
      ['after the new finger lifts', true],
    ])('a late click arriving %s does not draw; the new tap draws once', (__, liftedFirst) => {
      const count = blockedTapWithLateClick()
      fireEvent.pointerDown(drawButton(), at(20, 20, third))
      if (liftedFirst) fireEvent.pointerUp(drawButton(), at(20, 20, third))
      click(2)
      expect(deckCount()).toBe(count)
      if (!liftedFirst) fireEvent.pointerUp(drawButton(), at(20, 20, third))
      click(3)
      expect(deckCount()).toBe(count - 1)
    })

    it('several blocked taps are all swallowed and later taps all count', () => {
      const id = renderReady()
      const count = deckCount()
      gestures['Card move'].start()
      for (const pointerId of [2, 3]) {
        fireEvent.pointerDown(drawButton(), at(20, 20, { pointerId, isPrimary: false }))
        fireEvent.pointerUp(drawButton(), at(20, 20, { pointerId, isPrimary: false }))
      }
      fireEvent.pointerUp(card(id), at(230, 160))
      click(2)
      click(3)
      expect(deckCount()).toBe(count)
      for (const pointerId of [4, 5, 6]) {
        fireEvent.pointerDown(drawButton(), at(20, 20, { pointerId }))
        fireEvent.pointerUp(drawButton(), at(20, 20, { pointerId }))
        click(pointerId)
      }
      expect(deckCount()).toBe(count - 3)
    })

    it('a press held since before the gesture and lifted during it stays inert when its click is late', () => {
      renderReady()
      const count = deckCount()
      fireEvent.pointerDown(drawButton(), at(20, 20))
      fireEvent.pointerDown(deck(), at(330, 190, second))
      fireEvent.pointerMove(deck(), at(400, 230, second))
      fireEvent.pointerUp(drawButton(), at(20, 20))
      fireEvent.pointerUp(deck(), at(400, 230, second))
      click(1)
      expect(deckCount()).toBe(count)
    })

    it('rapid taps each draw one, also when a click trails the next press', () => {
      renderReady()
      const count = deckCount()
      fireEvent.pointerDown(drawButton(), at(20, 20, { pointerId: 4 }))
      fireEvent.pointerUp(drawButton(), at(20, 20, { pointerId: 4 }))
      fireEvent.pointerDown(drawButton(), at(20, 20, { pointerId: 5 }))
      click(4)
      fireEvent.pointerUp(drawButton(), at(20, 20, { pointerId: 5 }))
      click(5)
      expect(deckCount()).toBe(count - 2)
    })

    it('consecutive mouse clicks, which share one pointerId, each draw one', () => {
      renderReady()
      const count = deckCount()
      for (let i = 0; i < 3; i += 1) {
        fireEvent.pointerDown(drawButton(), at(20, 20, { pointerType: 'mouse' }))
        fireEvent.pointerUp(drawButton(), at(20, 20, { pointerType: 'mouse' }))
        click(1)
      }
      expect(deckCount()).toBe(count - 3)
    })
  })

  it('a blocked tap whose click never comes does not cost the next tap', () => {
    const count = blockedTapWithLateClick()
    fireEvent.pointerDown(drawButton(), at(20, 20, third))
    fireEvent.pointerUp(drawButton(), at(20, 20, third))
    clickFrom(drawButton(), 3)
    expect(deckCount()).toBe(count - 1)
  })

  it('without pointerId, that holds once the late-click window has passed', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(10_000)
    const count = blockedTapWithLateClick()
    now.mockReturnValue(10_600)
    fireEvent.pointerDown(drawButton(), at(20, 20, third))
    fireEvent.pointerUp(drawButton(), at(20, 20, third))
    clickFrom(drawButton())
    expect(deckCount()).toBe(count - 1)
  })

  it('keyboard activation works right after a blocked tap', () => {
    const count = blockedTapWithLateClick()
    fireEvent.click(drawButton(), { detail: 0 })
    expect(deckCount()).toBe(count - 1)
  })

  it('a double-tap on the Deck needs two unblocked taps', () => {
    const id = renderReady()
    const count = deckCount()
    const tapDeck = (pointer: Pointer): void => {
      fireEvent.pointerDown(deck(), at(330, 190, pointer))
      fireEvent.pointerUp(deck(), at(330, 190, pointer))
      clickFrom(deck(), pointer.pointerId)
    }
    gestures['Card move'].start()
    tapDeck(second)
    fireEvent.pointerUp(card(id), at(230, 160))
    tapDeck({ pointerId: 3 })
    fireEvent.doubleClick(deck(), { detail: 2 })
    expect(deckCount()).toBe(count)
    tapDeck({ pointerId: 4 })
    fireEvent.doubleClick(deck(), { detail: 2 })
    expect(deckCount()).toBe(count - 1)
  })
})

describe('M-02 — a zoom slider pressed during a gesture stays inert until released', () => {
  function pressSliderDuringCardMove(): { readonly slider: HTMLInputElement; readonly before: string } {
    const id = renderReady()
    tapWith(screen.getByTestId('formal-touch-view-toggle'))
    const slider = screen.getByTestId<HTMLInputElement>('formal-view-zoom-slider')
    const before = transform()
    gestures['Card move'].start()
    fireEvent.pointerDown(slider, at(20, 20, second))
    fireEvent.pointerUp(card(id), at(230, 160))
    return { slider, before }
  }
  const slide = (slider: HTMLInputElement, value: string): void => {
    fireEvent.change(slider, { target: { value } })
  }

  it.each(['pointerUp', 'pointerCancel'] as const)('held past the end of the Card move, then %s', (end) => {
    const { slider, before } = pressSliderDuringCardMove()
    slide(slider, '2')
    slide(slider, '1.5')
    expect(transform()).toBe(before)
    fireEvent[end](slider, at(20, 20, second))
    slide(slider, '2') // the browser's trailing input for that same tap
    expect(transform()).toBe(before)
    fireEvent.pointerDown(slider, at(20, 20, third))
    slide(slider, '2')
    expect(transform()).not.toBe(before)
  })

  it('recovers for the keyboard after release, without another press', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(10_000)
    const { slider, before } = pressSliderDuringCardMove()
    now.mockReturnValue(20_000)
    slide(slider, '2')
    expect(transform()).toBe(before) // still held, however long
    fireEvent.pointerUp(slider, at(20, 20, second))
    now.mockReturnValue(20_600)
    slide(slider, '2')
    expect(transform()).not.toBe(before)
  })

  it('does not stop other controls once the Card move has ended', () => {
    const { before } = pressSliderDuringCardMove()
    tapWith(screen.getByTestId('formal-view-zoom-in'), third)
    expect(transform()).not.toBe(before)
  })

  it('mouse drags of the slider keep working', () => {
    renderReady()
    tapWith(screen.getByTestId('formal-touch-view-toggle'))
    const slider = screen.getByTestId<HTMLInputElement>('formal-view-zoom-slider')
    for (const value of ['2', '1.5']) {
      const before = transform()
      fireEvent.pointerDown(slider, at(20, 20, { pointerType: 'mouse' }))
      slide(slider, value)
      fireEvent.pointerUp(slider, at(20, 20, { pointerType: 'mouse' }))
      expect(transform()).not.toBe(before)
    }
  })
})

describe('L-03 — boundaries', () => {
  it.each([
    ['touch', 9.9, false],
    ['touch', 10, true],
    ['mouse', 5.9, false],
    ['mouse', 6, true],
  ] as const)('a %s Card press travelling %spx moves it: %s', (pointerType, distance, moves) => {
    const [id] = renderPlay()
    const before = boardCard(id).position
    fireEvent.pointerDown(card(id), at(130, 130, { pointerType }))
    fireEvent.pointerMove(card(id), at(130 + distance, 130, { pointerType }))
    fireEvent.pointerUp(card(id), at(130 + distance, 130, { pointerType }))
    expect(boardCard(id).position.x !== before.x).toBe(moves)
  })

  it.each([
    ['touch', 9.9, false],
    ['touch', 10, true],
    ['mouse', 1, true],
  ] as const)('a %s Deck press travelling %spx moves it: %s', (pointerType, distance, moves) => {
    renderPlay()
    const before = deckBox()
    fireEvent.pointerDown(deck(), at(330, 190, { pointerType }))
    fireEvent.pointerMove(deck(), at(330 + distance, 190, { pointerType }))
    expect(deckBox()[0] !== before[0]).toBe(moves)
  })

  it.each([
    ['touch', 9.9, false],
    ['touch', 10, true],
    ['mouse', 3.9, false],
    ['mouse', 4, true],
  ] as const)('a %s press on empty board travelling %spx pans: %s', (pointerType, distance, pans) => {
    renderPlay()
    const before = transform()
    fireEvent.pointerDown(layer(), at(500, 300, { pointerType }))
    fireEvent.pointerMove(layer(), at(500 + distance, 300, { pointerType }))
    expect(transform() !== before).toBe(pans)
  })

  it('measures the distance diagonally', () => {
    renderPlay()
    const before = transform()
    fireEvent.pointerDown(layer(), at(500, 300))
    fireEvent.pointerMove(layer(), at(507, 307)) // 9.899...
    expect(transform()).toBe(before)
    fireEvent.pointerMove(layer(), at(508, 306)) // exactly 10
    expect(transform()).not.toBe(before)
  })

  it('switching between the touch and PC layouts keeps the game, selection and an open menu', () => {
    const [id] = renderPlay()
    openCardMenu(id)
    const table = latest.table
    const switchTo = (next: boolean) =>
      act(() => {
        touch = next
        mediaListeners.forEach((listener) => listener())
      })
    switchTo(false)
    expect(screen.queryByTestId('formal-touch-actions')).toBeNull()
    expect(screen.getByTestId('formal-card-context-menu').className).toBe('formal-context-menu')
    switchTo(true)
    expect(screen.getByTestId('formal-touch-menu-title')).toBeTruthy()
    expect(latest.table).toBe(table)
    expect(card(id).dataset.selected).toBe('true')
  })

  it('repeated rotations do not drift Cards or the Deck', () => {
    const [id] = renderPlay()
    const before = [card(id).style.left, card(id).style.top, ...deckBox()]
    for (let turn = 0; turn < 10; turn += 1) {
      boardSize = turn % 2 === 0 ? { width: 375, height: 210.9375 } : { width: 667, height: 375 }
      fireEvent(window, new Event('resize'))
    }
    expect([card(id).style.left, card(id).style.top, ...deckBox()]).toEqual(before)
  })
})

describe('Long press opens the existing menu', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  const wait = (ms: number): void => act(() => void vi.advanceTimersByTime(ms))
  const menu = (): HTMLElement | null => screen.queryByRole('menu')

  /** The two things that can be long-pressed, each with the menu its visible button opens. */
  const targets = {
    Card: { element: (id: string) => card(id), x: 130, y: 130, label: 'カードメニュー', button: cardButton },
    Deck: {
      element: () => deck(),
      x: 330,
      y: 190,
      label: '山札メニュー',
      button: () => screen.getByTestId('formal-touch-deck-button'),
    },
  } as const
  const names = Object.keys(targets) as (keyof typeof targets)[]

  describe.each(names)('%s', (name) => {
    const { element, x, y, label, button } = targets[name]
    const down = (id: string, pointer: Pointer = {}) => fireEvent.pointerDown(element(id), at(x, y, pointer))
    const move = (id: string, dx: number) => fireEvent.pointerMove(element(id), at(x + dx, y))
    const up = (id: string, dx = 0) => fireEvent.pointerUp(element(id), at(x + dx, y))

    it('opens after 500ms, not before, with the same items as the visible button', () => {
      const id = renderReady()
      const before = snapshot(id)
      const count = deckCount()
      down(id)
      wait(499)
      expect(menu()).toBeNull()
      wait(1)
      expect(menu()?.getAttribute('aria-label')).toBe(label)
      const items = screen.getAllByRole('menuitem').map((item) => item.textContent)
      move(id, 200)
      up(id, 200)
      expect(menu()).toBeTruthy()
      expect(snapshot(id)).toEqual(before)
      expect(deckCount()).toBe(count)

      wait(1000)
      tapWith(screen.getByTestId('formal-touch-menu-close'), { pointerId: 5 })
      expect(menu()).toBeNull()
      tapWith(button(), { pointerId: 6 })
      expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(items)
    })

    it('a tap opens nothing, however long afterwards', () => {
      const id = renderReady()
      down(id)
      wait(300)
      up(id)
      wait(2000)
      expect(menu()).toBeNull()
    })

    it('a drag still moves it and never opens the menu, even when held still afterwards', () => {
      const id = renderReady()
      const before = snapshot(id)
      down(id)
      wait(300)
      move(id, 100)
      wait(2000)
      expect(menu()).toBeNull()
      up(id, 100)
      wait(2000)
      expect(menu()).toBeNull()
      expect(snapshot(id)).not.toEqual(before)
    })

    it('tolerates a wobble under 10px', () => {
      const id = renderReady()
      down(id)
      move(id, 9)
      wait(500)
      expect(menu()).toBeTruthy()
    })

    it.each(Object.keys(interruptions))('is dropped by %s', (interruption) => {
      const id = renderReady()
      down(id)
      wait(300)
      if (interruption === 'pointercancel') fireEvent.pointerCancel(element(id), at(x, y))
      else if (interruption === 'lost capture') fireEvent.lostPointerCapture(element(id), { pointerId: 1 })
      else interruptions[interruption]('Card move')
      wait(2000)
      expect(menu()).toBeNull()
    })

    it('is dropped by a second finger, and the first can still drag', () => {
      const id = renderReady()
      const before = snapshot(id)
      down(id)
      wait(300)
      fireEvent.pointerDown(layer(), at(500, 300, second))
      wait(2000)
      expect(menu()).toBeNull()
      // Nor through the browser's own long press.
      expect(fireEvent.contextMenu(element(id))).toBe(false)
      expect(menu()).toBeNull()
      fireEvent.pointerUp(layer(), at(500, 300, second))
      move(id, 100)
      up(id, 100)
      expect(snapshot(id)).not.toEqual(before)
    })

    it('does not start from a finger that joins another one, but works again once all are up', () => {
      const id = renderReady()
      fireEvent.pointerDown(drawButton(), at(20, 20))
      down(id, second)
      wait(2000)
      expect(menu()).toBeNull()
      fireEvent.pointerUp(element(id), at(x, y, second))
      fireEvent.pointerUp(drawButton(), at(20, 20))
      down(id, third)
      wait(500)
      expect(menu()).toBeTruthy()
    })

    it.each([
      ['with pointerId on clicks', true],
      ['without pointerId on clicks', false],
    ])('lifting the finger presses nothing in the menu; the next tap does (%s)', (_, hasId) => {
      const id = renderReady()
      const before = snapshot(id)
      const count = deckCount()
      down(id)
      wait(500)
      up(id)
      for (const under of [
        screen.getAllByRole('menuitem')[0],
        screen.getByTestId('formal-touch-menu-close'),
        screen.getByTestId('formal-touch-menu-backdrop'),
      ]) {
        clickFrom(under, hasId ? 1 : undefined)
      }
      fireEvent.doubleClick(element(id), { detail: 2 })
      expect(menu()).toBeTruthy()
      expect(snapshot(id)).toEqual(before)
      expect(deckCount()).toBe(count)

      // Straight away, without waiting for the late-click window.
      const close = screen.getByTestId('formal-touch-menu-close')
      fireEvent.pointerDown(close, at(20, 20, third))
      fireEvent.pointerUp(close, at(20, 20, third))
      clickFrom(close, hasId ? 3 : undefined)
      expect(menu()).toBeNull()
    })

    it('opens one menu when the browser reports the long press too, in either order', () => {
      const id = renderReady()
      down(id)
      wait(400)
      fireEvent.contextMenu(element(id))
      wait(2000)
      expect(screen.getAllByRole('menu')).toHaveLength(1)
      up(id)
      tapWith(screen.getByTestId('formal-touch-menu-close'), third)
      wait(2000)
      expect(menu()).toBeNull()
      down(id, { pointerId: 4 })
      wait(500)
      fireEvent.contextMenu(element(id))
      expect(screen.getAllByRole('menu')).toHaveLength(1)
    })

    describe.each([
      ['early in the press', 40],
      ['just before the menu would open', 460],
    ])('the page stalls %s', (_, heldFor) => {
      /** The clock jumps, and the overdue timer runs before the input that piled up meanwhile. */
      function stall(): void {
        wait(heldFor)
        const now = performance.now.bind(performance)
        vi.spyOn(performance, 'now').mockImplementation(() => now() + 700)
        act(() => void vi.advanceTimersToNextTimer())
      }

      it('a quick tap stays a tap', () => {
        const id = renderReady()
        const before = snapshot(id)
        down(id)
        stall()
        up(id)
        wait(2000)
        expect(menu()).toBeNull()
        expect(snapshot(id)).toEqual(before)
      })

      it('a drag stays a drag', () => {
        const id = renderReady()
        const before = snapshot(id)
        down(id)
        stall()
        move(id, 100)
        wait(2000)
        expect(menu()).toBeNull()
        up(id, 100)
        expect(snapshot(id)).not.toEqual(before)
      })

      it('a finger that is still resting there gets its menu', () => {
        const id = renderReady()
        down(id)
        stall()
        expect(menu()).toBeNull()
        wait(500)
        expect(menu()).toBeTruthy()
      })
    })

    it('still opens on a phone whose timers always run late', () => {
      const id = renderReady()
      const now = performance.now.bind(performance)
      let late = 0
      vi.spyOn(performance, 'now').mockImplementation(() => now() + late)
      down(id)
      // Every timer runs 150ms after it was due.
      for (let i = 0; i < 2; i += 1) {
        late += 150
        act(() => void vi.advanceTimersToNextTimer())
      }
      expect(menu()).toBeTruthy()
    })

    it('never happens for a mouse, nor on the PC layout', () => {
      const id = renderReady()
      down(id, { pointerType: 'mouse' })
      wait(2000)
      expect(menu()).toBeNull()
      up(id)
      cleanup()
      touch = false
      const [pcId] = renderPlay()
      for (const pointerType of ['mouse', 'touch']) {
        down(pcId, { pointerType })
        wait(2000)
        expect(menu()).toBeNull()
        up(pcId)
      }
    })
  })

  it('does not start on the rotation or resize handle, or on empty board', () => {
    renderReady()
    for (const name of ['Card rotation', 'Deck resize', 'Pan'] as const) {
      const target = gestures[name].target()
      fireEvent.pointerDown(target, at(500, 300))
      wait(2000)
      expect(menu()).toBeNull()
      fireEvent.pointerUp(target, at(500, 300))
    }
  })

  it('does not open for a Card that has just left the board', () => {
    const id = renderReady()
    fireEvent.pointerDown(card(id), at(130, 130))
    fireEvent.click(cardButton())
    choose('山札の上へ戻す')
    wait(2000)
    expect(menu()).toBeNull()
    expect(boardCard(id)).toBeUndefined()
  })
})
