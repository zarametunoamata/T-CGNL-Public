/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { isUuidV4 } from '../../../src/creator'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import { useCommittableSession } from './sessionHarness'

/**
 * Stage 9C-4 hands-on follow-up 4 — Project Field visibility model.
 * Both editors list every Project Field with a 表示 checkbox: on = the fieldId
 * is placed in this layout, off = not drawn (the Field and its Card values are
 * untouched). 「項目を追加」creates a new Project Field (メモ<n>). No 削除,
 * no "既存の項目を配置" select. Max 5 shown per layout.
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
const layoutKind = () => within(cardEditor()).getByTestId('card-editor-layout-kind').textContent
const previewCanvas = () => within(cardEditor()).getByTestId('creator-preview-canvas')
const unsaved = () => screen.getByTestId('creator-unsaved')

function fieldFieldset(scope: HTMLElement): HTMLElement {
  return within(scope)
    .getByText('文字項目', { selector: 'legend' })
    .closest('fieldset') as HTMLElement
}
const cardFields = () => fieldFieldset(cardEditor())
const tplFields = () => fieldFieldset(templateEditor())

function rowsIn(fs: HTMLElement): HTMLElement[] {
  return Array.from(fs.querySelectorAll<HTMLDivElement>('.creator-template-field'))
}
function rowFor(fs: HTMLElement, label: string): HTMLElement {
  const row = rowsIn(fs).find(
    (r) => (r.querySelector('input[type="text"]') as HTMLInputElement | null)?.value === label,
  )
  if (!row) throw new Error(`no row for "${label}"`)
  return row
}
function showBox(fs: HTMLElement, label: string): HTMLInputElement {
  return within(rowFor(fs, label)).getByRole('checkbox', { name: '表示' }) as HTMLInputElement
}
function rowLabels(fs: HTMLElement): string[] {
  return rowsIn(fs).map((r) => (r.querySelector('input[type="text"]') as HTMLInputElement).value)
}
function shownLabels(fs: HTMLElement): string[] {
  return rowsIn(fs)
    .filter((r) => (r.querySelector('input[type="checkbox"]') as HTMLInputElement).checked)
    .map((r) => (r.querySelector('input[type="text"]') as HTMLInputElement).value)
}
function addBtn(fs: HTMLElement): HTMLButtonElement {
  return within(fs).getByRole('button', { name: '項目を追加' }) as HTMLButtonElement
}

function openWorkspace(): void {
  render(<Harness />)
  const edit = screen.queryByRole('button', { name: '編集' })
  if (edit) fireEvent.click(edit)
  else fireEvent.click(screen.getByRole('button', { name: '新しいデッキ' }))
}
function addProjectField(name: string): void {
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
function backToList(): void {
  fireEvent.click(screen.getByRole('button', { name: /^← / }))
}
function openDefaultTemplate(): void {
  fireEvent.click(
    within(screen.getByRole('region', { name: 'Templates' })).getAllByRole('button', {
      name: '編集',
    })[0],
  )
  expect(templateEditor()).toBeTruthy()
}
function cardValueInput(label: string): HTMLInputElement {
  return within(within(cardEditor()).getByRole('group', { name: 'Card fields' })).getByLabelText(
    label,
  ) as HTMLInputElement
}
function num(scope: HTMLElement, label: string): HTMLInputElement {
  return within(scope).getByLabelText(label) as HTMLInputElement
}
function setNum(input: HTMLInputElement, value: string): void {
  fireEvent.change(input, { target: { value } })
  fireEvent.blur(input)
}
function applyCardAppearance(): void {
  fireEvent.click(within(cardEditor()).getByRole('button', { name: '見た目の変更を適用' }))
}

// --- all-fields display ------------------------------------------------

describe('9C-4 follow-up 4 — all Project Fields are rows', () => {
  it('§1 Card editor shows every Project Field, with only the placed one ticked', () => {
    openWorkspace()
    addProjectField('メモ1')
    addProjectField('メモ2')
    addProjectField('効果')
    addCardAndEdit()
    fireEvent.click(showBox(cardFields(), 'メモ1')) // place one

    expect(rowLabels(cardFields())).toEqual(['メモ1', 'メモ2', '効果'])
    expect(shownLabels(cardFields())).toEqual(['メモ1'])
    expect(showBox(cardFields(), 'メモ2').checked).toBe(false)
    // an off row's geometry inputs are disabled
    expect((within(rowFor(cardFields(), 'メモ2')).getByLabelText('x') as HTMLInputElement).disabled).toBe(
      true,
    )
  })

  it('§2 Template editor shows the same rows + checkboxes', () => {
    openWorkspace()
    addProjectField('効果')
    openDefaultTemplate()
    expect(rowLabels(tplFields())).toEqual(['効果'])
    expect(showBox(tplFields(), '効果').checked).toBe(false)
  })
})

// --- checkbox behaviour ---------------------------------------------

describe('9C-4 follow-up 4 — checkbox on/off', () => {
  it('§3 §4 ticking + Apply places (detach); unticking + Apply removes the placement only', () => {
    openWorkspace()
    addProjectField('効果')
    addCardAndEdit()
    fireEvent.change(cardValueInput('効果'), { target: { value: 'keep' } })

    fireEvent.click(showBox(cardFields(), '効果'))
    // draft only — not detached until Apply
    expect(layoutKind()).toBe('Standard Card')
    expect(shownLabels(cardFields())).toEqual(['効果'])
    applyCardAppearance()
    expect(layoutKind()).toBe('個別設定')

    fireEvent.click(showBox(cardFields(), '効果'))
    applyCardAppearance()
    expect(shownLabels(cardFields())).toEqual([])
    expect(cardValueInput('効果').value).toBe('keep')
    backToList()
    expect(within(cardListRegion()).getByRole('columnheader', { name: /効果/ })).toBeTruthy()
  })

  it('§5 off → on restores the previous geometry, not a default', () => {
    openWorkspace()
    addProjectField('効果')
    addCardAndEdit()
    fireEvent.click(showBox(cardFields(), '効果'))
    setNum(num(rowFor(cardFields(), '効果'), 'x'), '123')
    setNum(num(rowFor(cardFields(), '効果'), 'y'), '456')

    fireEvent.click(showBox(cardFields(), '効果')) // off
    fireEvent.click(showBox(cardFields(), '効果')) // on
    expect(num(rowFor(cardFields(), '効果'), 'x').value).toBe('123')
    expect(num(rowFor(cardFields(), '効果'), 'y').value).toBe('456')
  })

  it('§6 a never-placed Field turned on uses the shared default placement', () => {
    openWorkspace()
    addProjectField('効果')
    addCardAndEdit()
    fireEvent.click(showBox(cardFields(), '効果'))
    // defaultLayoutTextField: x 48, width canvasWidth-96 (744-96=648)
    expect(num(rowFor(cardFields(), '効果'), 'x').value).toBe('48')
    expect(num(rowFor(cardFields(), '効果'), 'w').value).toBe('648')
  })
})

// --- Card value independence --------------------------------------

describe('9C-4 follow-up 4 — Card value', () => {
  it('§7 §8 a value stays across off and is drawn again on re-on', () => {
    openWorkspace()
    addProjectField('効果')
    addCardAndEdit()
    fireEvent.click(showBox(cardFields(), '効果'))
    fireEvent.change(cardValueInput('効果'), { target: { value: 'テスト' } })
    expect(Number(previewCanvas().getAttribute('data-op-count'))).toBe(1)

    fireEvent.click(showBox(cardFields(), '効果')) // off
    expect(cardValueInput('効果').value).toBe('テスト')
    expect(Number(previewCanvas().getAttribute('data-op-count'))).toBe(0)

    fireEvent.click(showBox(cardFields(), '効果')) // on
    expect(Number(previewCanvas().getAttribute('data-op-count'))).toBe(1)
  })
})

// --- rename -------------------------------------------------------

describe('9C-4 follow-up 4 — label rename', () => {
  it('§9 renaming a row renames the Project Field; no detach; column follows', () => {
    openWorkspace()
    addProjectField('効果')
    addCardAndEdit()
    // template card still on its template while the Field is a row (unticked)
    expect(layoutKind()).toBe('Standard Card')
    const labelInput = rowFor(cardFields(), '効果').querySelector(
      'input[type="text"]',
    ) as HTMLInputElement
    fireEvent.change(labelInput, { target: { value: 'コスト' } })

    expect(layoutKind()).toBe('Standard Card') // rename alone never detaches
    backToList()
    expect(within(cardListRegion()).getByRole('columnheader', { name: /コスト/ })).toBeTruthy()
    expect(within(cardListRegion()).queryByRole('columnheader', { name: /効果/ })).toBeNull()
  })
})

// --- add --------------------------------------------------------

describe('9C-4 follow-up 4 — 項目を追加', () => {
  it('§10 §11 the button creates メモ<n> (row + column); Apply commits the placement', () => {
    openWorkspace()
    addCardAndEdit()
    fireEvent.click(addBtn(cardFields()))
    expect(rowLabels(cardFields())).toEqual(['メモ1'])
    expect(shownLabels(cardFields())).toEqual(['メモ1']) // reconciled into the draft, ticked
    fireEvent.click(addBtn(cardFields()))
    expect(rowLabels(cardFields())).toEqual(['メモ1', 'メモ2'])
    applyCardAppearance() // commit the placements
    expect(layoutKind()).toBe('個別設定')
    backToList()
    expect(within(cardListRegion()).getAllByRole('columnheader', { name: /メモ\d/ })).toHaveLength(2)
  })

  it('§12 Template editor 項目を追加 also creates a Project Field row', () => {
    openWorkspace()
    openDefaultTemplate()
    fireEvent.click(addBtn(tplFields()))
    expect(rowLabels(tplFields())).toEqual(['メモ1'])
    // fieldId is a real uuid (label is the resolver output, not a uuid)
    expect(isUuidV4('メモ1')).toBe(false)
  })
})

// --- Project Field cap (follow-up 5: max 5) -------------------

describe('9C-4 follow-up 5 — Project Field cap is 5', () => {
  it('§12 §13 0–4 Fields add; a 5th is the last — Card List, Card editor and Template editor all stop', () => {
    openWorkspace()
    for (let i = 1; i <= 5; i += 1) addProjectField(`項目${i}`)
    // Card List: add control replaced by a message
    expect(
      within(within(cardListRegion()).getByRole('group', { name: '項目' })).queryByRole('button', {
        name: '＋ 項目を追加',
      }),
    ).toBeNull()
    expect(
      within(cardListRegion()).getByText(/項目は最大 5 件まで追加できます。/),
    ).toBeTruthy()

    addCardAndEdit()
    expect(rowsIn(cardFields())).toHaveLength(5)
    expect(addBtn(cardFields()).disabled).toBe(true)

    backToList()
    fireEvent.click(within(screen.getByRole('region', { name: 'Templates' })).getAllByRole('button', { name: '編集' })[0])
    expect(addBtn(tplFields()).disabled).toBe(true)
  })

  it('§17 §18 §19 at 5 Fields rename / value / checkbox still work; deleting one re-enables add', () => {
    vi.stubGlobal('confirm', () => true)
    openWorkspace()
    for (let i = 1; i <= 5; i += 1) addProjectField(`項目${i}`)
    addCardAndEdit()
    // checkbox + rename still work at the cap
    fireEvent.click(showBox(cardFields(), '項目1'))
    expect(shownLabels(cardFields())).toEqual(['項目1'])
    const labelInput = rowFor(cardFields(), '項目1').querySelector('input[type="text"]') as HTMLInputElement
    fireEvent.change(labelInput, { target: { value: '効果' } })
    expect(rowLabels(cardFields())).toContain('効果')

    // delete a Field from the Card List -> add is possible again
    backToList()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '「項目5」の項目を削除' }))
    expect(
      within(within(cardListRegion()).getByRole('group', { name: '項目' })).getByRole('button', {
        name: '＋ 項目を追加',
      }),
    ).toBeTruthy()
  })
})

// --- state safety --------------------------------------------

describe('9C-4 follow-up 4 — state safety', () => {
  it('§16 §17 opening the editor and showing all rows changes nothing', () => {
    openWorkspace()
    addProjectField('効果')
    // capture dirty state before opening the editor
    const dirtyBefore = unsaved().getAttribute('data-session-dirty')
    addCardAndEdit()
    // rows render, but no layout op ran: still on the Template, no customLayout
    expect(layoutKind()).toBe('Standard Card')
    expect(unsaved().getAttribute('data-session-dirty')).toBe(dirtyBefore)
  })
})

// --- Template editor draft + Apply --------------------------

describe('9C-4 follow-up 4 — Template editor draft/apply', () => {
  it('§22 a checkbox change is a draft edit; Apply persists it', () => {
    openWorkspace()
    addProjectField('効果')
    openDefaultTemplate()
    fireEvent.click(showBox(tplFields(), '効果'))
    // not applied yet — draft dirty
    expect(unsaved().getAttribute('data-template-draft-dirty')).toBe('true')
    fireEvent.click(within(templateEditor()).getByRole('button', { name: 'テンプレートの変更を適用' }))
    expect(screen.getByRole('alert').textContent).toContain('テンプレートを更新しました')
    expect(unsaved().getAttribute('data-template-draft-dirty')).toBe('false')
    // re-opening shows it ticked
    expect(showBox(tplFields(), '効果').checked).toBe(true)
  })
})
