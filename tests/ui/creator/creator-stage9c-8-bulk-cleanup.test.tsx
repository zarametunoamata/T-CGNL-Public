/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import { useCommittableSession } from './sessionHarness'
import { pngBytes } from './imageFixtures'

/**
 * Stage 9C-8 — Fix B (Bulk Image Cards start at deck count 0) meeting Stage
 * 9C-7's "0枚のカードは確認せず削除する" toggle: a bulk import of image candidates
 * can then be pruned quickly, with no confirm dialog and neighbour auto-select.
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
function imageFile(name: string): File {
  const tail = [...name].map((c) => c.charCodeAt(0) & 0xff)
  return new File([pngBytes(400, 400, tail).slice().buffer as ArrayBuffer], name, {
    type: 'image/png',
  })
}

const cardList = () => screen.getByRole('region', { name: 'Card list' })
const cardListRoot = () => document.querySelector('.creator-card-list') as HTMLElement
const ops = () => within(cardList()).getByRole('group', { name: 'カード操作' })
const rows = () => within(cardList()).queryAllByRole('row', { name: /を選択$/ })
const deckTotal = () =>
  within(cardList()).getByTestId('card-list-deck-total').textContent ?? ''
const deleteBtn = () => within(ops()).getByRole('button', { name: '削除' }) as HTMLButtonElement
const skipConfirmBox = () =>
  within(ops()).getByRole('checkbox', { name: '0枚のカードは確認せず削除する' }) as HTMLInputElement

function open(): void {
  render(<Harness />)
  const edit = screen.queryByRole('button', { name: '編集' })
  if (edit) fireEvent.click(edit)
  else fireEvent.click(screen.getByRole('button', { name: '新しいデッキ' }))
}

describe('9C-8 — bulk import → zero-count fast cleanup', () => {
  it('§18 imports 5 image Cards at count 0, then deletes them with no confirm', async () => {
    const confirmSpy = vi.fn(() => true)
    vi.stubGlobal('confirm', confirmSpy)
    open()

    fireEvent.drop(cardListRoot(), {
      dataTransfer: {
        files: ['a', 'b', 'c', 'd', 'e'].map((n) => imageFile(`${n}.png`)),
        types: ['Files'],
      },
    })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '読み込む' }))
    await waitFor(() => expect(rows()).toHaveLength(5))

    // Every imported Card is count 0 and the deck total did not move.
    for (const c of within(cardList()).getAllByTestId('selected-count')) {
      expect(c.textContent).toBe('0')
    }
    expect(deckTotal()).toContain('合計 0枚')

    // Turn on the skip-confirm toggle, then prune the whole batch.
    fireEvent.click(skipConfirmBox())
    for (let remaining = 5; remaining > 0; remaining -= 1) {
      fireEvent.click(rows()[0])
      fireEvent.click(deleteBtn())
      expect(rows()).toHaveLength(remaining - 1)
    }
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(deleteBtn().disabled).toBe(true)
  })

  it('§18 mid-list delete after a bulk import auto-selects the next Card', async () => {
    vi.stubGlobal('confirm', vi.fn(() => true))
    open()
    fireEvent.drop(cardListRoot(), {
      dataTransfer: { files: [imageFile('one.png'), imageFile('two.png'), imageFile('three.png')], types: ['Files'] },
    })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '読み込む' }))
    await waitFor(() => expect(rows()).toHaveLength(3))

    fireEvent.click(skipConfirmBox())
    fireEvent.click(rows()[1]) // "two"
    fireEvent.click(deleteBtn())

    expect(rows()).toHaveLength(2)
    // "three" shifted into slot 1 and is now selected.
    expect(rows()[1].getAttribute('data-selected')).toBe('true')
    expect((within(rows()[1]).getByLabelText(/^カード名 \d+$/) as HTMLInputElement).value).toBe('three')
  })
})
