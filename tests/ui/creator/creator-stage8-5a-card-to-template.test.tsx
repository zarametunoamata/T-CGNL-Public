/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { CreatorRuntime } from '../../../src/creator'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import { useCommittableSession } from './sessionHarness'

/**
 * Stage 8-5A — "このカードからテンプレートを作成": the Card editor grows a name
 * field + action that captures the Card's *current visual structure* as a new,
 * independent Template, and the Card A → Template T → Card B reuse loop.
 *
 * Stage 9C-5 — a successful create now carries straight into the new Template's
 * editor; the source Card is verified unchanged by returning to its editor.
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
      return `05a05a05-0000-4000-8000-${n}`
    },
    now: () => new Date('2026-09-07T00:00:00.000Z'),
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
function cardEditorRegion(): HTMLElement {
  return screen.getByRole('region', { name: 'Card editor' })
}
function backToList(): void {
  fireEvent.click(screen.getByRole('button', { name: '← カード一覧' }))
}
function templateEditorRegion(): HTMLElement {
  return screen.getByRole('region', { name: 'Template editor' })
}
/** Re-open the (single) Card and return its テンプレート selector. */
function reopenCardSelect(): HTMLSelectElement {
  fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
  return templateSelect()
}

function addCardAndOpenEditor(): void {
  fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
  fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
}

function templateSelect(): HTMLSelectElement {
  return within(cardEditorRegion()).getByLabelText('テンプレート') as HTMLSelectElement
}

describe('Stage 8-5A — create a Template from the current Card', () => {
  it('names the Template, adds it to the list, and never re-points the source Card', () => {
    renderCreator()
    addCardAndOpenEditor()

    const before = templateSelect().value

    fireEvent.change(within(cardEditorRegion()).getByLabelText('新しいテンプレート名'), {
      target: { value: '  戦士カード枠  ' },
    })
    fireEvent.click(
      within(cardEditorRegion()).getByRole('button', { name: 'このカードからテンプレートを作成' }),
    )

    expect(screen.getByRole('alert').textContent).toContain('テンプレートを作成しました')
    // Stage 9C-5 — we are now in the new Template's editor (name trimmed).
    expect(
      (within(templateEditorRegion()).getByLabelText('テンプレート名') as HTMLInputElement).value,
    ).toBe('戦士カード枠')

    backToList()
    expect(within(templatesRegion()).getByText('戦士カード枠')).toBeTruthy()
    // The source Card was never re-pointed.
    expect(reopenCardSelect().value).toBe(before)
    expect(
      within(templateSelect()).getByRole('option', { name: '戦士カード枠' }),
    ).toBeTruthy()
  })

  it('falls back to a Card-derived name when the name field is left blank', () => {
    renderCreator()
    addCardAndOpenEditor()

    fireEvent.change(within(cardEditorRegion()).getByLabelText('カード名'), {
      target: { value: '竜' },
    })
    fireEvent.click(
      within(cardEditorRegion()).getByRole('button', { name: 'このカードからテンプレートを作成' }),
    )

    // Stage 9C-5 — the Template editor opens on the Card-derived name.
    expect(
      (within(templateEditorRegion()).getByLabelText('テンプレート名') as HTMLInputElement).value,
    ).toBe('竜 のテンプレート')
  })

  it('reads the live editor state, so the created Template reflects unsaved-looking edits', () => {
    renderCreator()
    addCardAndOpenEditor()

    // The card adopts the default Template; switch it to "no template" in the
    // editor (applied live) and immediately capture — the Template must be the
    // whole-canvas image slot, not the previous Template's layout.
    fireEvent.change(templateSelect(), { target: { value: '' } })
    fireEvent.change(within(cardEditorRegion()).getByLabelText('新しいテンプレート名'), {
      target: { value: '全面表示枠' },
    })
    fireEvent.click(
      within(cardEditorRegion()).getByRole('button', { name: 'このカードからテンプレートを作成' }),
    )

    backToList()
    const row = within(templatesRegion()).getByText('全面表示枠').closest('tr') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: '編集' }))

    // The whole-canvas fallback: canvas 744×1039, a full-bleed image slot and
    // no name field — not the default Template's inset layout.
    const tEditor = screen.getByRole('region', { name: 'Template editor' })
    expect((within(tEditor).getByLabelText('幅') as HTMLInputElement).value).toBe('744')
    expect((within(tEditor).getByLabelText('高さ') as HTMLInputElement).value).toBe('1039')
    expect((within(tEditor).getByRole('checkbox', { name: 'カード名を表示' }) as HTMLInputElement).checked).toBe(
      false,
    )
    expect((within(tEditor).getByLabelText('x') as HTMLInputElement).value).toBe('0')
  })
})

