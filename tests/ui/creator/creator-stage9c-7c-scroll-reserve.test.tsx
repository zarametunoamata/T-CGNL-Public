/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import { useCommittableSession } from './sessionHarness'

/**
 * Stage 9C-7 hands-on follow-up 3 — a blank tail spacer after the card table so
 * deleting a card near the bottom of the page does not immediately shrink the
 * document's scroll range and let the browser clamp the viewport upward. The
 * spacer is inert: aria-hidden, no text, no children, ignores the pointer, and
 * only renders when the list has rows. The actual scroll-clamp behaviour is a
 * browser layout concern verified by hands-on, not reproduced here.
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
const reserve = () =>
  cardList().querySelector('.creator-card-list-scroll-reserve') as HTMLElement | null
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

describe('9C-7c — bottom scroll reserve', () => {
  it('§1 §4 the reserve element is present once the list has a card', () => {
    open()
    expect(reserve()).toBeNull() // §5 — none while empty
    addCards(1)
    expect(reserve()).not.toBeNull()
  })

  it('§2 the reserve is aria-hidden', () => {
    open()
    addCards(1)
    expect(reserve()?.getAttribute('aria-hidden')).toBe('true')
  })

  it('§3 the reserve is inert — no text, no children, no interactive content', () => {
    open()
    addCards(2)
    const el = reserve()
    expect(el).not.toBeNull()
    expect(el?.textContent).toBe('')
    expect(el?.children.length).toBe(0)
    expect(el?.hasAttribute('tabindex')).toBe(false)
    expect(el?.querySelector('button, a, input, select, textarea')).toBeNull()
    // Not reachable through any accessible role query.
    expect(within(el as HTMLElement).queryAllByRole('button')).toHaveLength(0)
  })

  it('§4 the reserve sits after the card table, at the end of the Card list section', () => {
    open()
    addCards(1)
    const section = cardList()
    const tableScroll = section.querySelector('.creator-card-table-scroll') as HTMLElement
    const el = reserve() as HTMLElement
    expect(el).toBe(section.lastElementChild)
    expect(
      tableScroll.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('§5 an empty Card list renders the empty-state message and no reserve', () => {
    open()
    expect(rows()).toHaveLength(0)
    expect(
      within(cardList()).getByText('カードはまだありません。「カードを追加」で追加します。'),
    ).toBeTruthy()
    expect(reserve()).toBeNull()
  })

  it('§4 deleting back down to zero cards removes the reserve again', () => {
    vi.stubGlobal('confirm', vi.fn(() => true))
    open()
    addCards(1)
    expect(reserve()).not.toBeNull()
    fireEvent.click(within(ops()).getByRole('button', { name: '削除' }))
    expect(rows()).toHaveLength(0)
    expect(reserve()).toBeNull()
  })
})
