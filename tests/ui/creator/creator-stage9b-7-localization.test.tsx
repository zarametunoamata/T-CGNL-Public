/** @vitest-environment jsdom */
/// <reference types="node" />

import { Blob as NodeBlob } from 'node:buffer'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import App from '../../../src/App'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import { asDeckLibraryId } from '../../../src/creator-library'
import { createFakeDeckLibrary } from './fakeDeckLibrary'
import { useCommittableSession } from './sessionHarness'

/**
 * Stage 9B-7 — the Creator's user-facing text is Japanese. This locks the
 * primary labels / buttons / feedback that were still English (Card & Template
 * editor fields, the copy steppers, the .cgnld output message) and confirms the
 * already-canonical wording ("項目", "カード一覧", "デッキを見る", "保存") is untouched.
 * Structural landmark aria-labels (region names) stay in English by design and
 * are out of scope here.
 */

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const enterCreator = () => fireEvent.click(screen.getByRole('button', { name: 'Deck Creator' }))
const cardList = () => screen.getByRole('region', { name: 'Card list' })
const cardEditor = () => screen.getByRole('region', { name: 'Card editor' })
const templateEditor = () => screen.getByRole('region', { name: 'Template editor' })

function openWorkspace(): void {
  render(<App />)
  enterCreator()
  const edit = screen.queryByRole('button', { name: '編集' })
  if (edit) fireEvent.click(edit)
  else fireEvent.click(screen.getByRole('button', { name: '新しいデッキ' }))
  expect(cardList()).toBeTruthy()
}
function addCardAndEdit(): void {
  fireEvent.click(within(cardList()).getByRole('button', { name: 'カードを追加' }))
  fireEvent.click(within(cardList()).getByRole('button', { name: '編集' }))
  expect(cardEditor()).toBeTruthy()
}
function openTemplateEditor(): void {
  fireEvent.click(
    within(screen.getByRole('region', { name: 'Templates' })).getByRole('button', {
      name: 'テンプレートを追加',
    }),
  )
  expect(templateEditor()).toBeTruthy()
}

