/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import { useCommittableSession } from './sessionHarness'

/**
 * Stage 9C-4 hands-on follow-up:
 *  1. the Card appearance editor can add / remove Project-Field placements in a
 *     Card's individual layout without touching the Project Field or its values.
 *  2. toggling 画像枠 (and カード名) off and back on restores the geometry the
 *     user had, instead of regenerating a default.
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

const cardListRegion = () => screen.getByRole('region', { name: 'Card list' })
const cardEditor = () => screen.getByRole('region', { name: 'Card editor' })
const templateEditor = () => screen.getByRole('region', { name: 'Template editor' })
const layoutControls = () => within(cardEditor()).getByTestId('card-layout-controls')
const layoutKind = () => within(cardEditor()).getByTestId('card-editor-layout-kind').textContent
const previewCanvas = () => within(cardEditor()).getByTestId('creator-preview-canvas')
const opCount = () => Number(previewCanvas().getAttribute('data-op-count'))
const textFieldset = () =>
  within(layoutControls())
    .getByText('文字項目', { selector: 'legend' })
    .closest('fieldset') as HTMLElement
const imageFieldset = () =>
  within(layoutControls())
    .getByText('画像枠', { selector: 'legend' })
    .closest('fieldset') as HTMLElement
const nameFieldset = () =>
  within(layoutControls())
    .getByText('カード名', { selector: 'legend' })
    .closest('fieldset') as HTMLElement
const canvasFieldset = () =>
  within(layoutControls())
    .getByText('キャンバス', { selector: 'legend' })
    .closest('fieldset') as HTMLElement

function openWorkspace(): void {
  render(<Harness />)
  const edit = screen.queryByRole('button', { name: '編集' })
  if (edit) fireEvent.click(edit)
  else fireEvent.click(screen.getByRole('button', { name: '新しいデッキ' }))
}
function addField(name: string): void {
  const columns = within(cardListRegion()).getByRole('group', { name: '項目' })
  fireEvent.click(within(columns).getByRole('button', { name: '＋ 項目を追加' }))
  fireEvent.change(within(columns).getByLabelText('新しい項目名'), { target: { value: name } })
  fireEvent.click(within(columns).getByRole('button', { name: '追加' }))
}
function addCardAndEdit(): void {
  fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
  fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
  expect(cardEditor()).toBeTruthy()
}
function fieldValueInput(label: string): HTMLInputElement {
  return within(within(cardEditor()).getByRole('group', { name: 'Card fields' })).getByLabelText(
    label,
  ) as HTMLInputElement
}
function commitNumber(scope: HTMLElement, label: string, value: string): void {
  const input = within(scope).getByLabelText(label) as HTMLInputElement
  fireEvent.change(input, { target: { value } })
  fireEvent.blur(input)
}
function applyAppearance(): void {
  fireEvent.click(within(cardEditor()).getByRole('button', { name: '見た目の変更を適用' }))
}
/** The 文字項目 row whose ラベル input holds `label`. */
function fieldRow(label: string): HTMLElement {
  const rows = Array.from(
    textFieldset().querySelectorAll<HTMLDivElement>('.creator-template-field'),
  )
  const match = rows.find(
    (row) => (row.querySelector('input[type="text"]') as HTMLInputElement | null)?.value === label,
  )
  if (!match) throw new Error(`no 文字項目 row for "${label}"`)
  return match
}
function showCheckbox(label: string): HTMLInputElement {
  return within(fieldRow(label)).getByRole('checkbox', { name: '表示' }) as HTMLInputElement
}
/** Labels of the Fields currently shown (checkbox ticked). */
function shownFieldLabels(): string[] {
  return Array.from(textFieldset().querySelectorAll<HTMLDivElement>('.creator-template-field'))
    .filter((row) => (row.querySelector('input[type="checkbox"]') as HTMLInputElement).checked)
    .map((row) => (row.querySelector('input[type="text"]') as HTMLInputElement).value)
}

// --- Fix 1 (follow-up 4): Project Field visibility checkboxes -----------

describe('Stage 9C-4 follow-up — Card layout Field visibility', () => {
  it('§1 all Project Fields show as rows; ticking one places it (detach)', () => {
    openWorkspace()
    addField('効果')
    addField('コスト')
    addCardAndEdit()
    expect(shownFieldLabels()).toEqual([])
    expect(showCheckbox('効果').checked).toBe(false)

    fireEvent.click(showCheckbox('効果'))
    expect(shownFieldLabels()).toEqual(['効果'])
    applyAppearance()
    expect(layoutKind()).toBe('個別設定')
  })

  it('§2 §3 ticking a Field keeps its Card value and the Project Field', () => {
    openWorkspace()
    addField('効果')
    addCardAndEdit()
    fireEvent.change(fieldValueInput('効果'), { target: { value: 'burn 3' } })

    fireEvent.click(showCheckbox('効果'))
    expect(fieldValueInput('効果').value).toBe('burn 3')
    applyAppearance()
    fireEvent.click(screen.getByRole('button', { name: /^← / }))
    expect(within(cardListRegion()).getByRole('columnheader', { name: /効果/ })).toBeTruthy()
  })

  it('§5 §6 unticking a Field drops only the placement; re-ticking restores it', () => {
    openWorkspace()
    addField('効果')
    addCardAndEdit()
    fireEvent.change(fieldValueInput('効果'), { target: { value: 'v' } })
    fireEvent.click(showCheckbox('効果'))
    expect(opCount()).toBe(1)

    fireEvent.click(showCheckbox('効果'))
    expect(shownFieldLabels()).toEqual([])
    expect(opCount()).toBe(0)
    expect(fieldValueInput('効果').value).toBe('v')

    fireEvent.click(showCheckbox('効果'))
    expect(shownFieldLabels()).toEqual(['効果'])
    expect(opCount()).toBe(1)
  })

  it('§7 two Fields toggle independently', () => {
    openWorkspace()
    addField('効果')
    addField('コスト')
    addCardAndEdit()
    fireEvent.click(showCheckbox('効果'))
    fireEvent.click(showCheckbox('コスト'))
    expect(shownFieldLabels()).toEqual(['効果', 'コスト'])

    fireEvent.click(showCheckbox('効果'))
    expect(shownFieldLabels()).toEqual(['コスト'])
  })
})