describe('Stage 8-5A — Template name: empty vs whitespace vs explicit (§9)', () => {
  function nameInput(): HTMLInputElement {
    return within(cardEditorRegion()).getByLabelText('新しいテンプレート名') as HTMLInputElement
  }
  function makeTemplate(): void {
    fireEvent.click(
      within(cardEditorRegion()).getByRole('button', { name: 'このカードからテンプレートを作成' }),
    )
  }

  it('A — empty input omits the name and succeeds with the Card-derived fallback', () => {
    renderCreator()
    addCardAndOpenEditor()
    fireEvent.change(within(cardEditorRegion()).getByLabelText('カード名'), { target: { value: '獣' } })

    expect(nameInput().value).toBe('')
    makeTemplate()

    expect(screen.getByRole('alert').textContent).toContain('テンプレートを作成しました')
    expect(
      (within(templateEditorRegion()).getByLabelText('テンプレート名') as HTMLInputElement).value,
    ).toBe('獣 のテンプレート')
    backToList()
    expect(within(templatesRegion()).getByText('獣 のテンプレート')).toBeTruthy()
  })

  it('B — whitespace-only input is an explicit blank name and fails (INVALID_TEMPLATE)', () => {
    renderCreator()
    addCardAndOpenEditor()

    const cardTemplateBefore = templateSelect().value
    const optionCountBefore = templateSelect().options.length
    const nameBefore = (within(cardEditorRegion()).getByLabelText('カード名') as HTMLInputElement).value
    const dirtyBefore = screen.getByTestId('creator-unsaved').getAttribute('data-session-dirty')

    fireEvent.change(nameInput(), { target: { value: '   ' } })
    makeTemplate()

    const alert = screen.getByRole('alert')
    expect(alert.getAttribute('data-feedback-kind')).toBe('error')
    expect(alert.textContent).toContain('INVALID_TEMPLATE')
    expect(alert.textContent).not.toContain('テンプレートを作成しました')

    // No Template was added anywhere.
    expect(templateSelect().options.length).toBe(optionCountBefore)
    expect(within(templateSelect()).queryByRole('option', { name: /のテンプレート$/ })).toBeNull()

    // The source Card is untouched and the session did not become dirty.
    expect(templateSelect().value).toBe(cardTemplateBefore)
    expect((within(cardEditorRegion()).getByLabelText('カード名') as HTMLInputElement).value).toBe(
      nameBefore,
    )
    expect(screen.getByTestId('creator-unsaved').getAttribute('data-session-dirty')).toBe(dirtyBefore)

    // The typed value is preserved so the user can correct it.
    expect(nameInput().value).toBe('   ')

    backToList()
    expect(within(templatesRegion()).queryByText(/のテンプレート$/)).toBeNull()
  })

  it('C — an explicit name is trimmed, succeeds, and clears the input', () => {
    renderCreator()
    addCardAndOpenEditor()

    fireEvent.change(nameInput(), { target: { value: '  Hero Frame  ' } })
    makeTemplate()

    expect(screen.getByRole('alert').textContent).toContain('テンプレートを作成しました')
    // Stage 9C-5 — trimmed name, Template editor open on it.
    expect(
      (within(templateEditorRegion()).getByLabelText('テンプレート名') as HTMLInputElement).value,
    ).toBe('Hero Frame')
    backToList()
    // The Card editor's own name field was cleared, and only the trimmed name exists.
    expect(reopenCardSelect()).toBeTruthy()
    expect(nameInput().value).toBe('')
    expect(within(templateSelect()).getByRole('option', { name: 'Hero Frame' })).toBeTruthy()
    expect(within(templateSelect()).queryByRole('option', { name: '  Hero Frame  ' })).toBeNull()
  })
})

describe('Stage 8-5A — Card A → Template T → Card B reuse loop (§54)', () => {
  it('creates Card B from the Template with T applied but no Card-A-specific data', () => {
    renderCreator()

    // A Project Field so Card A can carry a value.
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '＋ 項目を追加' }))
    fireEvent.change(within(cardListRegion()).getByLabelText('新しい項目名'), {
      target: { value: 'コスト' },
    })
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '追加' }))

    // Card A: a name + a Field value.
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
    fireEvent.change(within(cardEditorRegion()).getByLabelText('カード名'), { target: { value: '英雄' } })
    fireEvent.change(within(cardEditorRegion()).getByLabelText('コスト'), { target: { value: '3' } })

    // Capture Card A's look as Template T.
    fireEvent.change(within(cardEditorRegion()).getByLabelText('新しいテンプレート名'), {
      target: { value: '英雄枠' },
    })
    fireEvent.click(
      within(cardEditorRegion()).getByRole('button', { name: 'このカードからテンプレートを作成' }),
    )
    backToList()

    // Make Card B from Template T.
    const tRow = within(templatesRegion()).getByText('英雄枠').closest('tr') as HTMLElement
    fireEvent.click(within(tRow).getByRole('button', { name: 'このテンプレートでカード作成' }))

    // The new Card is selected; open it.
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))

    const editorB = cardEditorRegion()
    expect((within(editorB).getByLabelText('カード名') as HTMLInputElement).value).toBe('')
    expect((within(editorB).getByLabelText('コスト') as HTMLInputElement).value).toBe('')
    expect(within(editorB).queryByTestId('card-image-name')).toBeNull()
    // T is the active layout for Card B.
    expect(within(editorB).getByTestId('card-editor-layout-kind').textContent).toBe('英雄枠')
    const selectB = within(editorB).getByLabelText('テンプレート') as HTMLSelectElement
    expect(
      (within(selectB).getByRole('option', { name: '英雄枠' }) as HTMLOptionElement).selected,
    ).toBe(true)
  })
})
