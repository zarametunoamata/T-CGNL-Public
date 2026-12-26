/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { MAX_ASSET_BYTES } from '../../../src/creator'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import { useCommittableSession } from './sessionHarness'
import { pngBytes } from './imageFixtures'

/**
 * Stage 9C-9 — the single-Asset size gate reaches both Bulk Image UI paths
 * (D&D and the "画像を一括追加" picker), since both feed one
 * `createSessionImageCards` pipeline. An oversized image never becomes a Card
 * or an Asset, the bytes are never read, and the UI does not crash.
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
function smallPng(name: string): File {
  const tail = [...name].map((c) => c.charCodeAt(0) & 0xff)
  return new File([pngBytes(200, 260, tail).slice().buffer as ArrayBuffer], name, {
    type: 'image/png',
  })
}
function oversizePng(name = 'huge.png') {
  const arrayBuffer = vi.fn(async () => new ArrayBuffer(0))
  const file = { type: 'image/png', name, size: MAX_ASSET_BYTES + 1, arrayBuffer } as unknown as File
  return { file, arrayBuffer }
}

const cardList = () => screen.getByRole('region', { name: 'Card list' })
const cardListRoot = () => document.querySelector('.creator-card-list') as HTMLElement
const rows = () => within(cardList()).queryAllByRole('row', { name: /を選択$/ })
const alertText = () => screen.queryByRole('alert')?.textContent ?? ''
const dialog = () => screen.getByRole('dialog')

function open(): void {
  render(<Harness />)
  const edit = screen.queryByRole('button', { name: '編集' })
  if (edit) fireEvent.click(edit)
  else fireEvent.click(screen.getByRole('button', { name: '新しいデッキ' }))
}
function drop(files: File[]): void {
  fireEvent.drop(cardListRoot(), { dataTransfer: { files, types: ['Files'] } })
}
function pickImages(files: File[]): void {
  const input = within(cardList())
    .getByRole('button', { name: '画像を一括追加' })
    .parentElement?.querySelector('input[type="file"]') as HTMLInputElement
  fireEvent.change(input, { target: { files } })
}
function confirmImport(): void {
  fireEvent.click(within(dialog()).getByRole('button', { name: '読み込む' }))
}

describe('9C-9 — oversized Bulk Image is rejected in both UI paths', () => {
  it('§E a dropped oversized image adds no Card, no Asset, reads no bytes, does not crash', async () => {
    const { file, arrayBuffer } = oversizePng()
    open()
    drop([file])
    confirmImport()
    await waitFor(() => expect(alertText()).toContain('画像を読み込めませんでした。'))
    expect(rows()).toHaveLength(0)
    expect(arrayBuffer).not.toHaveBeenCalled()
    expect(screen.getByTestId('creator-unsaved').getAttribute('data-session-dirty')).toBe('false')
  })

  it('§F the same oversized image from the file picker behaves identically', async () => {
    const { file, arrayBuffer } = oversizePng()
    open()
    pickImages([file])
    confirmImport()
    await waitFor(() => expect(alertText()).toContain('画像を読み込めませんでした。'))
    expect(rows()).toHaveLength(0)
    expect(arrayBuffer).not.toHaveBeenCalled()
  })

  it('§D/UI a mixed drop keeps the valid images and drops only the oversized one', async () => {
    const { file: big, arrayBuffer } = oversizePng('B.png')
    open()
    drop([smallPng('A.png'), big, smallPng('C.png')])
    confirmImport()
    await waitFor(() => expect(rows()).toHaveLength(2))
    const names = within(cardList())
      .getAllByLabelText(/^カード名 \d+$/)
      .map((i) => (i as HTMLInputElement).value)
    expect(names).toEqual(['A', 'C'])
    for (const c of within(cardList()).getAllByTestId('selected-count')) {
      expect(c.textContent).toBe('0')
    }
    expect(alertText()).toContain('2枚のカードを追加しました。1枚は追加できませんでした。')
    expect(arrayBuffer).not.toHaveBeenCalled()
  })

  it('Normal — a small image still imports at count 0 (unchanged)', async () => {
    open()
    drop([smallPng('ok.png')])
    confirmImport()
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(within(cardList()).getByTestId('selected-count').textContent).toBe('0')
  })
})
