/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import { useCommittableSession } from './sessionHarness'
import { pngBytes } from './imageFixtures'

/**
 * Stage 9C-7 hands-on follow-up 2 — the manual `window.scrollBy` viewport
 * correction from follow-up 1 is removed (it double-counted the browser's native
 * scroll anchoring and caused a one-row jump on delete). The card list now
 * relies entirely on native scroll anchoring, and the newly added / created
 * card's name input is focused with `{ preventScroll: true }` instead of React's
 * `autoFocus` (which scrolls a below-the-fold row into view).
 *
 * These tests assert: focus lands on the new card without scrolling; no
 * `scrollBy` / `scrollTo` / `scrollIntoView` is ever called by add / duplicate /
 * delete / bulk import; and the Stage 9C-7 base delete UX is intact.
 */

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function Harness() {
  const { session, commitSession } = useCommittableSession()
  return <CreatorApp session={session} commitSession={commitSession} />
}

const cardList = () => screen.getByRole('region', { name: 'Card list' })
const cardListRoot = () => document.querySelector('.creator-card-list') as HTMLElement
const ops = () => within(cardList()).getByRole('group', { name: 'カード操作' })
const rows = () => within(cardList()).queryAllByRole('row', { name: /を選択$/ })
const dialog = () => screen.getByRole('dialog')
const unsaved = () => screen.getByTestId('creator-unsaved')
const addCardBtn = () => within(ops()).getByRole('button', { name: 'カードを追加' })
const dupBtn = () => within(ops()).getByRole('button', { name: '複製' }) as HTMLButtonElement
const deleteBtn = () => within(ops()).getByRole('button', { name: '削除' }) as HTMLButtonElement
const skipConfirmBox = () =>
  within(ops()).getByRole('checkbox', { name: '0枚のカードは確認せず削除する' }) as HTMLInputElement
const nameInputs = () =>
  within(cardList()).queryAllByRole('textbox', { name: /^カード名 \d+$/ }) as HTMLInputElement[]

function open(): void {
  render(<Harness />)
  const edit = screen.queryByRole('button', { name: '編集' })
  if (edit) fireEvent.click(edit)
  else fireEvent.click(screen.getByRole('button', { name: '新しいデッキ' }))
}
function addCards(n: number): void {
  for (let i = 0; i < n; i += 1) fireEvent.click(addCardBtn())
}
function selectRow(i: number): void {
  fireEvent.click(rows()[i])
}
function isSelected(i: number): boolean {
  return rows()[i].getAttribute('data-selected') === 'true'
}
function bumpSelectedCount(times: number): void {
  const i = rows().findIndex((r) => r.getAttribute('data-selected') === 'true')
  for (let k = 0; k < times; k += 1) {
    fireEvent.click(within(rows()[i]).getByRole('button', { name: '枚数を増やす' }))
  }
}

/**
 * Spy every scroll entry point. `scrollBy` / `scrollTo` are jsdom no-ops we
 * stub; `scrollIntoView` is not implemented in jsdom at all, so we install a
 * fresh mock (the jsdom env is per-file, so reassigning it each call is fine).
 */
function spyScrolls() {
  const scrollBy = vi.fn()
  const scrollTo = vi.fn()
  const scrollIntoView = vi.fn()
  vi.stubGlobal('scrollBy', scrollBy)
  vi.stubGlobal('scrollTo', scrollTo)
  Element.prototype.scrollIntoView = scrollIntoView
  return { scrollBy, scrollTo, scrollIntoView }
}
function imageFile(name: string, w = 400, h = 400): File {
  const tail = [...name].map((c) => c.charCodeAt(0) & 0xff)
  return new File([pngBytes(w, h, tail).slice().buffer as ArrayBuffer], name, { type: 'image/png' })
}

// --- focus without scrolling -------------------------------------

describe('9C-7b — the new card name input is focused with preventScroll', () => {
  it('§1 adding a card moves focus to its name input', () => {
    open()
    addCards(2)
    const inputs = nameInputs()
    expect(document.activeElement).toBe(inputs[inputs.length - 1])
  })

  it('§2 the focus call passes { preventScroll: true } and never bare focus()', () => {
    const focusSpy = vi.spyOn(HTMLInputElement.prototype, 'focus')
    open()
    fireEvent.click(addCardBtn())
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true })
    // No call without the preventScroll option (that would scroll the row in).
    for (const call of focusSpy.mock.calls) {
      expect(call[0]).toEqual({ preventScroll: true })
    }
  })

  it('§3 creating a card from a template focuses its name input with preventScroll', () => {
    const focusSpy = vi.spyOn(HTMLInputElement.prototype, 'focus')
    open()
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Templates' })).getByRole('button', {
        name: 'このテンプレートでカード作成',
      }),
    )
    const inputs = nameInputs()
    expect(document.activeElement).toBe(inputs[inputs.length - 1])
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true })
  })
})

// --- no manual scroll -------------------------------------------

