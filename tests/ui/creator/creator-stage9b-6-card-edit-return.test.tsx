/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import App from '../../../src/App'
import { CreatorNavigation } from '../../../src/ui/creator/CreatorNavigation'
import type { CardContentId, TemplateId } from '../../../src/creator'

/**
 * Stage 9B-6 — a Card editor's "back" returns to the view it was opened from.
 * Card List → edit → Back → Card List; Deck View → edit → Back → Deck View.
 * The return view is fixed at entry (not recomputed from the live mode) and is
 * pure navigation UI state — it never resets the session / revision / dirty
 * flag and never touches the Stage 9B-4 busy contract. The Stage 9B-5 selector
 * follows naturally from the mode it lands on.
 */

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// --- helpers ---------------------------------------------------------------

const enterCreator = () => fireEvent.click(screen.getByRole('button', { name: 'Deck Creator' }))
const cardListRegion = () => screen.getByRole('region', { name: 'Card list' })
const deckViewRegion = () => screen.getByRole('region', { name: 'Deck view' })
const cardEditorRegion = () => screen.getByRole('region', { name: 'Card editor' })
const templateEditorRegion = () => screen.getByRole('region', { name: 'Template editor' })
const selector = () => screen.getByRole('radiogroup', { name: '表示切替' })
const viewRadio = (name: 'カード一覧' | 'デッキを見る') =>
  within(selector()).getByRole('radio', { name }) as HTMLInputElement
const unsaved = () => screen.getByTestId('creator-unsaved')
const backButton = () =>
  screen.getByRole('button', { name: /^← (カード一覧|デッキを見る)$/ }) as HTMLButtonElement

function startWorkspace(): void {
  render(<App />)
  enterCreator()
  const edit = screen.queryByRole('button', { name: '編集' })
  if (edit) fireEvent.click(edit)
  else fireEvent.click(screen.getByRole('button', { name: '新しいデッキ' }))
  expect(cardListRegion()).toBeTruthy()
}
function addCardWithOneCopy(): void {
  fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
  fireEvent.click(within(cardListRegion()).getByRole('button', { name: '枚数を増やす' }))
}
function goDeckView(): void {
  fireEvent.click(viewRadio('デッキを見る'))
  expect(deckViewRegion()).toBeTruthy()
}
function editFromCardList(): void {
  fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
  expect(cardEditorRegion()).toBeTruthy()
}
function editFromDeckView(): void {
  fireEvent.click(within(deckViewRegion()).getAllByRole('button', { name: /枚目）$/ })[0])
  fireEvent.click(within(deckViewRegion()).getByRole('button', { name: 'このカードを編集' }))
  expect(cardEditorRegion()).toBeTruthy()
}

// --- core: back returns to the origin view -------------------------------

describe('Stage 9B-6 — Card edit returns to the view it was opened from', () => {
  it('§1 Card List → Card edit → Back → Card List', () => {
    startWorkspace()
    addCardWithOneCopy()
    editFromCardList()
    expect(backButton().textContent).toBe('← カード一覧')

    fireEvent.click(backButton())
    expect(cardListRegion()).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Deck view' })).toBeNull()
  })

  it('§2 Deck View → Card edit → Back → Deck View', () => {
    startWorkspace()
    addCardWithOneCopy()
    goDeckView()
    editFromDeckView()
    expect(backButton().textContent).toBe('← デッキを見る')

    fireEvent.click(backButton())
    expect(deckViewRegion()).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Card list' })).toBeNull()
  })

  it('§3 after a Deck-View-origin Back the selector shows デッキを見る', () => {
    startWorkspace()
    addCardWithOneCopy()
    goDeckView()
    editFromDeckView()
    fireEvent.click(backButton())

    expect(selector().getAttribute('data-active')).toBe('deck-view')
    expect(viewRadio('デッキを見る').checked).toBe(true)
    expect(viewRadio('カード一覧').checked).toBe(false)
  })

  it('§4 after a Card-List-origin Back the selector shows カード一覧', () => {
    startWorkspace()
    addCardWithOneCopy()
    editFromCardList()
    fireEvent.click(backButton())

    expect(selector().getAttribute('data-active')).toBe('card-list')
    expect(viewRadio('カード一覧').checked).toBe(true)
    expect(viewRadio('デッキを見る').checked).toBe(false)
  })
})

// --- return target is fixed at entry ----------------------------------

