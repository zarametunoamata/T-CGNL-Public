/** @vitest-environment jsdom */

import { useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { FormalPlaySurface, type FormalPlaySurfaceProps } from '../../src/ui/FormalPlaySurface'
import { applyOperation, type CoreOperation } from '../../src/core'
import { createDemoSession, reduceDemoSession, type DemoSessionState } from '../../src/ui/demoSession'
import { createDefaultFormalDeckView } from '../../src/ui/formalDeckView'
import { createDefaultFormalSettings } from '../../src/ui/formalSettings'
import { createDefaultFormalView } from '../../src/ui/formalView'

/**
 * Main Stage 8L — Final Polish. Scope: player-facing wording unification
 * (山札/N枚, キャンセル, 閉じる, Settings section headings), destructive-action
 * visual distinction (a `destructive` class hook on the two irreversible
 * Context Menu items and their Confirm buttons — the actual red styling
 * itself lives in App.css and is verified in real Chromium, not here), the
 * top-left menu/import-filename overlap fix, and the pre-existing selection/
 * disabled/cursor/hover CSS polish (verified in real Chromium — pure visual
 * values are not asserted in jsdom per this Stage's own request).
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
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn(() => `blob:8l-final-polish-${Math.random().toString(16).slice(2)}`),
    revokeObjectURL: vi.fn(),
  })
})
afterEach(() => {
  cleanup()
})

function noop(): void {
  // intentionally empty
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

function drawNTimes(session: DemoSessionState, n: number): DemoSessionState {
  let current = session
  for (let index = 0; index < n; index += 1) {
    const result = applyOperation(current.table, {
      type: 'drawTopCard',
      boardPosition: { x: 100 + index * 150, y: 100 + index * 80 },
    })
    if (!result.ok) throw new Error(result.error.code)
    current = { ...current, table: result.state }
  }
  return current
}
function sessionWithOneBoardCard(): DemoSessionState {
  return drawNTimes(createDemoSession(), 1)
}

function ControlledFormal(props: {
  readonly initialSession?: DemoSessionState
  readonly onRun?: (operation: CoreOperation) => void
}) {
  const [session, setSession] = useState<DemoSessionState>(props.initialSession ?? createDemoSession())

  function run(operation: CoreOperation): void {
    props.onRun?.(operation)
    setSession((current) => reduceDemoSession(current, operation))
  }

  return <FormalPlaySurface {...baseProps({ session, run })} />
}

function cardEl(id: string): HTMLElement {
  return screen.getByTestId(`formal-board-card-${id}`)
}
function menuButton(): HTMLElement {
  return screen.getByRole('button', { name: 'メニュー' })
}
function openCardMenu(id: string): void {
  fireEvent.contextMenu(cardEl(id))
}

describe('8L — Final Polish', () => {
  it('FP-1 — the Deck object is labelled 山札, not the English "Deck"', () => {
    render(<ControlledFormal />)
    expect(screen.getByLabelText('山札')).toBeTruthy()
    expect(screen.queryByLabelText('Deck')).toBeNull()
  })

  it('FP-2 — the Deck label shows "N枚", not "N cards"', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    expect(screen.getByTestId('deck-count').textContent).toBe('3枚')
    expect(screen.getByTestId('deck-count').textContent).not.toContain('cards')
  })

  it('FP-3 — the Deck Browse header and count also use 山札/N枚, and its Close button reads 閉じる', () => {
    render(<ControlledFormal />)
    fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札を見る' }))
    fireEvent.click(screen.getByRole('button', { name: '見る' }))
    const panel = screen.getByTestId('formal-deck-browser')
    expect(within(panel).getByText('山札')).toBeTruthy()
    expect(within(panel).getByTestId('formal-deck-browser-count').textContent).toBe('4枚')
    expect(within(panel).getByRole('button', { name: '閉じる' })).toBeTruthy()
  })

  it('FP-14 — Main Stage 8L Blocking B-1: the Deck context menu is also labelled 山札メニュー, not the leftover デッキメニュー', () => {
    render(<ControlledFormal />)
    fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
    expect(screen.getByRole('menu', { name: '山札メニュー' })).toBeTruthy()
    expect(screen.queryByRole('menu', { name: 'デッキメニュー' })).toBeNull()
  })

  it('FP-4 — View Lock shows a persistent Japanese label ("画面固定") in both states, not an emoji-only or English-mixed one', () => {
    render(<ControlledFormal />)
    const lockButton = screen.getByTestId('formal-view-lock-button')
    expect(lockButton.textContent).toContain('画面固定')
    expect(lockButton.getAttribute('aria-label')).toBe('画面固定')
    expect(lockButton.getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(lockButton)
    expect(lockButton.textContent).toContain('画面固定')
    expect(lockButton.getAttribute('aria-label')).toBe('画面固定')
    expect(lockButton.getAttribute('aria-pressed')).toBe('true')
  })

  it('FP-5 — Settings section headings are Japanese, not the previous English all-caps words', () => {
    render(<ControlledFormal />)
    fireEvent.click(menuButton())
    fireEvent.click(screen.getByTestId('formal-menu-settings'))
    const panel = screen.getByTestId('formal-settings')
    for (const heading of ['背景', '表面', 'カード裏面', '枠線', 'ドロー']) {
      expect(within(panel).getByText(heading)).toBeTruthy()
    }
    for (const stale of ['BACKGROUND', 'Background', 'FRONT', 'Front', 'CARD BACK', 'Card Back', 'BORDER', 'Border', 'DRAW', 'Draw']) {
      expect(within(panel).queryByText(stale)).toBeNull()
    }
    expect(within(panel).getByRole('button', { name: '閉じる' })).toBeTruthy()
  })

  it('FP-6 — Card Detail also closes via 閉じる', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.doubleClick(cardEl('card-01'))
    const panel = screen.getByTestId('formal-card-detail')
    expect(within(panel).getByRole('button', { name: '閉じる' })).toBeTruthy()
  })

  it('FP-7 — Main Stage 8L hands-on follow-up: the Board Card\'s "取り除く" Context Menu item uses the SAME plain style as every other Card menu item (destructive styling on Context Menu items was reverted — it now lives only on the Confirm button, see FP-9)', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openCardMenu('card-01')
    const removeItem = screen.getByRole('menuitem', { name: '取り除く' })
    expect(removeItem.className).toBe('formal-context-menu-item')
    for (const label of ['表裏を切り替える', '90°回転', '正位置に戻す', '山札の上へ戻す', '山札の下へ戻す']) {
      expect(screen.getByRole('menuitem', { name: label }).className).toBe('formal-context-menu-item')
    }
  })

  it('FP-8 — Main Stage 8L hands-on follow-up: the Deck\'s "盤面上のカードをすべて戻してシャッフル" Context Menu item also uses the same plain style as 山札を見る/シャッフル (destructive styling reverted here too, see FP-10)', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
    const returnAllItem = screen.getByRole('menuitem', { name: '盤面上のカードをすべて戻してシャッフル' })
    expect(returnAllItem.className).toBe('formal-context-menu-item')
    expect(screen.getByRole('menuitem', { name: '山札を見る' }).className).toBe('formal-context-menu-item')
    expect(screen.getByRole('menuitem', { name: 'シャッフル' }).className).toBe('formal-context-menu-item')
  })

  it('FP-9 — the Remove confirmation\'s destructive button carries the same class hook; Cancel does not', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openCardMenu('card-01')
    fireEvent.click(screen.getByRole('menuitem', { name: '取り除く' }))
    expect(screen.getByRole('button', { name: '取り除く' }).className).toContain('formal-confirm-destructive')
    expect(screen.getByRole('button', { name: 'キャンセル' }).className).not.toContain('formal-confirm-destructive')
  })

  it('FP-10 — the Return-All confirmation\'s destructive button carries the same class hook; Cancel does not', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
    fireEvent.click(screen.getByRole('menuitem', { name: '盤面上のカードをすべて戻してシャッフル' }))
    expect(screen.getByRole('button', { name: '戻してシャッフル' }).className).toContain('formal-confirm-destructive')
    expect(screen.getByRole('button', { name: 'キャンセル' }).className).not.toContain('formal-confirm-destructive')
  })

  it('FP-11 — Import Warning\'s Cancel button reads キャンセル, not 取消', () => {
    render(<FormalPlaySurface {...baseProps({ importConfirm: { warnings: [] } })} />)
    expect(screen.getByRole('button', { name: 'キャンセル' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '取消' })).toBeNull()
  })

  it('FP-12 — the top-left menu button and the import-filename status text are two distinct, independently reachable elements (pixel-overlap itself is a real-Chromium check, not a jsdom one)', () => {
    render(<FormalPlaySurface {...baseProps({ importFileName: 'deck.cgnld' })} />)
    const menu = menuButton()
    const fileName = screen.getByTestId('import-file-name')
    expect(menu).toBeTruthy()
    expect(fileName.textContent).toBe('deck.cgnld')
    expect(menu).not.toBe(fileName)
  })

  it('FP-13 — the rotation handle\'s hit area gains a "rotating" class hook only while an actual rotate drag is in progress (cursor-only; existing rotate gesture semantics untouched)', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.pointerDown(cardEl('card-01'), { button: 0, pointerId: 1, clientX: 400, clientY: 250 })
    fireEvent.pointerUp(cardEl('card-01'), { button: 0, pointerId: 1, clientX: 400, clientY: 250 })
    const zone = screen.getByTestId('formal-card-rotate-zone-card-01')
    expect(zone.className).not.toContain('rotating')

    fireEvent.pointerDown(screen.getByTestId('formal-card-rotate-handle-card-01'), {
      button: 0,
      pointerId: 2,
      clientX: 400,
      clientY: 250,
    })
    expect(screen.getByTestId('formal-card-rotate-zone-card-01').className).toContain('rotating')

    fireEvent.pointerUp(screen.getByTestId('formal-deck-loaded'), { pointerId: 2, clientX: 400, clientY: 250 })
    expect(screen.getByTestId('formal-card-rotate-zone-card-01').className).not.toContain('rotating')
  })
})