describe('9C-7b — no scrollBy / scrollTo / scrollIntoView from list operations', () => {
  it('§4 §10 §11 deleting the middle card scrolls nothing', () => {
    vi.stubGlobal('confirm', vi.fn(() => true))
    const s = spyScrolls()
    open()
    addCards(3)
    selectRow(1)
    fireEvent.click(deleteBtn())
    expect(rows()).toHaveLength(2)
    expect(s.scrollBy).not.toHaveBeenCalled()
    expect(s.scrollTo).not.toHaveBeenCalled()
    expect(s.scrollIntoView).not.toHaveBeenCalled()
  })

  it('§5 deleting the last card scrolls nothing', () => {
    vi.stubGlobal('confirm', vi.fn(() => true))
    const s = spyScrolls()
    open()
    addCards(3)
    selectRow(2)
    fireEvent.click(deleteBtn())
    expect(rows()).toHaveLength(2)
    expect(s.scrollBy).not.toHaveBeenCalled()
    expect(s.scrollTo).not.toHaveBeenCalled()
    expect(s.scrollIntoView).not.toHaveBeenCalled()
  })

  it('§6 adding a card scrolls nothing', () => {
    const s = spyScrolls()
    open()
    addCards(2)
    expect(s.scrollBy).not.toHaveBeenCalled()
    expect(s.scrollTo).not.toHaveBeenCalled()
    expect(s.scrollIntoView).not.toHaveBeenCalled()
  })

  it('§7 duplicating a card scrolls nothing', () => {
    const s = spyScrolls()
    open()
    addCards(2)
    selectRow(0)
    fireEvent.click(dupBtn())
    expect(rows()).toHaveLength(3)
    expect(s.scrollBy).not.toHaveBeenCalled()
    expect(s.scrollTo).not.toHaveBeenCalled()
    expect(s.scrollIntoView).not.toHaveBeenCalled()
  })

  it('§8 a Bulk Image drop import scrolls nothing', async () => {
    const s = spyScrolls()
    open()
    addCards(1)
    fireEvent.drop(cardListRoot(), {
      dataTransfer: { files: [imageFile('a.png'), imageFile('b.png')], types: ['Files'] },
    })
    fireEvent.click(within(dialog()).getByRole('button', { name: '読み込む' }))
    await waitFor(() => expect(rows().length).toBe(3))
    expect(s.scrollBy).not.toHaveBeenCalled()
    expect(s.scrollTo).not.toHaveBeenCalled()
    expect(s.scrollIntoView).not.toHaveBeenCalled()
  })

  it('§9 a Bulk Image file-picker import scrolls nothing', async () => {
    const s = spyScrolls()
    open()
    addCards(1)
    const input = within(cardList())
      .getByRole('button', { name: '画像を一括追加' })
      .parentElement?.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [imageFile('c.png')] } })
    fireEvent.click(within(dialog()).getByRole('button', { name: '読み込む' }))
    await waitFor(() => expect(rows().length).toBe(2))
    expect(s.scrollBy).not.toHaveBeenCalled()
    expect(s.scrollTo).not.toHaveBeenCalled()
    expect(s.scrollIntoView).not.toHaveBeenCalled()
  })
})

// --- Stage 9C-7 base delete UX still intact ----------------------

describe('9C-7b — Stage 9C-7 base delete UX regression', () => {
  it('§12 deleting the middle selected card selects the next one', () => {
    vi.stubGlobal('confirm', vi.fn(() => true))
    open()
    addCards(3)
    selectRow(1)
    fireEvent.click(deleteBtn())
    expect(rows()).toHaveLength(2)
    expect(isSelected(1)).toBe(true)
  })

  it('§13 deleting the last selected card selects the previous one', () => {
    vi.stubGlobal('confirm', vi.fn(() => true))
    open()
    addCards(3)
    selectRow(2)
    fireEvent.click(deleteBtn())
    expect(rows()).toHaveLength(2)
    expect(isSelected(1)).toBe(true)
  })

  it('§14 deleting the only card leaves nothing selected', () => {
    vi.stubGlobal('confirm', vi.fn(() => true))
    open()
    addCards(1)
    selectRow(0)
    fireEvent.click(deleteBtn())
    expect(rows()).toHaveLength(0)
    expect(deleteBtn().disabled).toBe(true)
  })

  it('§15 the 0-count skip-confirm checkbox still bypasses the confirm', () => {
    const confirmSpy = vi.fn(() => true)
    vi.stubGlobal('confirm', confirmSpy)
    open()
    addCards(2)
    fireEvent.click(skipConfirmBox())
    selectRow(0)
    fireEvent.click(deleteBtn())
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(rows()).toHaveLength(1)
  })

  it('§16 a card with copies still confirms even with the checkbox on', () => {
    const confirmSpy = vi.fn(() => true)
    vi.stubGlobal('confirm', confirmSpy)
    open()
    addCards(2)
    fireEvent.click(skipConfirmBox())
    selectRow(0)
    bumpSelectedCount(1)
    fireEvent.click(deleteBtn())
    expect(confirmSpy).toHaveBeenCalledTimes(1)
  })
})

// --- add regression -------------------------------------------

describe('9C-7b — add regression', () => {
  it('§17 §18 adding a card creates it, leaves it selected, and dirties the session', () => {
    open()
    addCards(1)
    expect(rows()).toHaveLength(1)
    expect(isSelected(0)).toBe(true)
    expect(unsaved().getAttribute('data-session-dirty')).toBe('true')
  })

  it('§19 the added card name input has focus and nothing scrolled', () => {
    const s = spyScrolls()
    open()
    addCards(1)
    expect(document.activeElement).toBe(nameInputs()[0])
    expect(s.scrollBy).not.toHaveBeenCalled()
    expect(s.scrollTo).not.toHaveBeenCalled()
    expect(s.scrollIntoView).not.toHaveBeenCalled()
  })
})
