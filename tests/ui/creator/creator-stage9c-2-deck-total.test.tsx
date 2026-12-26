/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import { useCommittableSession } from './sessionHarness'

/**
 * Stage 9C-2A — the card list header shows the deck's total copies (the sum of
 * every DeckEntry count, not the number of distinct Cards), and it stays in
 * sync with +/- , add, duplicate and delete.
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
const total = () => screen.getByTestId('card-list-deck-total').textContent
const addCard = () => fireEvent.click(within(cardList()).getByRole('button', { name: 'カードを追加' }))
const incFirst = () =>
  fireEvent.click(within(cardList()).getAllByRole('button', { name: '枚数を増やす' })[0])
const decFirst = () =>
  fireEvent.click(within(cardList()).getAllByRole('button', { name: '枚数を減らす' })[0])

function openCardList(): void {
  fireEvent.click(screen.getByRole('button', { name: '編集' }))
  expect(cardList()).toBeTruthy()
}

describe('Stage 9C-2A — card list deck-total', () => {
  it('starts at 0 and counts adopted copies, not distinct cards', () => {
    render(<Harness />)
    openCardList()
    expect(total()).toBe('合計 0枚')

    addCard()
    addCard()
    // two cards exist but neither is in the deck yet
    expect(total()).toBe('合計 0枚')

    incFirst()
    incFirst()
    incFirst()
    expect(total()).toBe('合計 3枚') // 3 copies of one card
  })

  it('follows +/- immediately', () => {
    render(<Harness />)
    openCardList()
    addCard()
    incFirst()
    expect(total()).toBe('合計 1枚')
    incFirst()
    expect(total()).toBe('合計 2枚')
    decFirst()
    expect(total()).toBe('合計 1枚')
    decFirst()
    expect(total()).toBe('合計 0枚')
  })

  it('updates after adding a second in-deck card and after deleting one', () => {
    vi.stubGlobal('confirm', () => true)
    render(<Harness />)
    openCardList()
    addCard()
    incFirst()
    incFirst() // card 1, count 2 -> total 2
    expect(total()).toBe('合計 2枚')

    addCard()
    fireEvent.click(within(cardList()).getAllByRole('button', { name: '枚数を増やす' })[1]) // card 2 -> count 1
    expect(total()).toBe('合計 3枚')

    // select card 1 and delete it — its 2 copies leave the deck
    fireEvent.click(within(cardList()).getAllByRole('row', { name: /を選択$/ })[0])
    fireEvent.click(within(cardList()).getByRole('button', { name: '削除' }))
    expect(total()).toBe('合計 1枚')
  })

  it('is plain text — no button role, sits by the card toolbar', () => {
    render(<Harness />)
    openCardList()
    const el = screen.getByTestId('card-list-deck-total')
    expect(el.tagName).toBe('SPAN')
    expect(el.closest('button')).toBeNull()
    // in the same header row as the カード操作 toolbar
    expect(el.closest('.creator-section-head')).toBe(
      within(cardList()).getByRole('group', { name: 'カード操作' }).closest('.creator-section-head'),
    )
  })
})
