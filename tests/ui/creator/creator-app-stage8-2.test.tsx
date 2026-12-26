/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { CreatorRuntime } from '../../../src/creator'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import { useCommittableSession } from './sessionHarness'

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** Deterministic ids first, then unique valid UUID v4s so the queue never runs dry. */
function queueRuntime(...ids: string[]): Partial<CreatorRuntime> {
  let index = 0
  return {
    createUuid: () => {
      if (index < ids.length) return ids[index++]
      const n = (index++).toString(16).padStart(12, '0')
      return `0e0e0e0e-0000-4000-8000-${n}`
    },
    now: () => new Date('2026-09-06T00:00:00.000Z'),
  }
}

function Harness({ runtime }: { runtime: Partial<CreatorRuntime> }) {
  const { session, commitSession } = useCommittableSession()
  return <CreatorApp session={session} commitSession={commitSession} runtime={runtime} />
}

function renderCreator(): void {
  render(<Harness runtime={queueRuntime()} />)
  fireEvent.click(screen.getByRole('button', { name: '編集' }))
}

function cardListRegion(): HTMLElement {
  return screen.getByRole('region', { name: 'Card list' })
}
function templatesRegion(): HTMLElement {
  return screen.getByRole('region', { name: 'Templates' })
}
function templateEditorRegion(): HTMLElement {
  return screen.getByRole('region', { name: 'Template editor' })
}
function cardEditorRegion(): HTMLElement {
  return screen.getByRole('region', { name: 'Card editor' })
}
function backToList(): void {
  fireEvent.click(screen.getByRole('button', { name: '← カード一覧' }))
}

function addColumn(label: string): void {
  const region = cardListRegion()
  fireEvent.click(within(region).getByRole('button', { name: '＋ 項目を追加' }))
  fireEvent.change(within(region).getByLabelText('新しい項目名'), { target: { value: label } })
  fireEvent.click(within(region).getByRole('button', { name: '追加' }))
}

function columnHeader(name: RegExp): HTMLElement {
  return within(cardListRegion()).getByRole('columnheader', { name })
}

describe('CreatorApp Stage 8-2 — Project Fields as card-list columns', () => {
  it('adds a column, renames its header, and deletes it (cascade)', () => {
    renderCreator()
    addColumn('効果')
    expect(columnHeader(/効果/)).toBeTruthy()

    fireEvent.click(within(columnHeader(/効果/)).getByRole('button', { name: '「効果」の項目名を変更' }))
    fireEvent.change(within(cardListRegion()).getByLabelText('項目名'), { target: { value: 'コスト' } })
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '保存' }))
    expect(columnHeader(/コスト/)).toBeTruthy()

    vi.stubGlobal('confirm', vi.fn(() => true))
    fireEvent.click(within(columnHeader(/コスト/)).getByRole('button', { name: '「コスト」の項目を削除' }))
    expect(within(cardListRegion()).queryByRole('columnheader', { name: /コスト/ })).toBeNull()
  })

  it('keeps the column when the delete confirmation is declined', () => {
    renderCreator()
    addColumn('効果')
    vi.stubGlobal('confirm', vi.fn(() => false))
    fireEvent.click(within(columnHeader(/効果/)).getByRole('button', { name: '「効果」の項目を削除' }))
    expect(columnHeader(/効果/)).toBeTruthy()
  })
})

describe('CreatorApp Stage 8-2 — default Template + Template↔Card', () => {
  function newTemplate(): void {
    fireEvent.click(within(templatesRegion()).getByRole('button', { name: 'テンプレートを追加' }))
  }

  it('marks a Template as default and shows the ★ badge in its editor', () => {
    renderCreator()
    newTemplate()
    const editor = templateEditorRegion()
    expect(within(editor).getByTestId('template-default-state').textContent).toBe('')

    fireEvent.click(within(editor).getByRole('button', { name: 'デフォルトに設定' }))
    expect(within(editor).getByTestId('template-default-state').textContent).toBe('★ デフォルト')
    expect(within(editor).getByRole('button', { name: 'デフォルトを解除' })).toBeTruthy()

    backToList()
    expect(within(templatesRegion()).getByText('★ デフォルト')).toBeTruthy()
  })

  it('creates a Card from a Template with deck count 0 and no "None" wording', () => {
    renderCreator()
    newTemplate()
    fireEvent.click(
      within(templateEditorRegion()).getByRole('button', { name: 'このテンプレートでカード作成' }),
    )

    // The new card opens in its editor; the layout control never says "None".
    const select = within(cardEditorRegion()).getByLabelText('テンプレート') as HTMLSelectElement
    expect(
      within(select).getByRole('option', {
        name: 'テンプレートを使用しない（画像をそのまま表示）',
      }),
    ).toBeTruthy()
    expect(within(select).queryByRole('option', { name: 'None' })).toBeNull()

    backToList()
    expect(within(cardListRegion()).getByTestId('selected-count').textContent).toBe('0')
  })

  it('creates a Template from the selected Card', () => {
    renderCreator()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
    fireEvent.click(
      within(cardEditorRegion()).getByRole('button', { name: 'このカードからテンプレートを作成' }),
    )
    expect(screen.getByRole('alert').textContent).toContain('テンプレートを作成しました')

    backToList()
    expect(within(templatesRegion()).queryByText('テンプレートがありません。')).toBeNull()
  })
})
