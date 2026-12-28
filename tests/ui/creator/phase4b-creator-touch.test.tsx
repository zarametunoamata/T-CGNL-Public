/** @vitest-environment jsdom */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CreatorRuntime } from '../../../src/creator'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import type { CreatorSession } from '../../../src/ui/creator/creatorSession'
import { useCommittableSession } from './sessionHarness'

/**
 * Phase 4-B — the Creator on touch devices. jsdom has no layout and applies no
 * stylesheet, so overflow and sizes are checked in a real browser; these tests
 * cover the PC/touch split, what stays reachable, and that switching layout
 * (a rotation can do that) never drops what was typed.
 */

let touch = true
let mediaListeners: Set<() => void>
let scrolled: { readonly element: Element; readonly options: unknown }[]
let session: CreatorSession

beforeEach(() => {
  touch = true
  mediaListeners = new Set()
  scrolled = []
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.stubGlobal('confirm', () => true)
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return touch
    },
    addEventListener: (_: string, listener: () => void) => mediaListeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => mediaListeners.delete(listener),
  }))
  Element.prototype.scrollIntoView = function (this: Element, options?: unknown) {
    scrolled.push({ element: this, options })
  }
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
})

function Harness({ runtime }: { readonly runtime: Partial<CreatorRuntime> }) {
  const { session: current, commitSession } = useCommittableSession()
  const commit = (expected: CreatorSession, next: CreatorSession): boolean => {
    session = next
    return commitSession(expected, next)
  }
  return <CreatorApp session={current} commitSession={commit} runtime={runtime} />
}

function setTouch(next: boolean): void {
  touch = next
  act(() => mediaListeners.forEach((listener) => listener()))
}

const button = (name: string): HTMLElement => screen.getByRole('button', { name })
const press = (name: string): void => void fireEvent.click(button(name))
const type = (element: HTMLElement, value: string): void => {
  fireEvent.change(element, { target: { value } })
}
const rows = (): NodeListOf<HTMLElement> => document.querySelectorAll('.creator-card-row')
const ops = () => within(screen.getByRole('group', { name: 'カード操作' }))
const cardCount = (): number => session.project.cardOrder.length

/** A new deck on the card list, with named cards. */
function openDeck(...names: string[]): void {
  let index = 0
  render(
    <Harness
      runtime={{
        createUuid: () => `0d0d0d0d-0000-4000-8000-${(index++).toString(16).padStart(12, '0')}`,
        now: () => new Date('2026-12-29T00:00:00.000Z'),
      }}
    />,
  )
  press('編集') // the deck being made, on the Deck Library screen
  names.forEach((name, at) => {
    press('カードを追加')
    type(screen.getByLabelText(`カード名 ${at + 1}`), name)
  })
}
function addField(label: string): void {
  press('＋ 項目を追加')
  type(screen.getByLabelText('新しい項目名'), label)
  press('追加')
}
function editFirstCard(): void {
  fireEvent.click(rows()[0])
  fireEvent.click(ops().getByRole('button', { name: '編集' }))
}

describe('PC layout is unchanged', () => {
  it('has no touch class, no touch-only controls, and never scrolls on its own', () => {
    touch = false
    openDeck('A')
    addField('効果')
    expect(screen.getByRole('main').className).toBe('creator-app')
    expect(screen.queryByTestId('card-ops-target')).toBeNull()
    expect(screen.queryByText(/一覧を開く/)).toBeNull()
    expect(screen.queryByText('項目を管理')).toBeNull()
    expect(document.querySelector('.creator-template-table')).not.toBeNull()
    expect(
      ops()
        .getAllByRole('button')
        .map((each) => each.textContent),
    ).toEqual(['カードを追加', '画像を一括追加', '編集', '複製', '削除'])
    expect(ops().getByLabelText('0枚のカードは確認せず削除する')).toBeTruthy()

    editFirstCard()
    expect(document.querySelector('[data-dock]')).toBeNull()
    expect(document.querySelector('.creator-dock-controls')).toBeNull()
    press('← カード一覧')
    expect(scrolled).toEqual([])
  })
})

