/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import { useCommittableSession } from './sessionHarness'

/**
 * Stage 9C-3 — "＋ 項目を追加" accepts a blank name; the session op auto-assigns
 * `メモ<n>`. A typed name is used as-is. The new column appears in the card list
 * immediately and its cells are editable like any other Field.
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
const columns = () => within(cardList()).getByRole('group', { name: '項目' })

function openCardList(): void {
  fireEvent.click(screen.getByRole('button', { name: '編集' }))
  expect(cardList()).toBeTruthy()
}
function addField(name?: string): void {
  fireEvent.click(within(columns()).getByRole('button', { name: '＋ 項目を追加' }))
  if (name !== undefined) {
    fireEvent.change(within(columns()).getByLabelText('新しい項目名'), { target: { value: name } })
  }
  fireEvent.click(within(columns()).getByRole('button', { name: '追加' }))
}
/** Column header labels currently on the card table. */
function headerLabels(): string[] {
  return within(cardList())
    .getAllByRole('columnheader')
    .map((th) => th.textContent?.replace(/項目名を変更|項目を削除/g, '').trim() ?? '')
}

describe('Stage 9C-3 — blank Project Field auto-name', () => {
  it('Case A — an empty name adds "メモ1" and shows it as a card-list column', () => {
    render(<Harness />)
    openCardList()
    addField() // no typing at all
    expect(headerLabels()).toContain('メモ1')
    // its cells exist and are editable
    fireEvent.click(within(cardList()).getByRole('button', { name: 'カードを追加' }))
    const cell = within(cardList()).getByLabelText(/^メモ1 \d+$/) as HTMLInputElement
    fireEvent.change(cell, { target: { value: '7' } })
    expect(cell.value).toBe('7')
  })

  it('Case B — with メモ1 and メモ3, a blank add fills the gap with メモ2', () => {
    render(<Harness />)
    openCardList()
    addField('メモ1')
    addField('メモ3')
    addField() // blank
    expect(headerLabels().filter((l) => l.startsWith('メモ'))).toEqual(['メモ1', 'メモ3', 'メモ2'])
  })

  it('Case C — a typed name is kept as-is', () => {
    render(<Harness />)
    openCardList()
    addField('効果')
    expect(headerLabels()).toContain('効果')
    expect(headerLabels()).not.toContain('メモ1')
  })

  it('Case D — after deleting メモ1, the next blank add reuses 1', () => {
    vi.stubGlobal('confirm', () => true)
    render(<Harness />)
    openCardList()
    addField() // メモ1
    addField() // メモ2
    expect(headerLabels().filter((l) => l.startsWith('メモ'))).toEqual(['メモ1', 'メモ2'])

    fireEvent.click(within(cardList()).getByRole('button', { name: '「メモ1」の項目を削除' }))
    expect(headerLabels().filter((l) => l.startsWith('メモ'))).toEqual(['メモ2'])

    addField() // reuses 1
    expect(headerLabels().filter((l) => l.startsWith('メモ'))).toEqual(['メモ2', 'メモ1'])
  })

  it('the 追加 button is enabled with an empty name', () => {
    render(<Harness />)
    openCardList()
    fireEvent.click(within(columns()).getByRole('button', { name: '＋ 項目を追加' }))
    expect(
      (within(columns()).getByRole('button', { name: '追加' }) as HTMLButtonElement).disabled,
    ).toBe(false)
  })
})
