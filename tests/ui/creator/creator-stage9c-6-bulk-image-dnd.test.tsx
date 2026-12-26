/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import { useCommittableSession } from './sessionHarness'
import { pngBytes } from './imageFixtures'

/**
 * Stage 9C-6 — Bulk Image D&D onto the Card list: a confirmation with a
 * "縦横比に合わせる" checkbox (default on), then one Card per image. Cancel is a
 * complete no-op; partial success reports both counts; the ordinary Card editor
 * image flow is unaffected.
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

function imageFile(name: string, w = 400, h = 400): File {
  const tail = [...name].map((c) => c.charCodeAt(0) & 0xff)
  return new File([pngBytes(w, h, tail).slice().buffer as ArrayBuffer], name, { type: 'image/png' })
}
function brokenImageFile(name: string): File {
  return new File([new Uint8Array([9, 9, 9])], name, { type: 'image/png' })
}

const cardListRegion = () => screen.getByRole('region', { name: 'Card list' })
const cardListRoot = () => document.querySelector('.creator-card-list') as HTMLElement
const dialog = () => screen.getByRole('dialog')
const alertText = () => screen.getByRole('alert').textContent ?? ''
const rows = () => within(cardListRegion()).queryAllByRole('row', { name: /を選択$/ })
const rowThumbs = () =>
  Array.from(cardListRegion().querySelectorAll('tbody tr.creator-card-row canvas.creator-card-thumb'))

function open(): void {
  render(<Harness />)
  const edit = screen.queryByRole('button', { name: '編集' })
  if (edit) fireEvent.click(edit)
  else fireEvent.click(screen.getByRole('button', { name: '新しいデッキ' }))
}
function drop(files: File[]): void {
  fireEvent.drop(cardListRoot(), { dataTransfer: { files, types: ['Files'] } })
}
function dragOver(files: File[]): void {
  fireEvent.dragOver(cardListRoot(), { dataTransfer: { files, types: ['Files'] } })
}
function confirmImport(): void {
  fireEvent.click(within(dialog()).getByRole('button', { name: '読み込む' }))
}
function cancelImport(): void {
  fireEvent.click(within(dialog()).getByRole('button', { name: 'キャンセル' }))
}
function bulkAddButton(): HTMLButtonElement {
  return within(cardListRegion()).getByRole('button', { name: '画像を一括追加' }) as HTMLButtonElement
}
function pickImages(files: File[]): void {
  // The hidden <input type="file"> the "画像を一括追加" button clicks.
  const input = bulkAddButton().parentElement?.querySelector(
    'input[type="file"]',
  ) as HTMLInputElement
  fireEvent.change(input, { target: { files } })
}
function fitCheckbox(): HTMLInputElement {
  return within(dialog()).getByRole('checkbox') as HTMLInputElement
}

// --- confirmation ----------------------------------------------------

describe('9C-6 — drop confirmation', () => {
  it('§1 §4 one image → "この画像を読み込みますか？", checkbox on by default', () => {
    open()
    drop([imageFile('a.png')])
    expect(within(dialog()).getByText('この画像を読み込みますか？')).toBeTruthy()
    expect(fitCheckbox().checked).toBe(true)
    expect(within(dialog()).getByText('画像の縦横比に合わせてカードサイズを調整する')).toBeTruthy()
  })

  it('§2 three images → "3枚の画像を読み込みますか？"', () => {
    open()
    drop([imageFile('a.png'), imageFile('b.png'), imageFile('c.png')])
    expect(within(dialog()).getByText('3枚の画像を読み込みますか？')).toBeTruthy()
  })

  it('§3 Cancel is a complete no-op — no dialog, no cards, session not dirty', () => {
    open()
    drop([imageFile('a.png'), imageFile('b.png')])
    cancelImport()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(rows()).toHaveLength(0)
    expect(screen.getByTestId('creator-unsaved').getAttribute('data-session-dirty')).toBe('false')
  })

  it('§23 dropping only non-image files shows no dialog, just feedback', () => {
    open()
    const txt = new File(['hello'], 'notes.txt', { type: 'text/plain' })
    drop([txt])
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(alertText()).toContain('読み込める画像がありません。')
    expect(rows()).toHaveLength(0)
  })
})

// --- import ON / OFF -----------------------------------------------

describe('9C-6 — import', () => {
  it('§A confirm creates one Card per image, appended, count 0', async () => {
    open()
    drop([imageFile('one.png'), imageFile('two.png'), imageFile('three.png')])
    confirmImport()
    await waitFor(() => expect(rows()).toHaveLength(3))

    const names = within(cardListRegion())
      .getAllByLabelText(/^カード名 \d+$/)
      .map((i) => (i as HTMLInputElement).value)
    expect(names).toEqual(['one', 'two', 'three'])
    // Stage 9C-8 — imported image Cards start at deck count 0.
    for (const c of within(cardListRegion()).getAllByTestId('selected-count')) {
      expect(c.textContent).toBe('0')
    }
    expect(within(cardListRegion()).getByTestId('card-list-deck-total').textContent).toContain(
      '合計 0枚',
    )
    expect(alertText()).toContain('3枚のカードを追加しました。')
  })

  it('§5 §11 checkbox ON → canvas takes the image ratio, NOT the default Template 744×1039', async () => {
    open()
    drop([imageFile('wide.png', 1200, 800)]) // landscape → 1039×693
    confirmImport()
    await waitFor(() => expect(rowThumbs()).toHaveLength(1))
    const thumb = rowThumbs()[0]
    expect(thumb.getAttribute('data-has-layout')).toBe('true')
    expect(thumb.getAttribute('data-plan-width')).toBe('1039')
    expect(thumb.getAttribute('data-plan-height')).toBe('693')
  })

  it('§12 checkbox OFF → canvas fixed 744×1039', async () => {
    open()
    drop([imageFile('wide.png', 1200, 800)])
    fireEvent.click(fitCheckbox()) // turn it off
    confirmImport()
    await waitFor(() => expect(rowThumbs()).toHaveLength(1))
    const thumb = rowThumbs()[0]
    expect(thumb.getAttribute('data-has-layout')).toBe('true')
    expect(thumb.getAttribute('data-plan-width')).toBe('744')
    expect(thumb.getAttribute('data-plan-height')).toBe('1039')
  })

  it('§18 §19 §22 partial success: order kept, both counts reported', async () => {
    open()
    drop([imageFile('A.png'), brokenImageFile('B.png'), imageFile('C.png')])
    confirmImport()
    await waitFor(() => expect(rows()).toHaveLength(2))
    const names = within(cardListRegion())
      .getAllByLabelText(/^カード名 \d+$/)
      .map((i) => (i as HTMLInputElement).value)
    expect(names).toEqual(['A', 'C'])
    expect(alertText()).toContain('2枚のカードを追加しました。1枚は追加できませんでした。')
  })

  it('stays on the Card list after import (no auto-navigation to the editor)', async () => {
    open()
    drop([imageFile('a.png')])
    confirmImport()
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(cardListRegion()).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Card editor' })).toBeNull()
  })
})

// --- drag affordance & busy --------------------------------------

describe('9C-6 — drag affordance and busy guard', () => {
  const NOTE = '画像は「画像を一括追加」またはドラッグ＆ドロップで追加できます（PNG / JPEG）'
  const HINT = '画像をドロップしてカードを追加'

  it('f/u1 §1 the Card list always shows the D&D note with the supported formats', () => {
    open()
    expect(within(cardListRegion()).getByText(NOTE)).toBeTruthy()
    // the note reads as plain helper text, not an emphasised live hint
    expect(within(cardListRegion()).queryByText(HINT)).toBeNull()
  })

  it('f/u1 §2 §3 a file drag swaps the note for the emphasised hint, then swaps back', () => {
    open()
    dragOver([imageFile('a.png')])
    expect(within(cardListRegion()).getByText(HINT)).toBeTruthy()
    expect(within(cardListRegion()).queryByText(NOTE)).toBeNull() // not both at once

    fireEvent.dragLeave(cardListRoot(), { dataTransfer: { types: ['Files'] } })
    expect(within(cardListRegion()).getByText(NOTE)).toBeTruthy()
    expect(within(cardListRegion()).queryByText(HINT)).toBeNull()
  })

  it('f/u1 §4 a drag that carries no files does not switch to the hint', () => {
    open()
    fireEvent.dragOver(cardListRoot(), { dataTransfer: { types: ['text/plain'] } })
    expect(within(cardListRegion()).getByText(NOTE)).toBeTruthy()
    expect(within(cardListRegion()).queryByText(HINT)).toBeNull()
  })

  it('§25 a second drop while the confirmation is open is ignored (no duplicate dialog)', () => {
    open()
    drop([imageFile('a.png')])
    drop([imageFile('b.png'), imageFile('c.png')])
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(within(dialog()).getByText('この画像を読み込みますか？')).toBeTruthy()
  })
})

// --- follow-up fix 2: file picker into the same flow --------------

describe('9C-6 f/u2 — 「画像を一括追加」file picker', () => {
  it('§1 §2 §3 §4 the button sits in the card ops; its input is multiple + PNG/JPEG', () => {
    open()
    const button = bulkAddButton()
    expect(within(cardListRegion()).getByRole('group', { name: 'カード操作' }).contains(button)).toBe(
      true,
    )
    const input = button.parentElement!.querySelector('input[type="file"]') as HTMLInputElement
    expect(input.multiple).toBe(true)
    expect(input.accept).toMatch(/image\/png/)
    expect(input.accept).toMatch(/image\/jpeg/)
  })

  it('§5 one picked file → "この画像を読み込みますか？" (same dialog as a drop)', () => {
    open()
    pickImages([imageFile('a.png')])
    expect(within(dialog()).getByText('この画像を読み込みますか？')).toBeTruthy()
    expect(fitCheckbox().checked).toBe(true) // §7 default on
  })

  it('§6 three picked files → "3枚の画像を読み込みますか？"', () => {
    open()
    pickImages([imageFile('a.png'), imageFile('b.png'), imageFile('c.png')])
    expect(within(dialog()).getByText('3枚の画像を読み込みますか？')).toBeTruthy()
  })

  it('§8 Cancel is a complete no-op', () => {
    open()
    pickImages([imageFile('a.png')])
    cancelImport()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(rows()).toHaveLength(0)
    expect(screen.getByTestId('creator-unsaved').getAttribute('data-session-dirty')).toBe('false')
  })

  it('§9 §10 §12 Confirm runs the shared import — ordered custom Cards, count 0', async () => {
    open()
    pickImages([imageFile('one.png'), imageFile('two.png')])
    confirmImport()
    await waitFor(() => expect(rows()).toHaveLength(2))
    const names = within(cardListRegion())
      .getAllByLabelText(/^カード名 \d+$/)
      .map((i) => (i as HTMLInputElement).value)
    expect(names).toEqual(['one', 'two'])
    for (const thumb of rowThumbs()) {
      expect(thumb.getAttribute('data-has-layout')).toBe('true') // customLayout, not the default Template
    }
    expect(alertText()).toContain('2枚のカードを追加しました。')
  })

  it('§13 checkbox OFF → 744×1039 (same as a drop)', async () => {
    open()
    pickImages([imageFile('wide.png', 1200, 800)])
    fireEvent.click(fitCheckbox())
    confirmImport()
    await waitFor(() => expect(rowThumbs()).toHaveLength(1))
    expect(rowThumbs()[0].getAttribute('data-plan-width')).toBe('744')
    expect(rowThumbs()[0].getAttribute('data-plan-height')).toBe('1039')
  })

  it('§11 partial success reports both counts', async () => {
    open()
    pickImages([imageFile('A.png'), brokenImageFile('B.png'), imageFile('C.png')])
    confirmImport()
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(alertText()).toContain('2枚のカードを追加しました。1枚は追加できませんでした。')
  })

  it('§14 the same file can be picked again — the input resets so change re-fires', async () => {
    open()
    pickImages([imageFile('same.png')])
    confirmImport()
    await waitFor(() => expect(rows()).toHaveLength(1))

    const input = bulkAddButton().parentElement!.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement
    expect(input.value).toBe('') // reset after selection

    pickImages([imageFile('same.png')])
    expect(within(dialog()).getByText('この画像を読み込みますか？')).toBeTruthy()
  })

  it('§15 while the confirmation is open the button is disabled', () => {
    open()
    pickImages([imageFile('a.png')])
    expect(bulkAddButton().disabled).toBe(true)
  })
})

// --- regression: ordinary Card editor image flow is untouched ----

describe('9C-6 — ordinary image add/replace is unaffected', () => {
  it('§26 replacing a Card image in the editor does not resize the canvas', async () => {
    open()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
    const editor = screen.getByRole('region', { name: 'Card editor' })
    // default Template card: 744×1039, still on the Template
    expect(within(editor).getByTestId('card-editor-layout-kind').textContent).toBe('Standard Card')

    fireEvent.change(within(editor).getByLabelText('画像'), {
      target: { files: [imageFile('huge.png', 1600, 600)] },
    })
    await waitFor(() =>
      expect(within(editor).getByTestId('card-image-name').textContent).toBe('huge.png'),
    )
    // §27 still on its Template, canvas unchanged
    expect(within(editor).getByTestId('card-editor-layout-kind').textContent).toBe('Standard Card')
    const canvas = within(editor).getByTestId('creator-preview-canvas')
    expect(canvas.getAttribute('data-plan-width')).toBe('744')
    expect(canvas.getAttribute('data-plan-height')).toBe('1039')
  })
})