describe('Card list on a touch device', () => {
  it('names the card the pinned operations act on, and edits, duplicates and deletes it', () => {
    openDeck('ドラゴン', '')
    const target = screen.getByTestId('card-ops-target')
    expect(target.textContent).toBe('選択中: 2. （無名カード）')
    fireEvent.click(rows()[0])
    expect(target.textContent).toBe('選択中: 1. ドラゴン')
    fireEvent.click(ops().getByRole('button', { name: '複製' }))
    expect(cardCount()).toBe(3)
    fireEvent.click(ops().getByRole('button', { name: '削除' }))
    expect(cardCount()).toBe(2)
    expect(rows()[0].dataset.selected).toBe('true')
  })

  it('asks for a selection while there is none, with the operations disabled', () => {
    openDeck()
    expect(screen.getByTestId('card-ops-target').textContent).toBe('カードをタップして選択')
    for (const name of ['編集', '複製', '削除']) {
      expect(ops().getByRole<HTMLButtonElement>('button', { name }).disabled).toBe(true)
    }
  })

  it('changes counts from the row, and keeps bulk image import and the delete option', () => {
    openDeck('A')
    fireEvent.click(within(rows()[0]).getByLabelText('枚数を増やす'))
    fireEvent.click(within(rows()[0]).getByLabelText('枚数を増やす'))
    fireEvent.click(within(rows()[0]).getByLabelText('枚数を減らす'))
    expect(screen.getByTestId('card-list-deck-total').textContent).toBe('合計 1枚')
    expect(button('画像を一括追加')).toBeTruthy()
    expect(document.querySelector('.creator-card-options input[type=file][multiple]')).not.toBeNull()
    expect(screen.getByLabelText('0枚のカードは確認せず削除する')).toBeTruthy()
  })

  it('labels every Project Field in the row, and folds rename / delete away until asked', () => {
    openDeck('A')
    expect(screen.queryByText('項目を管理')).toBeNull()
    addField('効果')
    const cell = screen.getByLabelText('効果 1').closest('td')
    expect(cell?.dataset.label).toBe('効果')
    const table = document.querySelector<HTMLElement>('.creator-card-table')
    expect(table?.dataset.fieldsOpen).toBeUndefined()
    press('項目を管理')
    expect(table?.dataset.fieldsOpen).toBe('true')
    press('「効果」の項目名を変更')
    type(screen.getByLabelText('項目名'), '能力')
    fireEvent.submit(document.querySelector('.creator-col-rename')!)
    expect(screen.getByLabelText('能力 1').closest('td')?.dataset.label).toBe('能力')
  })

  it('folds the Templates away but shows how many there are', () => {
    openDeck()
    expect(document.querySelector('.creator-template-table')).toBeNull()
    press('一覧を開く（1）')
    press('このテンプレートでカード作成')
    expect(cardCount()).toBe(1)
    press('閉じる')
    expect(document.querySelector('.creator-template-table')).toBeNull()
  })

  it('brings a newly added card into view, and not again on a layout change', () => {
    openDeck('A')
    const input = screen.getByLabelText('カード名 1')
    expect(scrolled.at(-1)).toEqual({ element: input, options: { block: 'center' } })
    const count = scrolled.length
    setTouch(false)
    setTouch(true)
    expect(scrolled).toHaveLength(count)
  })
})

describe('Moving between screens on a touch device', () => {
  it('opens an editor at its top and returns to the card that was edited', () => {
    openDeck('A', 'B')
    editFirstCard()
    expect(scrolled.at(-1)?.element.className).toBe('creator-nav')
    press('← カード一覧')
    expect(scrolled.at(-1)).toEqual({ element: rows()[0], options: { block: 'center' } })
  })
})

describe('Editor previews on a touch device', () => {
  const preview = (): HTMLElement => screen.getByRole('region', { name: 'Preview' })

  it('can be enlarged, hidden and shown, without unmounting the canvas', () => {
    openDeck('A')
    editFirstCard()
    const canvas = screen.getByTestId('creator-preview-canvas')
    expect(preview().dataset.dock).toBe('small')
    press('プレビューを拡大')
    expect(preview().dataset.dock).toBe('large')
    press('プレビューを縮小')
    press('プレビューを隠す')
    expect(preview().dataset.dock).toBe('hidden')
    expect(button('PNGを出力')).toBeTruthy()
    press('プレビューを表示')
    expect(preview().dataset.dock).toBe('small')
    expect(screen.getByTestId('creator-preview-canvas')).toBe(canvas)
  })

  it('keeps its size when the appearance is applied', () => {
    openDeck('A')
    editFirstCard()
    press('プレビューを拡大')
    const width = screen.getByLabelText('幅')
    type(width, '600')
    fireEvent.blur(width)
    press('見た目の変更を適用')
    expect(Object.values(session.project.cardContents)[0].customLayout?.canvas.width).toBe(600)
    expect(preview().dataset.dock).toBe('large')
  })

  it('the Template preview has the same controls', () => {
    openDeck()
    press('一覧を開く（1）')
    fireEvent.click(within(screen.getByRole('region', { name: 'Templates' })).getByText('編集'))
    const dock = screen.getByLabelText('Template preview')
    expect(dock.dataset.dock).toBe('small')
    press('プレビューを隠す')
    expect(dock.dataset.dock).toBe('hidden')
  })
})

