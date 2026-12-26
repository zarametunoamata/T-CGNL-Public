/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { CreatorRuntime } from '../../../src/creator'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import { type CreatorSession } from '../../../src/ui/creator/creatorSession'
import { useCommittableSession } from './sessionHarness'

/**
 * Stage 8-6A — final UI / flow polish. One integration test walks every α
 * transition once and checks that Project state, selection and dirty stay sane;
 * the rest lock in the wording residuals this stage fixed.
 */

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function queueRuntime(): Partial<CreatorRuntime> {
  let index = 0
  return {
    createUuid: () => {
      const n = (index++).toString(16).padStart(12, '0')
      return `08a608a6-0000-4000-8000-${n}`
    },
    now: () => new Date('2026-09-08T00:00:00.000Z'),
  }
}

function Harness({
  runtime,
  commitSpy,
}: {
  runtime: Partial<CreatorRuntime>
  commitSpy?: (expected: CreatorSession, next: CreatorSession) => void
}) {
  const { session, commitSession } = useCommittableSession()
  const commit = (expected: CreatorSession, next: CreatorSession): boolean => {
    commitSpy?.(expected, next)
    return commitSession(expected, next)
  }
  return <CreatorApp session={session} commitSession={commit} runtime={runtime} />
}

function renderApp(commitSpy?: (expected: CreatorSession, next: CreatorSession) => void): void {
  render(<Harness runtime={queueRuntime()} commitSpy={commitSpy} />)
}

// Stage 9B-5: the view selector is a radiogroup; back / edit links stay
// buttons. Resolve whichever role carries the name.
const nav = (name: string) =>
  fireEvent.click(screen.queryByRole('button', { name }) ?? screen.getByRole('radio', { name }))
const deckListRegion = () => screen.getByRole('region', { name: 'Deck list' })
const cardListRegion = () => screen.getByRole('region', { name: 'Card list' })
const cardEditorRegion = () => screen.getByRole('region', { name: 'Card editor' })
const deckViewRegion = () => screen.getByRole('region', { name: 'Deck view' })
const templatesRegion = () => screen.getByRole('region', { name: 'Templates' })
const toolbar = () => within(cardListRegion()).getByRole('group', { name: 'カード操作' })
const dirtyFlag = () =>
  screen.getByTestId('creator-unsaved').getAttribute('data-session-dirty')

