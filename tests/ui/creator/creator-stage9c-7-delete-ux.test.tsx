/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import { useCommittableSession } from './sessionHarness'

/**
 * Stage 9C-7 — Card list delete UX: a session-local "0枚のカードは確認せず削除する"
 * checkbox (default off; a Card with copies always confirms), plus auto-selecting
 * the neighbouring Card after a delete so a run of empty Cards can be cleared
 * quickly.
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
const ops = () => within(cardList()).getByRole('group', { name: 'カード操作' })
const rows = () => within(cardList()).queryAllByRole('row', { name: /を選択$/ })
const unsaved = () => screen.getByTestId('creator-unsaved')
const skipConfirmBox = () =>
  within(ops()).getByRole('checkbox', { name: '0枚のカードは確認せず削除する' }) as HTMLInputElement
const deleteBtn = () => within(ops()).getByRole('button', { name: '削除' }) as HTMLButtonElement
const addCardBtn = () => within(ops()).getByRole('button', { name: 'カードを追加' })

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
function selectedIndex(): number {
  return rows().findIndex((r) => r.getAttribute('data-selected') === 'true')
}
/** Give the currently-selected row `count` deck copies via the ＋ stepper. */
function bumpSelectedCount(times: number): void {
  const i = selectedIndex()
  const cell = rows()[i]
  for (let k = 0; k < times; k += 1) {
    fireEvent.click(within(cell).getByRole('button', { name: '枚数を増やす' }))
  }
}

// --- checkbox ------------------------------------------------------

describe('9C-7 — skip-confirm checkbox', () => {
  it('§1 §2 the checkbox is present, labelled, and starts off', () => {
    open()
    expect(skipConfirmBox()).toBeTruthy()
    expect(skipConfirmBox().checked).toBe(false)
  })

  it('§3 OFF + count 0 → still confirms', () => {
    const confirmSpy = vi.fn(() => true)
    vi.stubGlobal('confirm', confirmSpy)
    open()
    addCards(2)
    selectRow(0)
    fireEvent.click(deleteBtn())
    expect(confirmSpy).toHaveBeenCalledTimes(1)
    expect(rows()).toHaveLength(1)
  })

  it('§4 ON + count 0 → deletes with no confirm', () => {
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

  it('§5 §6 ON + count ≥ 1 → always confirms', () => {
    const confirmSpy = vi.fn(() => true)
    vi.stubGlobal('confirm', confirmSpy)
    open()
    addCards(3)
    fireEvent.click(skipConfirmBox())

    selectRow(0)
    bumpSelectedCount(1) // count = 1
    fireEvent.click(deleteBtn())
    expect(confirmSpy).toHaveBeenCalledTimes(1)

    selectRow(0)
    bumpSelectedCount(3) // count = 3
    fireEvent.click(deleteBtn())
    expect(confirmSpy).toHaveBeenCalledTimes(2)
  })

  it('§7 §8 toggling the checkbox does not dirty the session', () => {
    open()
    addCards(1)
    // adding a card dirties the session; toggling the checkbox must not change it
    const before = unsaved().getAttribute('data-session-dirty')
    fireEvent.click(skipConfirmBox())
    fireEvent.click(skipConfirmBox())
    expect(unsaved().getAttribute('data-session-dirty')).toBe(before)
  })
})

// --- cancel keeps everything ------------------------------------

describe('9C-7 — a cancelled confirm changes nothing', () => {
  it('§9 OFF + count 0 + Cancel → Card stays, selection kept', () => {
    vi.stubGlobal('confirm', vi.fn(() => false))
    open()
    addCards(2)
    selectRow(1)
    fireEvent.click(deleteBtn())
    expect(rows()).toHaveLength(2)
    expect(isSelected(1)).toBe(true)
  })

  it('§10 ON + count 1 + Cancel → Card stays, selection kept', () => {
    vi.stubGlobal('confirm', vi.fn(() => false))
    open()
    addCards(2)
    fireEvent.click(skipConfirmBox())
    selectRow(0)
    bumpSelectedCount(1)
    fireEvent.click(deleteBtn())
    expect(rows()).toHaveLength(2)
    expect(isSelected(0)).toBe(true)
  })
})

// --- neighbour selection --------------------------------------

describe('9C-7 — the neighbour is selected after a delete', () => {
  beforeAll(() => undefined)

  function setup3(): void {
    vi.stubGlobal('confirm', vi.fn(() => true))
    open()
    addCards(3) // A, B, C — C ends up selected
  }

  it('§11 §14 deleting the middle selected Card selects the next one', () => {
    setup3()
    selectRow(1) // B
    fireEvent.click(deleteBtn())
    expect(rows()).toHaveLength(2)
    expect(isSelected(1)).toBe(true) // C shifted into slot 1
  })

  it('§12 deleting the last selected Card selects the previous one', () => {
    setup3()
    selectRow(2) // C
    fireEvent.click(deleteBtn())
    expect(rows()).toHaveLength(2)
    expect(isSelected(1)).toBe(true) // B, the new last row
  })

  it('§13 deleting the only Card leaves nothing selected', () => {
    vi.stubGlobal('confirm', vi.fn(() => true))
    open()
    addCards(1)
    selectRow(0)
    fireEvent.click(deleteBtn())
    expect(rows()).toHaveLength(0)
    expect(deleteBtn().disabled).toBe(true)
  })

  it('§15 an aborted delete (confirm declined) never shifts the selection', () => {
    setup3()
    vi.stubGlobal('confirm', vi.fn(() => false)) // decline after setup3's stub
    selectRow(1) // B, the middle of A/B/C
    fireEvent.click(deleteBtn())
    expect(rows()).toHaveLength(3)
    expect(isSelected(1)).toBe(true) // still B — no neighbour computation ran
  })
})

// --- consecutive cleanup ------------------------------------

describe('9C-7 — consecutive cleanup with the checkbox on', () => {
  it('§16 three 0-copy Cards delete one after another, no dialog, neighbour each time', () => {
    const confirmSpy = vi.fn(() => true)
    vi.stubGlobal('confirm', confirmSpy)
    open()
    addCards(3)
    fireEvent.click(skipConfirmBox())

    selectRow(0)
    fireEvent.click(deleteBtn())
    expect(rows()).toHaveLength(2)
    expect(isSelected(0)).toBe(true) // B

    fireEvent.click(deleteBtn())
    expect(rows()).toHaveLength(1)
    expect(isSelected(0)).toBe(true) // C

    fireEvent.click(deleteBtn())
    expect(rows()).toHaveLength(0)
    expect(deleteBtn().disabled).toBe(true)

    expect(confirmSpy).not.toHaveBeenCalled()
  })
})