describe('A layout switch keeps the editing state', () => {
  function flip(): void {
    setTouch(false)
    setTouch(true)
    fireEvent(window, new Event('resize'))
    fireEvent(window, new Event('orientationchange'))
  }

  it('card list: selection, focus, an open rename and a half-typed deck name', () => {
    openDeck('A', 'B')
    addField('効果')
    fireEvent.click(rows()[0])
    press('項目を管理')
    press('「効果」の項目名を変更')
    const rename = screen.getByLabelText<HTMLInputElement>('項目名')
    type(rename, '能')
    const deckName = screen.getByLabelText<HTMLInputElement>('デッキ名')
    type(deckName, '炎の')
    const name = screen.getByLabelText('カード名 2')
    name.focus()
    flip()
    expect(screen.getByLabelText('カード名 2')).toBe(name)
    expect(document.activeElement).toBe(name)
    expect(screen.getByLabelText('項目名')).toBe(rename)
    expect(rename.value).toBe('能')
    expect(deckName.value).toBe('炎の')
    expect(rows()[0].dataset.selected).toBe('true')
  })

  it('Card editor: an un-applied appearance and a number still being typed', () => {
    openDeck('A')
    editFirstCard()
    const width = screen.getByLabelText<HTMLInputElement>('幅')
    type(width, '600')
    fireEvent.blur(width)
    const height = screen.getByLabelText<HTMLInputElement>('高さ')
    type(height, '9')
    flip()
    expect(screen.getByLabelText<HTMLInputElement>('幅').value).toBe('600')
    expect(screen.getByLabelText('高さ')).toBe(height)
    expect(height.value).toBe('9')
    expect((button('見た目の変更を適用') as HTMLButtonElement).disabled).toBe(false)
  })

  it('Template editor: an un-applied draft', () => {
    openDeck()
    press('一覧を開く（1）')
    fireEvent.click(within(screen.getByRole('region', { name: 'Templates' })).getByText('編集'))
    type(screen.getByLabelText('テンプレート名'), '標準')
    flip()
    expect(screen.getByLabelText<HTMLInputElement>('テンプレート名').value).toBe('標準')
    expect(screen.getByTestId('creator-unsaved').dataset.templateDraftDirty).toBe('true')
  })
})

describe('Stylesheet', () => {
  const css = readFileSync(resolve('src/ui/creator/creator.css'), 'utf8').replace(/\r\n/g, '\n')
  const section = css.slice(css.indexOf('* Phase 4-B — phone'))

  it('scopes every touch rule, so the PC styles stay as they were', () => {
    const selectors = section
      .slice(section.indexOf('*/') + 2)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('{')
      .slice(0, -1)
      .map((part) => part.split('}').at(-1)!.trim())
      .filter((selector) => !selector.startsWith('@'))
    // Classes that only the touch markup uses, plus the preview's overflow guard.
    const others = selectors.filter((selector) => !selector.startsWith('.creator-app.creator-touch'))
    expect(new Set(others)).toEqual(
      new Set([
        '.creator-card-ops-target',
        '.creator-card-options',
        '.creator-preview-frame canvas',
        '.creator-dock-controls',
      ]),
    )
  })

  it('keeps 44px targets and 16px text', () => {
    expect(section).toMatch(/\.creator-touch button \{[^}]*min-width: 44px;[^}]*min-height: 44px;/)
    expect(section).toMatch(/\.creator-touch textarea \{[^}]*min-height: 44px;[^}]*font-size: 16px;/)
  })

  it('does not take a portrait phone with its keyboard open for landscape', () => {
    expect(section).toContain('@media (orientation: landscape) and (min-width: 480px)')
  })
})