describe('Stage 8-6A — one full pass through every α transition', () => {
  it('deck list → open → card list → edit → make Template → card from Template → deck view → edit → back', () => {
    const commitSpy = vi.fn()
    renderApp(commitSpy)

    // 1. Deck list (the unregistered draft is the "deck" being worked on).
    expect(deckListRegion()).toBeTruthy()
    expect(dirtyFlag()).toBe('false')

    // 2. Open the deck -> card list. Pure navigation: nothing committed, still clean.
    nav('編集')
    expect(cardListRegion()).toBeTruthy()
    expect(commitSpy).not.toHaveBeenCalled()
    expect(dirtyFlag()).toBe('false')

    // 3. Add a Card and open its editor.
    fireEvent.click(within(toolbar()).getByRole('button', { name: 'カードを追加' }))
    expect(dirtyFlag()).toBe('true') // a real edit, not navigation
    fireEvent.click(within(toolbar()).getByRole('button', { name: '編集' }))
    expect(cardEditorRegion()).toBeTruthy()

    // 3a. The no-field empty state uses the user word "項目", never "共通フィールド".
    expect(within(cardEditorRegion()).getByText(/項目がありません/)).toBeTruthy()
    expect(within(cardEditorRegion()).queryByText(/共通フィールド/)).toBeNull()

    // 4. Name the Card, then capture it as a Template.
    fireEvent.change(within(cardEditorRegion()).getByLabelText('カード名'), {
      target: { value: '英雄' },
    })
    fireEvent.change(within(cardEditorRegion()).getByLabelText('新しいテンプレート名'), {
      target: { value: '英雄フレーム' },
    })
    fireEvent.click(
      within(cardEditorRegion()).getByRole('button', { name: 'このカードからテンプレートを作成' }),
    )
    expect(screen.getByRole('alert').textContent).toContain('テンプレートを作成しました')

    // 5. Back to the card list; make a new Card from that Template.
    nav('← カード一覧')
    expect(cardListRegion()).toBeTruthy()
    const tRow = within(templatesRegion()).getByText('英雄フレーム').closest('tr') as HTMLElement
    fireEvent.click(within(tRow).getByRole('button', { name: 'このテンプレートでカード作成' }))
    // Two Cards now; the new one is selected.
    const rows = within(cardListRegion()).getAllByRole('row', { name: /を選択$/ })
    expect(rows).toHaveLength(2)
    expect(rows[1].getAttribute('data-selected')).toBe('true')

    // Give the first Card a copy so the deck view has something to show.
    fireEvent.click(
      within(cardListRegion()).getAllByRole('button', { name: '枚数を増やす' })[0],
    )

    // 6. Deck view — one cell for the count-1 Card; total reads 1.
    nav('デッキを見る')
    expect(deckViewRegion()).toBeTruthy()
    expect(within(deckViewRegion()).getByTestId('deck-view-total').textContent).toBe('合計 1 枚')
    const cells = within(deckViewRegion()).getAllByRole('button', { name: /枚目）$/ })
    expect(cells).toHaveLength(1)

    // 7. Deck view -> Card editor via the enlarged preview.
    fireEvent.click(cells[0])
    fireEvent.click(within(deckViewRegion()).getByRole('button', { name: 'このカードを編集' }))
    expect(cardEditorRegion()).toBeTruthy()

    // 8. Back returns to the deck view it was opened from (Stage 9B-6), intact.
    nav('← デッキを見る')
    expect(deckViewRegion()).toBeTruthy()
    expect(within(deckViewRegion()).getByTestId('deck-view-total').textContent).toBe('合計 1 枚')
    // and the card list is still intact when we step over to it.
    nav('カード一覧')
    expect(cardListRegion()).toBeTruthy()
    expect(within(cardListRegion()).getAllByRole('row', { name: /を選択$/ })).toHaveLength(2)
    expect(within(cardListRegion()).getAllByTestId('selected-count')[0].textContent).toBe('1')

    // The Project never changed identity through the loop, and it is dirty only
    // because of the real edits (add Card, Template, count) — navigation added none.
    expect(dirtyFlag()).toBe('true')
    expect(screen.getByTestId('creator-unsaved').getAttribute('data-revision')).toBe('1')
  })

  it('a pure navigation lap (no edits) never dirties the session or commits', () => {
    const commitSpy = vi.fn()
    renderApp(commitSpy)

    nav('編集') // deck list -> card list
    nav('デッキを見る') // -> deck view
    nav('カード一覧') // -> card list
    nav('← デッキ一覧') // -> deck list
    nav('編集') // -> card list again

    expect(commitSpy).not.toHaveBeenCalled()
    expect(dirtyFlag()).toBe('false')
    expect(screen.getByRole('status').textContent).toBe('デッキライブラリに未保存')
  })

  it('the selected deck header shows a friendly placeholder for an unregistered Project', () => {
    renderApp()
    nav('編集')
    const bar = screen.getByRole('navigation', { name: 'Creator navigation' })
    expect(within(bar).getByText(/選択中のデッキ:/)).toBeTruthy()
    expect(within(bar).getByText('（名称未設定のデッキ）')).toBeTruthy()
  })

  it('the card editor keeps the no-template wording consistent with the rest of the UI', () => {
    renderApp()
    nav('編集')
    fireEvent.click(within(toolbar()).getByRole('button', { name: 'カードを追加' }))
    fireEvent.click(within(toolbar()).getByRole('button', { name: '編集' }))
    const select = within(cardEditorRegion()).getByLabelText('テンプレート') as HTMLSelectElement
    expect(
      within(select).getByRole('option', {
        name: 'テンプレートを使用しない（画像をそのまま表示）',
      }),
    ).toBeTruthy()
    // Switch to no-template: the layout-kind line uses the same phrase.
    fireEvent.change(select, { target: { value: '' } })
    expect(
      within(cardEditorRegion()).getByTestId('card-editor-layout-kind').textContent,
    ).toBe('テンプレートを使用しない（画像をそのまま表示）')
  })
})
