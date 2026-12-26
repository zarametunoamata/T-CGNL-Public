/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import App from '../../../src/App'
import { pngFile } from './imageFixtures'

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function enterCreator(): void {
  fireEvent.click(screen.getByRole('button', { name: 'Deck Creator' }))
}

function backToPlay(): void {
  fireEvent.click(screen.getByRole('button', { name: 'Core play table' }))
}

function openCardList(): void {
  // No workspace yet -> start one; otherwise step back in via the pseudo/active row.
  const edit = screen.queryByRole('button', { name: '編集' })
  if (edit) fireEvent.click(edit)
  else fireEvent.click(screen.getByRole('button', { name: '新しいデッキ' }))
}

function cardListRegion(): HTMLElement {
  return screen.getByRole('region', { name: 'Card list' })
}
function cardEditorRegion(): HTMLElement {
  return screen.getByRole('region', { name: 'Card editor' })
}
function backToList(): void {
  fireEvent.click(screen.getByRole('button', { name: '← カード一覧' }))
}

describe('App view switch — Creator session lives in App', () => {
  it('Case A/B — Creator edits and a confirmed name survive Play ⇄ Creator', () => {
    render(<App initialSurface="developer" />)

    enterCreator()
    openCardList()
    fireEvent.click(screen.getByRole('button', { name: 'カードを追加' }))
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
    fireEvent.change(screen.getByLabelText('カード名'), { target: { value: 'Bandit' } })
    backToList()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '枚数を増やす' }))
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '枚数を増やす' }))
    const projectName = screen.getByLabelText('デッキ名')
    fireEvent.change(projectName, { target: { value: 'Round-trip Deck' } })
    fireEvent.blur(projectName)
    expect(screen.getByRole('status').textContent).toBe('デッキライブラリに未保存')

    backToPlay()
    expect(screen.getByRole('button', { name: 'Draw' })).toBeTruthy()
    expect(screen.queryByText('Bandit')).toBeNull()

    enterCreator()
    openCardList()
    expect(within(cardListRegion()).getByDisplayValue('Bandit')).toBeTruthy()
    expect(within(cardListRegion()).getByTestId('selected-count').textContent).toBe('2')
    expect(screen.getByRole('status').textContent).toBe('デッキライブラリに未保存')
    expect((screen.getByLabelText('デッキ名') as HTMLInputElement).value).toBe('Round-trip Deck')
    expect(screen.getByTestId('creator-unsaved').getAttribute('data-project-name')).toBe('Round-trip Deck')
  })

  it('Case E — Play Table state survives Play → Creator → Play', () => {
    render(<App initialSurface="developer" />)
    expect(screen.getByTestId('deck-count').textContent).toBe('4 cards')

    fireEvent.click(screen.getByRole('button', { name: 'Draw' }))
    fireEvent.click(screen.getByRole('button', { name: 'Draw' }))
    expect(screen.getByTestId('deck-count').textContent).toBe('2 cards')

    enterCreator()
    openCardList()
    fireEvent.click(screen.getByRole('button', { name: 'カードを追加' }))
    backToPlay()

    expect(screen.getByTestId('deck-count').textContent).toBe('2 cards')
    expect(screen.queryAllByLabelText(/^Board card /).length).toBe(2)

    enterCreator()
    openCardList()
    expect(within(cardListRegion()).getByPlaceholderText('（無名カード）')).toBeTruthy()
  })

  it('Stage 5 — image, template, field selection survive Play ⇄ Creator', async () => {
    render(<App initialSurface="developer" />)
    enterCreator()
    openCardList()
    fireEvent.click(screen.getByRole('button', { name: 'カードを追加' }))
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))

    fireEvent.change(screen.getByLabelText('画像'), {
      target: { files: [pngFile('sigil.png')] },
    })
    await waitFor(() => expect(screen.getByTestId('card-image-name').textContent).toBe('sigil.png'))

    backToList()
    const templatesSection = screen.getByRole('region', { name: 'Templates' })
    fireEvent.click(within(templatesSection).getByRole('button', { name: 'テンプレートを追加' }))
    const templateEditor = screen.getByRole('region', { name: 'Template editor' })
    fireEvent.click(within(templateEditor).getByRole('button', { name: '項目を追加' }))
    fireEvent.click(within(templateEditor).getByRole('button', { name: 'テンプレートの変更を適用' }))
    backToList()

    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
    const select = within(cardEditorRegion()).getByLabelText('テンプレート') as HTMLSelectElement
    const templateValue = (
      within(select).getByRole('option', { name: 'Standard Card 2' }) as HTMLOptionElement
    ).value
    fireEvent.change(select, { target: { value: templateValue } })

    const fieldInput = within(
      within(cardEditorRegion()).getByRole('group', { name: 'Card fields' }),
    ).getByLabelText('メモ1') as HTMLInputElement
    fireEvent.change(fieldInput, { target: { value: '9' } })

    backToPlay()
    enterCreator()
    openCardList()
    // A fresh Creator entry has no card selected — pick the row, then edit.
    fireEvent.click(within(cardListRegion()).getByLabelText(/^カード名 1$/).closest('tr') as HTMLElement)
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))

    expect(screen.getByTestId('card-image-name').textContent).toBe('sigil.png')
    const selectAfter = within(cardEditorRegion()).getByLabelText('テンプレート') as HTMLSelectElement
    expect(selectAfter.value).toBe(templateValue)
    const fieldAfter = within(
      within(cardEditorRegion()).getByRole('group', { name: 'Card fields' }),
    ).getByLabelText('メモ1') as HTMLInputElement
    expect(fieldAfter.value).toBe('9')
    expect(screen.getByRole('status').textContent).toBe('デッキライブラリに未保存')
  })
})