describe('Stage 9B-6 — the return view is pinned at entry', () => {
  it('§5 editing the session inside the editor does not change where Back goes', () => {
    startWorkspace()
    addCardWithOneCopy()
    goDeckView()
    editFromDeckView()

    // a real edit while the editor is open
    fireEvent.change(within(cardEditorRegion()).getByLabelText('カード名'), {
      target: { value: '英雄' },
    })
    expect(unsaved().getAttribute('data-session-dirty')).toBe('true')
    // back still points at — and returns to — the deck view
    expect(backButton().textContent).toBe('← デッキを見る')
    fireEvent.click(backButton())
    expect(deckViewRegion()).toBeTruthy()
  })

  it('§6 Back is navigation only — no session / revision / dirty reset', () => {
    startWorkspace()
    addCardWithOneCopy()
    // one real edit so there is dirty state to preserve
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
    fireEvent.change(within(cardEditorRegion()).getByLabelText('カード名'), { target: { value: 'A' } })
    fireEvent.click(backButton()) // -> card list
    goDeckView()
    editFromDeckView()

    const revisionBefore = unsaved().getAttribute('data-revision')
    const dirtyBefore = unsaved().getAttribute('data-session-dirty')
    const statusBefore = screen.getByRole('status').textContent

    fireEvent.click(backButton()) // -> deck view

    expect(unsaved().getAttribute('data-revision')).toBe(revisionBefore)
    expect(unsaved().getAttribute('data-session-dirty')).toBe(dirtyBefore)
    expect(screen.getByRole('status').textContent).toBe(statusBefore)
  })

  it('§7 the edited Card stays selected after a Deck-View-origin Back', () => {
    startWorkspace()
    addCardWithOneCopy()
    goDeckView()
    editFromDeckView()
    fireEvent.click(backButton()) // -> deck view
    // step across to the list; the card opened for editing is still the selection
    fireEvent.click(viewRadio('カード一覧'))
    const rows = within(cardListRegion()).getAllByRole('row', { name: /を選択$/ })
    expect(rows).toHaveLength(1)
    expect(rows[0].getAttribute('data-selected')).toBe('true')
  })

  it('§9 entering / leaving the editor never flips the global pending flag', () => {
    startWorkspace()
    addCardWithOneCopy()
    goDeckView()
    expect(unsaved().getAttribute('data-pending')).toBe('idle')
    editFromDeckView()
    expect(unsaved().getAttribute('data-pending')).toBe('idle')
    fireEvent.click(backButton())
    expect(unsaved().getAttribute('data-pending')).toBe('idle')
  })
})

// --- Template editor back is untouched --------------------------------

describe('Stage 9B-6 — Template editor back contract is unchanged', () => {
  it('§8 Card List → Template edit → Back → Card List (still ← カード一覧)', () => {
    startWorkspace()
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Templates' })).getByRole('button', {
        name: 'テンプレートを追加',
      }),
    )
    expect(templateEditorRegion()).toBeTruthy()
    const back = screen.getByRole('button', { name: /^← / }) as HTMLButtonElement
    expect(back.textContent).toBe('← カード一覧')
    fireEvent.click(back)
    expect(cardListRegion()).toBeTruthy()
  })
})

// --- CreatorNavigation rendering contract ----------------------------

describe('Stage 9B-6 — editor back link reflects the recorded return view', () => {
  const CARD_ID = 'c0000000-0000-4000-8000-000000000001' as CardContentId

  it('§10 a card editor with returnTo:deck-view backs to the deck view; default backs to the card list', () => {
    const onNavigate = vi.fn()
    const { rerender } = render(
      <CreatorNavigation
        mode={{ kind: 'editor', target: { kind: 'card', cardContentId: CARD_ID }, returnTo: 'deck-view' }}
        busy={false}
        projectName="Deck"
        onNavigate={onNavigate}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '← デッキを見る' }))
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: 'deck-view' })

    rerender(
      <CreatorNavigation
        mode={{ kind: 'editor', target: { kind: 'card', cardContentId: CARD_ID }, returnTo: 'card-list' }}
        busy={false}
        projectName="Deck"
        onNavigate={onNavigate}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '← カード一覧' }))
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: 'card-list' })

    // no recorded return view (Template editor, or an old card editor) → card list
    rerender(
      <CreatorNavigation
        mode={{ kind: 'editor', target: { kind: 'template', templateId: 't1' as TemplateId } }}
        busy={false}
        projectName="Deck"
        onNavigate={onNavigate}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '← カード一覧' }))
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: 'card-list' })
  })
})
