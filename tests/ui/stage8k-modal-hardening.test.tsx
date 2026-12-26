/** @vitest-environment jsdom */

import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { FormalPlaySurface, type FormalPlaySurfaceProps } from '../../src/ui/FormalPlaySurface'
import {
  applyOperation,
  asContentId,
  asInstanceId,
  createInitialTableState,
  type CoreOperation,
} from '../../src/core'
import { createDemoSession, reduceDemoSession, type DemoSessionState } from '../../src/ui/demoSession'
import { createDefaultFormalDeckView } from '../../src/ui/formalDeckView'
import { createDefaultFormalSettings } from '../../src/ui/formalSettings'
import { createDefaultFormalView } from '../../src/ui/formalView'
import type { ImportConfirmState } from '../../src/ui/ImportWarningConfirm'

/**
 * Main Stage 8K — Modal Hardening. Scope: (1) an `openSettings` guard gap
 * (Settings could be opened mid-Import and survive the session replacement
 * that followed — neither `importPending` nor `importConfirm` was checked,
 * and the baseline-key reconciliation never reset `settingsOpen`), (2)
 * `role`/`aria-modal` on Import Warning Confirm (the one dialog missing
 * both), and (3) a shared open/close focus lifecycle for every Formal modal
 * (move focus in on open, restore it on close) plus a minimal Tab/Shift+Tab
 * trap and Enter-suppression for the two DESTRUCTIVE confirmations only
 * (`returnAllConfirm`/`removeConfirm`) — never `browseConfirm`, Deck Browse,
 * Settings, or Card Detail. No generic modal framework, no backdrop-click
 * behavior change (still never implemented anywhere), no Escape change.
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
    createObjectURL: vi.fn(() => `blob:8k-modal-hardening-${Math.random().toString(16).slice(2)}`),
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

/** MK-5 — a genuinely different `registeredDeckBaseline` (a fresh `registerDeck`, never just a mutated table), so the baseline-key reconciliation actually fires, matching what a real Import/session replacement produces. */
function sessionWithFreshBaseline(): DemoSessionState {
  const ids = [asInstanceId('fresh-01'), asInstanceId('fresh-02')]
  const result = applyOperation(createInitialTableState(), {
    type: 'registerDeck',
    cardContents: ids.map((id) => ({ contentId: asContentId(`${String(id)}-content`), name: String(id), notes: [] })),
    cardInstances: ids.map((id) => ({ instanceId: id, contentId: asContentId(`${String(id)}-content`) })),
    initialOrder: ids,
    deckPosition: { x: 0, y: 0 },
    cardSize: { width: 112, height: 156 },
  })
  if (!result.ok) throw new Error(result.error.code)
  return { table: result.state, status: { kind: 'idle', message: '' }, runtimeAssets: Object.freeze(Object.create(null)) }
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
function drawButton(): HTMLElement {
  return screen.getByTestId('formal-draw-button')
}
function menuButton(): HTMLElement {
  return screen.getByRole('button', { name: 'メニュー' })
}
function openCardMenu(id: string): void {
  fireEvent.contextMenu(cardEl(id))
}
function clickRemoveMenuItem(): void {
  fireEvent.click(screen.getByRole('menuitem', { name: '取り除く' }))
}
function openSettingsViaMenu(): void {
  fireEvent.click(menuButton())
  fireEvent.click(screen.getByTestId('formal-menu-settings'))
}
function openBrowseViaMenu(): void {
  fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
  fireEvent.click(screen.getByRole('menuitem', { name: '山札を見る' }))
  fireEvent.click(screen.getByRole('button', { name: '見る' }))
}
function openReturnAllConfirm(): void {
  fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
  fireEvent.click(screen.getByRole('menuitem', { name: '盤面上のカードをすべて戻してシャッフル' }))
}

describe('8K — Modal Hardening', () => {
  it('MK-1 — Import Warning Confirm has role="dialog"', () => {
    render(<FormalPlaySurface {...baseProps({ importConfirm: { warnings: [] } })} />)
    expect(screen.getByTestId('import-warning-confirm').getAttribute('role')).toBe('dialog')
  })

  it('MK-2 — Import Warning Confirm has aria-modal="true"', () => {
    render(<FormalPlaySurface {...baseProps({ importConfirm: { warnings: [] } })} />)
    expect(screen.getByTestId('import-warning-confirm').getAttribute('aria-modal')).toBe('true')
  })

  it('MK-3 — Settings cannot be opened while importPending', () => {
    render(<FormalPlaySurface {...baseProps({ importPending: true })} />)
    fireEvent.click(menuButton())
    expect((screen.getByTestId('formal-menu-settings') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByTestId('formal-settings')).toBeNull()
  })

  it('MK-4 — Settings cannot be opened while an Import warning confirmation is pending', () => {
    const importConfirm: ImportConfirmState = { warnings: [] }
    render(<FormalPlaySurface {...baseProps({ importConfirm })} />)
    fireEvent.click(menuButton())
    expect((screen.getByTestId('formal-menu-settings') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByTestId('formal-settings')).toBeNull()
  })

  it('MK-5 — a session replacement (fresh registeredDeckBaseline) closes Settings if it was already open', () => {
    const { rerender } = render(<FormalPlaySurface {...baseProps({ session: sessionWithOneBoardCard() })} />)
    openSettingsViaMenu()
    expect(screen.getByTestId('formal-settings')).toBeTruthy()
    rerender(<FormalPlaySurface {...baseProps({ session: sessionWithFreshBaseline() })} />)
    expect(screen.queryByTestId('formal-settings')).toBeNull()
  })

  it('MK-6 — opening the Remove confirmation moves focus to Cancel, never the destructive button', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openCardMenu('card-01')
    clickRemoveMenuItem()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'キャンセル' }))
  })

  it('MK-7 — opening the Return-All confirmation moves focus to Cancel', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openReturnAllConfirm()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'キャンセル' }))
  })

  it('MK-8 — Tab from the destructive button wraps back to Cancel inside the Remove confirmation (never escapes to the background)', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openCardMenu('card-01')
    clickRemoveMenuItem()
    const cancelBtn = screen.getByRole('button', { name: 'キャンセル' })
    const confirmBtn = screen.getByRole('button', { name: '取り除く' })
    confirmBtn.focus()
    fireEvent.keyDown(confirmBtn, { key: 'Tab' })
    expect(document.activeElement).toBe(cancelBtn)
  })

  it('MK-9 — Shift+Tab from Cancel wraps to the destructive button inside the Remove confirmation (never escapes to the background)', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openCardMenu('card-01')
    clickRemoveMenuItem()
    const cancelBtn = screen.getByRole('button', { name: 'キャンセル' })
    const confirmBtn = screen.getByRole('button', { name: '取り除く' })
    cancelBtn.focus()
    fireEvent.keyDown(cancelBtn, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(confirmBtn)
  })

  it('MK-10 — Tab trap holds inside the Return-All confirmation the same way', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openReturnAllConfirm()
    const cancelBtn = screen.getByRole('button', { name: 'キャンセル' })
    const confirmBtn = screen.getByRole('button', { name: '戻してシャッフル' })
    confirmBtn.focus()
    fireEvent.keyDown(confirmBtn, { key: 'Tab' })
    expect(document.activeElement).toBe(cancelBtn)
    fireEvent.keyDown(cancelBtn, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(confirmBtn)
  })

  it('MK-11 — Enter while the Remove destructive button has focus is suppressed and never fires Remove', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    openCardMenu('card-01')
    clickRemoveMenuItem()
    const confirmBtn = screen.getByRole('button', { name: '取り除く' })
    confirmBtn.focus()
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    confirmBtn.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(runs.filter((op) => op.type === 'removeBoardCard')).toHaveLength(0)
    expect(cardEl('card-01')).toBeTruthy()
  })

  it('MK-12 — Enter while the Return-All destructive button has focus is suppressed and never fires Return-All', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    openReturnAllConfirm()
    const confirmBtn = screen.getByRole('button', { name: '戻してシャッフル' })
    confirmBtn.focus()
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    confirmBtn.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(runs.filter((op) => op.type === 'returnBoardCardToDeck')).toHaveLength(0)
    expect(cardEl('card-01')).toBeTruthy()
  })

  it('MK-13 — a real click on the destructive button still works exactly as before (Remove and Return-All both still fire)', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    openCardMenu('card-01')
    clickRemoveMenuItem()
    fireEvent.click(screen.getByRole('button', { name: '取り除く' }))
    expect(screen.queryByTestId('formal-board-card-card-01')).toBeNull()

    // Return-All, on a fresh render, via the same real-click path.
    cleanup()
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    openReturnAllConfirm()
    fireEvent.click(screen.getByRole('button', { name: '戻してシャッフル' }))
    expect(screen.queryByTestId('formal-board-card-card-01')).toBeNull()
  })

  /**
   * MK-13b/MK-13c — Space coverage (QA-required strengthening). jsdom does
   * NOT synthesize a native `click` from a Space keydown/keyup on a
   * `<button>` (confirmed empirically: a plain `fireEvent.keyDown`/`keyUp`
   * with `key: ' '` never invokes an attached `onClick` here, unlike a real
   * browser's own button-activation default action) — so a test asserting
   * "Space fires Remove" through `fireEvent` alone would only ever prove
   * jsdom's OWN (absent) synthesis, never THIS file's code. What this file's
   * own `handleDestructiveConfirmKeyDown` DOES control is whether Space's
   * `keydown` gets `preventDefault()`-ed — it deliberately only branches on
   * `'Tab'` and `'Enter'`, so Space must reach here with its default
   * completely untouched, exactly like Escape/mouse click already do. This
   * is the correct, honest jsdom-level assertion for the code THIS Stage
   * actually owns; genuine end-to-end "Space activates the button" native
   * semantics are additionally confirmed in real Chromium (see the
   * completion report's own Browser section) rather than faked here.
   */
  /**
   * `document.addEventListener('keydown', ..., true stopPropagation)` below
   * isolates THIS Stage's own dialog-level `onKeyDown` from a SEPARATE,
   * pre-existing Stage 8F `window`-level Space handler (unconditionally
   * `preventDefault()`s every Space keydown anywhere on the page, purely to
   * stop the browser scrolling during the unrelated Space+drag Pan gesture)
   * — without this, `event.defaultPrevented` would read `true` regardless of
   * anything this file's own confirmation code does, since that OTHER
   * handler also runs (bubbling all the way to `window`) on the same
   * dispatched event. Stopping propagation at `document` (an ancestor of
   * React's own delegated root, itself an ancestor of `window` in the
   * bubble chain) lets this dialog's own bubble-phase handler run first, but
   * keeps the event from ever reaching that unrelated `window` listener.
   */
  it('MK-13b — Space on the Remove destructive button is never preventDefault-ed by this Stage\'s own dialog handler (unlike Enter)', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openCardMenu('card-01')
    clickRemoveMenuItem()
    const confirmBtn = screen.getByRole('button', { name: '取り除く' })
    confirmBtn.focus()
    const stopAtDocument = (e: Event) => e.stopPropagation()
    document.addEventListener('keydown', stopAtDocument)
    try {
      const event = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true })
      confirmBtn.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
    } finally {
      document.removeEventListener('keydown', stopAtDocument)
    }
  })

  it('MK-13c — Space on the Return-All destructive button is never preventDefault-ed by this Stage\'s own dialog handler (unlike Enter)', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openReturnAllConfirm()
    const confirmBtn = screen.getByRole('button', { name: '戻してシャッフル' })
    confirmBtn.focus()
    const stopAtDocument = (e: Event) => e.stopPropagation()
    document.addEventListener('keydown', stopAtDocument)
    try {
      const event = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true })
      confirmBtn.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
    } finally {
      document.removeEventListener('keydown', stopAtDocument)
    }
  })

  /**
   * Stage 8M RC Blocking fix (B-1) — MK-13b/MK-13c above deliberately isolate
   * this Stage's own dialog `onKeyDown` from the separate, pre-existing
   * Stage 8F `window`-level Space-Pan handler (see their own doc comment),
   * which is exactly why that handler's real bug — unconditionally calling
   * `event.preventDefault()` on every Space, including one landing on a
   * focused native `<button>`, silently defeating that button's own
   * click-on-Space activation — went undetected by this Stage's suite. These
   * two tests are the deliberately UN-isolated counterpart: no
   * `stopPropagation`, so the event genuinely bubbles all the way to the
   * real, currently-mounted `window` listener exactly as it would in a real
   * browser, proving the actual end-to-end contract rather than only this
   * Stage's own narrow slice of it.
   */
  it('MK-13d (Stage 8M B-1) — Space on the Remove destructive button is not preventDefault-ed with the real Stage 8F window Space-Pan handler mounted and NOT isolated', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openCardMenu('card-01')
    clickRemoveMenuItem()
    const confirmBtn = screen.getByRole('button', { name: '取り除く' })
    confirmBtn.focus()
    const event = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true })
    confirmBtn.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
  })

  it('MK-13e (Stage 8M B-1) — Space on the Return-All destructive button is not preventDefault-ed with the real Stage 8F window Space-Pan handler mounted and NOT isolated', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openReturnAllConfirm()
    const confirmBtn = screen.getByRole('button', { name: '戻してシャッフル' })
    confirmBtn.focus()
    const event = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true })
    confirmBtn.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
  })

  it('MK-13f (Stage 8M B-1) — Space on an ordinary Formal button (Draw) is not preventDefault-ed by the Stage 8F window Space-Pan handler', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const btn = drawButton()
    btn.focus()
    const event = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true })
    btn.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
  })

  it('MK-13g (Stage 8M B-1) — Space on a non-interactive target (e.g. the board itself) is still preventDefault-ed, preserving Space-Pan', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const event = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })

  it('MK-14 — closing the Remove confirmation (Cancel) restores focus to what had it before opening', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const drawBtn = drawButton()
    drawBtn.focus()
    openCardMenu('card-01')
    clickRemoveMenuItem()
    expect(document.activeElement).not.toBe(drawBtn)
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(document.activeElement).toBe(drawBtn)
  })

  it('MK-15 — closing the Return-All confirmation (Cancel) restores focus to what had it before opening', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const drawBtn = drawButton()
    drawBtn.focus()
    openReturnAllConfirm()
    expect(document.activeElement).not.toBe(drawBtn)
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(document.activeElement).toBe(drawBtn)
  })

  it('MK-14b — Main Stage 8K Blocking B-2: Remove confirm restores focus to the true pre-right-click origin even when a native-blur-equivalent (activeElement already dropped to <body>) happens before the Card context menu opens', () => {
    // A genuine (trusted) right-click on a Board Card — a non-focusable
    // target — blurs whatever was focused BEFORE React's own onContextMenu
    // ever runs, in real Chromium (confirmed live during this Stage's own
    // Blocking B-1 browser verification: the same thing happens for a
    // right-click on the Deck). jsdom's `fireEvent.contextMenu` never
    // reproduces this on its own, so it's reproduced explicitly here:
    // `.blur()` drops `document.activeElement` to `<body>` without firing
    // `focusin` for `<body>`, exactly matching real-browser semantics —
    // this is why `removeConfirm`'s restore-origin capture must read
    // `lastFocusedElementRef` (via `useModalFocusLifecycle`'s
    // `getRestoreOriginOverride`), never `document.activeElement` directly.
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const drawBtn = drawButton()
    drawBtn.focus()
    drawBtn.blur()
    expect(document.activeElement).toBe(document.body)
    openCardMenu('card-01')
    clickRemoveMenuItem()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'キャンセル' }))
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(document.activeElement).toBe(drawBtn)
  })

  it('MK-15b — Main Stage 8K Blocking B-2: Return-All confirm restores focus to the true pre-right-click origin even when a native-blur-equivalent happens before the Deck context menu opens', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const drawBtn = drawButton()
    drawBtn.focus()
    drawBtn.blur()
    expect(document.activeElement).toBe(document.body)
    openReturnAllConfirm()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'キャンセル' }))
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(document.activeElement).toBe(drawBtn)
  })

  it('MK-14c — Main Stage 8K Blocking B-2: a disconnected origin for Remove confirm (removed from the document while the confirmation is open) restores safely with no throw and no stray focus elsewhere', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const transientHost = document.createElement('div')
    document.body.appendChild(transientHost)
    const transientButton = document.createElement('button')
    transientButton.textContent = 'transient'
    transientHost.appendChild(transientButton)
    transientButton.focus()
    expect(document.activeElement).toBe(transientButton)

    openCardMenu('card-01')
    clickRemoveMenuItem()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'キャンセル' }))
    // The origin leaves the document entirely while removeConfirm is still
    // open — the simplest reliable repro of a session/import replacement.
    transientHost.remove()
    expect(transientButton.isConnected).toBe(false)

    expect(() => {
      fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    }).not.toThrow()
    expect(document.activeElement).not.toBe(transientButton)
  })

  it('MK-14d — confirming Remove (not just cancelling) also restores focus to the origin when it is still connected', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const drawBtn = drawButton()
    drawBtn.focus()
    openCardMenu('card-01')
    clickRemoveMenuItem()
    fireEvent.click(screen.getByRole('button', { name: '取り除く' }))
    expect(screen.queryByTestId('formal-board-card-card-01')).toBeNull()
    expect(document.activeElement).toBe(drawBtn)
  })

  it('MK-14e — Main Stage 8K Blocking B-3: Remove confirm restores focus to the true origin even when the "取り除く" menu item itself receives real native focus from being clicked', () => {
    // Main Stage 8K Blocking B-3 — in a real browser, a mouse click on a
    // context menu item (a real, focusable element) natively focuses that
    // item — overwriting `lastFocusedElementRef` (B-2's own fix) with the
    // item itself, right before the menu closes and removes it from the
    // document. jsdom's `fireEvent.click` never focuses its target on its
    // own, so this is reproduced explicitly with `.focus()`, matching what
    // a real click actually does — this is the scenario `contextInteraction
    // OriginRef` (captured back when the Card's context menu itself opened,
    // before "取り除く" could ever receive its own focus) exists to survive.
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const drawBtn = drawButton()
    drawBtn.focus()
    openCardMenu('card-01')
    drawBtn.blur()
    expect(document.activeElement).toBe(document.body)
    const menuItem = screen.getByRole('menuitem', { name: '取り除く' })
    menuItem.focus()
    expect(document.activeElement).toBe(menuItem)
    fireEvent.click(menuItem)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'キャンセル' }))
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(document.activeElement).toBe(drawBtn)
  })

  it('MK-14f — confirming Remove after the "取り除く" menu item received real native focus also restores focus to the true origin', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const drawBtn = drawButton()
    drawBtn.focus()
    openCardMenu('card-01')
    drawBtn.blur()
    const menuItem = screen.getByRole('menuitem', { name: '取り除く' })
    menuItem.focus()
    fireEvent.click(menuItem)
    fireEvent.click(screen.getByRole('button', { name: '取り除く' }))
    expect(screen.queryByTestId('formal-board-card-card-01')).toBeNull()
    expect(document.activeElement).toBe(drawBtn)
  })

  it('MK-15c — Main Stage 8K Blocking B-3: Return-All confirm restores focus to the true origin even when its menu item itself receives real native focus from being clicked', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const drawBtn = drawButton()
    drawBtn.focus()
    fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
    drawBtn.blur()
    expect(document.activeElement).toBe(document.body)
    const menuItem = screen.getByRole('menuitem', { name: '盤面上のカードをすべて戻してシャッフル' })
    menuItem.focus()
    expect(document.activeElement).toBe(menuItem)
    fireEvent.click(menuItem)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'キャンセル' }))
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(document.activeElement).toBe(drawBtn)
  })

  it('MK-14g — dismissing a context menu without selecting anything clears its captured origin, so a later, unrelated context interaction never reuses it', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const drawBtn = drawButton()
    drawBtn.focus()
    fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('menuitem')).toBeNull()

    // A wholly different origin for the NEXT, unrelated context interaction.
    const menuBtn = menuButton()
    menuBtn.focus()
    openCardMenu('card-01')
    menuBtn.blur()
    const removeItem = screen.getByRole('menuitem', { name: '取り除く' })
    removeItem.focus()
    fireEvent.click(removeItem)
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(document.activeElement).toBe(menuBtn)
    expect(document.activeElement).not.toBe(drawBtn)
  })

  it('MK-16 — opening Deck Browse moves focus to its Close button', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openBrowseViaMenu()
    expect(document.activeElement).toBe(screen.getByTestId('formal-deck-browser-close'))
  })

  it('MK-17 — closing Deck Browse restores focus all the way back to the ORIGIN of the browseConfirm→Browse chain, even through an element that Deck Browse itself disables', () => {
    // Main Stage 8K Blocking B-1 — the Draw button IS disabled the instant
    // Deck Browse opens (`modalLocked`), which is exactly the case that
    // broke the OLD per-modal-independent restore: `browseConfirm`'s own
    // restore attempt (mid-chain, while `deckBrowser` is already non-null)
    // would silently fail against a disabled Draw button, and Deck Browse's
    // own independent capture would then remember whatever THAT failure
    // left focus on instead — never the Draw button itself. The fix tracks
    // ONE origin for the whole chain, captured only once at the very start,
    // so this must restore correctly through the very control that
    // temporarily disables partway through.
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const drawBtn = drawButton()
    drawBtn.focus()
    openBrowseViaMenu()
    expect(document.activeElement).toBe(screen.getByTestId('formal-deck-browser-close'))
    fireEvent.click(screen.getByTestId('formal-deck-browser-close'))
    expect(document.activeElement).toBe(drawBtn)
  })

  it('MK-17b — cancelling the Browse confirmation (never reaching Deck Browse) still restores focus to the chain origin directly', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const drawBtn = drawButton()
    drawBtn.focus()
    fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札を見る' }))
    expect(document.activeElement).not.toBe(drawBtn)
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(document.activeElement).toBe(drawBtn)
    expect(screen.queryByTestId('formal-deck-browser')).toBeNull()
  })

  it('MK-17c — a disconnected chain origin (removed from the document while Deck Browse is open) restores safely with no throw and no stray focus elsewhere', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const transientHost = document.createElement('div')
    document.body.appendChild(transientHost)
    const transientButton = document.createElement('button')
    transientButton.textContent = 'transient'
    transientHost.appendChild(transientButton)
    transientButton.focus()
    expect(document.activeElement).toBe(transientButton)

    openBrowseViaMenu()
    expect(document.activeElement).toBe(screen.getByTestId('formal-deck-browser-close'))
    // The chain's origin (`transientButton`) leaves the document entirely
    // while Deck Browse is still open — e.g. a session/import replacement,
    // simulated directly here as the simplest reliable repro.
    transientHost.remove()
    expect(transientButton.isConnected).toBe(false)

    expect(() => {
      fireEvent.click(screen.getByTestId('formal-deck-browser-close'))
    }).not.toThrow()
    // Safe no-op: never the disconnected element, and never forced onto an
    // unrelated element (`document.body`) either — whatever the browser's
    // own default landing spot is after Close's own removal is acceptable,
    // as long as it isn't a crash and isn't the stale button.
    expect(document.activeElement).not.toBe(transientButton)
  })

  it('MK-17d — Main Stage 8K Blocking B-3: the browseConfirm→Deck Browse chain restores to the true origin even when the "山札を見る" menu item itself receives real native focus from being clicked', () => {
    // Main Stage 8K Blocking B-3 — see MK-14e's identical reasoning: a real
    // mouse click on a context menu item natively focuses it in a real
    // browser, which would otherwise overwrite `lastFocusedElementRef` with
    // the item itself right before the menu closes and removes it.
    // `contextInteractionOriginRef`, captured when `openDeckContextMenu`
    // itself ran (before "山札を見る" could ever receive its own focus), is
    // what the chain-origin capture below now prefers instead.
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const drawBtn = drawButton()
    drawBtn.focus()
    fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
    drawBtn.blur()
    expect(document.activeElement).toBe(document.body)
    const menuItem = screen.getByRole('menuitem', { name: '山札を見る' })
    menuItem.focus()
    expect(document.activeElement).toBe(menuItem)
    fireEvent.click(menuItem)
    fireEvent.click(screen.getByRole('button', { name: '見る' }))
    expect(document.activeElement).toBe(screen.getByTestId('formal-deck-browser-close'))
    fireEvent.click(screen.getByTestId('formal-deck-browser-close'))
    expect(document.activeElement).toBe(drawBtn)
  })

  it('MK-17e — Main Stage 8K Blocking B-3: cancelling browseConfirm also restores to the true origin when the "山札を見る" menu item received real native focus', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const drawBtn = drawButton()
    drawBtn.focus()
    fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
    drawBtn.blur()
    const menuItem = screen.getByRole('menuitem', { name: '山札を見る' })
    menuItem.focus()
    fireEvent.click(menuItem)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'キャンセル' }))
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(document.activeElement).toBe(drawBtn)
  })

  it('MK-18 — opening Settings moves focus to its Close button', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openSettingsViaMenu()
    expect(document.activeElement).toBe(screen.getByTestId('formal-settings-close'))
  })

  it('MK-19 — closing Settings restores focus to what had it before opening', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const drawBtn = drawButton()
    drawBtn.focus()
    openSettingsViaMenu()
    expect(document.activeElement).not.toBe(drawBtn)
    fireEvent.click(screen.getByTestId('formal-settings-close'))
    expect(document.activeElement).toBe(drawBtn)
  })

  it('MK-20 — opening Card Detail moves focus to its Close button', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.doubleClick(cardEl('card-01'))
    expect(document.activeElement).toBe(screen.getByTestId('formal-card-detail-close'))
  })

  it('MK-21 — closing Card Detail restores focus to what had it before opening', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const drawBtn = drawButton()
    drawBtn.focus()
    fireEvent.doubleClick(cardEl('card-01'))
    expect(document.activeElement).not.toBe(drawBtn)
    fireEvent.click(screen.getByTestId('formal-card-detail-close'))
    expect(document.activeElement).toBe(drawBtn)
  })

  it('MK-22 — clicking the Remove confirmation backdrop does not close it', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openCardMenu('card-01')
    clickRemoveMenuItem()
    fireEvent.click(screen.getByTestId('formal-remove-confirm'))
    expect(screen.getByTestId('formal-remove-confirm')).toBeTruthy()
  })

  it('MK-23 — clicking the backdrop for Settings, Card Detail, and Deck Browse does not close any of them (existing policy preserved)', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openSettingsViaMenu()
    fireEvent.click(screen.getByTestId('formal-settings'))
    expect(screen.getByTestId('formal-settings')).toBeTruthy()
    fireEvent.click(screen.getByTestId('formal-settings-close'))

    fireEvent.doubleClick(cardEl('card-01'))
    fireEvent.click(screen.getByTestId('formal-card-detail'))
    expect(screen.getByTestId('formal-card-detail')).toBeTruthy()
    fireEvent.click(screen.getByTestId('formal-card-detail-close'))

    openBrowseViaMenu()
    fireEvent.click(screen.getByTestId('formal-deck-browser'))
    expect(screen.getByTestId('formal-deck-browser')).toBeTruthy()
  })
})