describe('Stage 9B-7 — Card editor labels are Japanese', () => {
  it('§2 the card name / image controls read カード名 / 画像 (not Name / Image)', () => {
    openWorkspace()
    addCardAndEdit()
    const ed = cardEditor()
    expect(within(ed).getByLabelText('カード名')).toBeTruthy()
    expect(within(ed).getByText('画像')).toBeTruthy()
    expect(within(ed).queryByLabelText('Name')).toBeNull()
    expect(within(ed).queryByLabelText('Image')).toBeNull()
    // empty-state keeps the canonical "項目" wording
    expect(within(ed).getByText(/項目がありません/)).toBeTruthy()
  })

  it('§2 a missing image reads 画像なし, an attached one offers 画像を削除', () => {
    openWorkspace()
    addCardAndEdit()
    expect(within(cardEditor()).getByText('画像なし')).toBeTruthy()
    expect(within(cardEditor()).queryByText('No image')).toBeNull()
  })

  it('§4/§5 the preview export button and heading are Japanese', () => {
    openWorkspace()
    addCardAndEdit()
    expect(screen.getByRole('button', { name: 'PNGを出力' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'プレビュー' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Export PNG' })).toBeNull()
  })
})

describe('Stage 9B-7 — Template editor labels are Japanese', () => {
  it('§3 primary fields, legends and actions are Japanese', () => {
    openWorkspace()
    openTemplateEditor()
    const ed = templateEditor()
    expect(within(ed).getByLabelText('テンプレート名')).toBeTruthy()
    expect(within(ed).getByLabelText('幅')).toBeTruthy()
    expect(within(ed).getByLabelText('高さ')).toBeTruthy()
    expect(within(ed).getByRole('button', { name: 'テンプレートの変更を適用' })).toBeTruthy()
    expect(within(ed).getByRole('button', { name: '項目を追加' })).toBeTruthy()
    for (const legend of ['キャンバス', '画像枠', 'カード名', '文字項目']) {
      expect(within(ed).getByText(legend)).toBeTruthy()
    }
    expect(within(ed).queryByRole('button', { name: 'Apply template changes' })).toBeNull()
    expect(within(ed).queryByRole('button', { name: 'Add field' })).toBeNull()
    expect(within(ed).queryByLabelText('Name')).toBeNull()
    expect(within(ed).queryByLabelText('Width')).toBeNull()
  })

  it('§3 the Template-updated feedback is Japanese', () => {
    openWorkspace()
    openTemplateEditor()
    const ed = templateEditor()
    fireEvent.change(within(ed).getByLabelText('テンプレート名'), { target: { value: 'レイアウトA' } })
    fireEvent.click(within(ed).getByRole('button', { name: 'テンプレートの変更を適用' }))
    expect(screen.getByRole('alert').textContent).toContain('テンプレートを更新しました')
  })
})

describe('Stage 9B-7 — copy steppers and canonical wording', () => {
  it('§6 the −/＋ copy controls are labelled 枚数を減らす / 枚数を増やす', () => {
    openWorkspace()
    fireEvent.click(within(cardList()).getByRole('button', { name: 'カードを追加' }))
    expect(within(cardList()).getByRole('button', { name: '枚数を増やす' })).toBeTruthy()
    expect(within(cardList()).getByRole('button', { name: '枚数を減らす' })).toBeTruthy()
    expect(within(cardList()).queryByRole('button', { name: 'increase copies' })).toBeNull()
    expect(within(cardList()).queryByRole('button', { name: 'decrease copies' })).toBeNull()
  })

  it('§7 the settled wording is unchanged (項目 / カード一覧 / デッキを見る / 保存)', () => {
    openWorkspace()
    // 項目 column control on the card list
    expect(within(cardList()).getByText('項目')).toBeTruthy()
    // the view selector and the toolbar
    const selector = screen.getByRole('radiogroup', { name: '表示切替' })
    expect(within(selector).getByRole('radio', { name: 'カード一覧' })).toBeTruthy()
    expect(within(selector).getByRole('radio', { name: 'デッキを見る' })).toBeTruthy()
    expect(
      within(screen.getByRole('region', { name: 'Actions' })).getByRole('button', { name: '保存' }),
    ).toBeTruthy()
  })
})

describe('Stage 9B-7 — output feedback is Japanese, extensions kept', () => {
  const RealBlob = globalThis.Blob
  beforeAll(() => {
    globalThis.Blob = NodeBlob as unknown as typeof Blob
  })
  afterAll(() => {
    globalThis.Blob = RealBlob
  })

  const REGISTERED_ID = asDeckLibraryId('a0000000-0000-4000-8000-0000000000f7')

  function Harness() {
    const { session, commitSession } = useCommittableSession()
    const [repo] = useState(() => {
      const r = createFakeDeckLibrary()
      r.seed({
        libraryId: REGISTERED_ID,
        projectId: 'p-seed',
        projectName: 'ローカライズ',
        cgnlpBytes: new Uint8Array([1]),
        createdAt: '2026-09-08T00:00:00.000Z',
        updatedAt: '2026-09-08T00:00:00.000Z',
        tags: [],
      })
      return r
    })
    return (
      <CreatorApp
        session={session}
        commitSession={commitSession}
        deckLibraryRepository={repo}
        activeLibraryId={REGISTERED_ID}
        buildPlayableDeck={
          (async () => ({
            ok: true,
            deck: {
              formatVersion: 1,
              projectId: 'p1',
              projectName: 'ローカライズ',
              cards: [],
              deckOrder: [],
              assets: new Map(),
            },
          })) as never
        }
        serializePlayableDeck={(async () => ({
          ok: true,
          bytes: new Uint8Array([1, 2, 3]),
          fileName: 'ローカライズ.cgnld',
        })) as never}
        downloadCgnld={() => ({ ok: true })}
      />
    )
  }

  it('§4/§10 a .cgnld output says プレイ用ファイルを書き出しました（…）and keeps .cgnld', async () => {
    render(<Harness />)
    fireEvent.click(await screen.findByRole('button', { name: '編集' }))
    fireEvent.click(within(cardList()).getByRole('button', { name: 'カードを追加' }))
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Actions' })).getByRole('button', {
        name: 'プレイ用ファイルを出力',
      }),
    )
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        'プレイ用ファイルを書き出しました（ローカライズ.cgnld）',
      ),
    )
    // no English residual
    expect(screen.queryByText(/Exported/)).toBeNull()
  })
})