// --- Fix 2: image slot / name toggle retention ------------------------

describe('Stage 9C-4 follow-up — 画像枠 / カード名 toggle retention', () => {
  it('§8 §10 an edited image slot survives an off / on toggle', () => {
    openWorkspace()
    addCardAndEdit()
    // detach + set a distinctive geometry
    commitNumber(imageFieldset(), 'x', '40')
    commitNumber(imageFieldset(), 'y', '52')
    commitNumber(imageFieldset(), 'w', '600')
    commitNumber(imageFieldset(), 'h', '480')
    fireEvent.change(within(imageFieldset()).getByLabelText('合わせ方'), {
      target: { value: 'contain' },
    })
    applyAppearance()
    expect(layoutKind()).toBe('個別設定')

    fireEvent.click(within(imageFieldset()).getByRole('checkbox', { name: '画像枠を使う' }))
    expect(within(imageFieldset()).queryByLabelText('x')).toBeNull() // §9 hidden while off

    fireEvent.click(within(imageFieldset()).getByRole('checkbox', { name: '画像枠を使う' }))
    expect((within(imageFieldset()).getByLabelText('x') as HTMLInputElement).value).toBe('40')
    expect((within(imageFieldset()).getByLabelText('y') as HTMLInputElement).value).toBe('52')
    expect((within(imageFieldset()).getByLabelText('w') as HTMLInputElement).value).toBe('600')
    expect((within(imageFieldset()).getByLabelText('h') as HTMLInputElement).value).toBe('480')
    expect((within(imageFieldset()).getByLabelText('合わせ方') as HTMLSelectElement).value).toBe(
      'contain',
    )
  })

  it('§11 toggling 画像枠 does not disturb canvas / background / card-name layout', () => {
    openWorkspace()
    addCardAndEdit()
    commitNumber(canvasFieldset(), '幅', '700')
    commitNumber(nameFieldset(), 'x', '33')
    const bgBefore = (within(canvasFieldset()).getByLabelText('背景色') as HTMLInputElement).value

    fireEvent.click(within(imageFieldset()).getByRole('checkbox', { name: '画像枠を使う' }))
    fireEvent.click(within(imageFieldset()).getByRole('checkbox', { name: '画像枠を使う' }))

    expect((within(canvasFieldset()).getByLabelText('幅') as HTMLInputElement).value).toBe('700')
    expect((within(canvasFieldset()).getByLabelText('背景色') as HTMLInputElement).value).toBe(
      bgBefore,
    )
    expect((within(nameFieldset()).getByLabelText('x') as HTMLInputElement).value).toBe('33')
  })

  it('§ (name) an edited card-name frame survives an off / on toggle', () => {
    openWorkspace()
    addCardAndEdit()
    commitNumber(nameFieldset(), 'x', '21')
    commitNumber(nameFieldset(), '文字サイズ', '52')

    fireEvent.click(within(nameFieldset()).getByRole('checkbox', { name: 'カード名を表示' }))
    fireEvent.click(within(nameFieldset()).getByRole('checkbox', { name: 'カード名を表示' }))

    expect((within(nameFieldset()).getByLabelText('x') as HTMLInputElement).value).toBe('21')
    expect((within(nameFieldset()).getByLabelText('文字サイズ') as HTMLInputElement).value).toBe(
      '52',
    )
  })
})

// --- Fix 2 regression: image asset edits never rebuild the layout ------

describe('Stage 9C-4 follow-up — image add/replace/delete keep the layout', () => {
  it('§13 replacing the image keeps the individual layout, canvas and image slot', () => {
    openWorkspace()
    addCardAndEdit()
    commitNumber(imageFieldset(), 'w', '512')
    commitNumber(canvasFieldset(), '幅', '620')
    applyAppearance()
    expect(layoutKind()).toBe('個別設定')

    const png = new File([new Uint8Array([1, 2, 3])], 'art.png', { type: 'image/png' })
    fireEvent.change(within(cardEditor()).getByLabelText('画像'), { target: { files: [png] } })

    expect(layoutKind()).toBe('個別設定')
    expect((within(canvasFieldset()).getByLabelText('幅') as HTMLInputElement).value).toBe('620')
    expect((within(imageFieldset()).getByLabelText('w') as HTMLInputElement).value).toBe('512')
  })

  it('§14 Template editor image-slot controls still work', () => {
    openWorkspace()
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Templates' })).getAllByRole('button', {
        name: '編集',
      })[0],
    )
    const ed = templateEditor()
    const imgSet = within(ed)
      .getByText('画像枠', { selector: 'legend' })
      .closest('fieldset') as HTMLElement
    expect(within(imgSet).getByRole('checkbox', { name: '画像枠を使う' })).toBeTruthy()
    const w = within(imgSet).getByLabelText('w') as HTMLInputElement
    fireEvent.change(w, { target: { value: '333' } })
    fireEvent.blur(w)
    fireEvent.click(within(ed).getByRole('button', { name: 'テンプレートの変更を適用' }))
    expect(screen.getByRole('alert').textContent).toContain('テンプレートを更新しました')
  })
})
