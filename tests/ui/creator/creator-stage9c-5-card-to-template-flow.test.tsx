/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { applyCreatorOperation, wholeImageCardLayout } from '../../../src/creator'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import { createCreatorSession, type CreatorSession } from '../../../src/ui/creator/creatorSession'
import { useCommittableSession } from './sessionHarness'

/**
 * Stage 9C-5 (+ hands-on follow-up 1) — "このカードからテンプレートを作成"
 * finishes the workflow: on success it carries straight into the new Template's
 * editor. An un-applied appearance draft is what the user sees, so it is Applied
 * first (no discard confirm) and the Template is built from that now-committed
 * appearance. The source Card is never re-pointed by the Template creation
 * itself; a dirty draft becomes the Card's own individual layout as a
 * consequence of the Apply.
 */

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function Harness({ seed }: { seed?: () => CreatorSession }) {
  const { session, commitSession } = useCommittableSession(seed)
  return <CreatorApp session={session} commitSession={commitSession} />
}

const cardListRegion = () => screen.getByRole('region', { name: 'Card list' })
const cardEditor = () => screen.getByRole('region', { name: 'Card editor' })
const templateEditor = () => screen.getByRole('region', { name: 'Template editor' })
const unsaved = () => screen.getByTestId('creator-unsaved')
const layoutKind = () => within(cardEditor()).getByTestId('card-editor-layout-kind').textContent
const makeTemplateButton = () =>
  within(cardEditor()).getByRole('button', { name: 'このカードからテンプレートを作成' })
const widthDraft = () =>
  within(within(cardEditor()).getByTestId('card-layout-controls')).getByLabelText(
    '幅',
  ) as HTMLInputElement
const tplName = () => within(templateEditor()).getByLabelText('テンプレート名') as HTMLInputElement
const tplWidth = () => within(templateEditor()).getByLabelText('幅') as HTMLInputElement

function open(seed?: () => CreatorSession): void {
  render(<Harness seed={seed} />)
  const edit = screen.queryByRole('button', { name: '編集' })
  if (edit) fireEvent.click(edit)
  else fireEvent.click(screen.getByRole('button', { name: '新しいデッキ' }))
}
function editFirstCard(): void {
  const row = within(cardListRegion()).getByRole('row', { name: /を選択$/ })
  fireEvent.click(row)
  fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
  expect(cardEditor()).toBeTruthy()
}
function backToList(): void {
  fireEvent.click(screen.getByRole('button', { name: /^← / }))
}

/** Clean session, one Card on the default Template. */
function seedTemplateCard(): CreatorSession {
  const base = createCreatorSession()
  const added = applyCreatorOperation(base.project, { type: 'addCardContent' })
  if (!added.ok) throw new Error('seed failed')
  return Object.freeze({ project: added.state, assets: base.assets, dirty: false })
}
/** Clean session, one Card with a distinctive individual layout (canvas 512×640). */
function seedCustomCard(): CreatorSession {
  const base = createCreatorSession()
  const added = applyCreatorOperation(base.project, { type: 'addCardContent' })
  if (!added.ok) throw new Error('seed add failed')
  const cardId = added.state.cardOrder[0]
  const custom = {
    ...wholeImageCardLayout(),
    canvas: { width: 512, height: 640, backgroundColor: '#eeeeee' as string | null },
  }
  const laid = applyCreatorOperation(added.state, {
    type: 'updateCardLayout',
    cardContentId: cardId,
    layout: custom,
  })
  if (!laid.ok) throw new Error('seed layout failed')
  return Object.freeze({ project: laid.state, assets: base.assets, dirty: false })
}

// --- basic flow ------------------------------------------------------

describe('9C-5 — create + navigate', () => {
  it('§1 a customLayout Card → create → lands in the new Template editor', () => {
    open(seedCustomCard)
    editFirstCard()
    expect(layoutKind()).toBe('個別設定')

    fireEvent.click(makeTemplateButton())
    expect(templateEditor()).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Card editor' })).toBeNull()
    // the custom canvas carried into the Template
    expect(tplWidth().value).toBe('512')
    expect(screen.getByRole('alert').textContent).toContain('テンプレートを作成しました')
  })

  it('§2 a Template-using Card → create from its resolved appearance; source stays on its Template', () => {
    open(seedTemplateCard)
    editFirstCard()
    expect(layoutKind()).toBe('Standard Card')

    fireEvent.click(makeTemplateButton())
    expect(templateEditor()).toBeTruthy()
    expect(tplWidth().value).toBe('744') // Standard Card resolved layout

    backToList()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
    // source Card unchanged
    expect(layoutKind()).toBe('Standard Card')
    expect(
      (within(cardEditor()).getByLabelText('テンプレート') as HTMLSelectElement).value,
    ).not.toBe('__custom__')
  })

  it('§3 a no-template Card → Template built from the whole-image layout', () => {
    open(seedTemplateCard)
    editFirstCard()
    fireEvent.change(within(cardEditor()).getByLabelText('テンプレート'), { target: { value: '' } })
    expect(layoutKind()).toBe('テンプレートを使用しない（画像をそのまま表示）')

    fireEvent.click(makeTemplateButton())
    expect(tplWidth().value).toBe('744')
    expect((within(templateEditor()).getByLabelText('高さ') as HTMLInputElement).value).toBe('1039')
    expect(
      (within(templateEditor()).getByRole('checkbox', { name: 'カード名を表示' }) as HTMLInputElement)
        .checked,
    ).toBe(false)
  })
})

// --- source Card unchanged ----------------------------------------

describe('9C-5 — source Card is never touched', () => {
  it('§4 fields, image and layout selection all survive the create', () => {
    open(seedTemplateCard)
    editFirstCard()
    // give it a Project Field value first
    backToList()
    const columns = within(cardListRegion()).getByRole('group', { name: '項目' })
    fireEvent.click(within(columns).getByRole('button', { name: '＋ 項目を追加' }))
    fireEvent.change(within(columns).getByLabelText('新しい項目名'), { target: { value: '効果' } })
    fireEvent.click(within(columns).getByRole('button', { name: '追加' }))
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
    fireEvent.change(
      within(within(cardEditor()).getByRole('group', { name: 'Card fields' })).getByLabelText('効果'),
      { target: { value: 'burn' } },
    )
    const dirtyBefore = unsaved().getAttribute('data-session-dirty')

    fireEvent.click(makeTemplateButton())
    expect(templateEditor()).toBeTruthy()

    backToList()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
    expect(layoutKind()).toBe('Standard Card')
    expect(
      (within(within(cardEditor()).getByRole('group', { name: 'Card fields' })).getByLabelText(
        '効果',
      ) as HTMLInputElement).value,
    ).toBe('burn')
    // a create advances the session (a Template was added) but never re-points the Card
    expect(dirtyBefore).toBe('true')
  })
})

// --- un-applied appearance draft: Apply-first, no discard confirm ------

describe('9C-5 f/u 1 — a dirty draft is Applied first, no discard confirm', () => {
  it('§2 §5 dirty Template Card → draft Applied → source Card becomes 個別設定 with the draft width; Template width = draft', () => {
    const confirmSpy = vi.fn(() => true)
    vi.stubGlobal('confirm', confirmSpy)
    open(seedTemplateCard)
    editFirstCard()
    fireEvent.change(widthDraft(), { target: { value: '333' } })
    fireEvent.blur(widthDraft())

    fireEvent.click(makeTemplateButton())
    expect(confirmSpy).not.toHaveBeenCalled() // no discard prompt

    // landed in the new Template editor, built from the (now committed) draft
    expect(templateEditor()).toBeTruthy()
    expect(tplWidth().value).toBe('333')

    // the source Card was Applied: it is now its own individual layout at 333
    backToList()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
    expect(layoutKind()).toBe('個別設定')
    expect(widthDraft().value).toBe('333')
  })

  it('§3 dirty no-template Card → Applied to customLayout → Template width = draft', () => {
    vi.stubGlobal('confirm', () => true)
    open(seedTemplateCard)
    editFirstCard()
    fireEvent.change(within(cardEditor()).getByLabelText('テンプレート'), { target: { value: '' } })
    fireEvent.change(widthDraft(), { target: { value: '620' } })
    fireEvent.blur(widthDraft())

    fireEvent.click(makeTemplateButton())
    expect(templateEditor()).toBeTruthy()
    expect(tplWidth().value).toBe('620')
  })

  it('§4 dirty custom Card → customLayout updated → Template width = draft', () => {
    open(seedCustomCard) // starts at 512
    editFirstCard()
    fireEvent.change(widthDraft(), { target: { value: '400' } })
    fireEvent.blur(widthDraft())

    fireEvent.click(makeTemplateButton())
    expect(templateEditor()).toBeTruthy()
    expect(tplWidth().value).toBe('400')

    backToList()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
    expect(widthDraft().value).toBe('400') // customLayout updated in place
  })

  it('§8 a clean draft makes no extra Card update — Card stays on its Template', () => {
    open(seedTemplateCard)
    editFirstCard()

    fireEvent.click(makeTemplateButton()) // no edits -> clean
    expect(templateEditor()).toBeTruthy()

    backToList()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
    expect(layoutKind()).toBe('Standard Card') // never detached
    expect(
      (within(cardEditor()).getByLabelText('テンプレート') as HTMLSelectElement).value,
    ).not.toBe('__custom__')
  })
})

// --- failure atomicity -------------------------------------------

describe('9C-5 f/u 1 — failure atomicity', () => {
  it('§6 an Apply failure stops the flow — no Template, no navigation', () => {
    open(seedTemplateCard)
    editFirstCard()
    // an out-of-limit canvas: the draft accepts it, but updateCardLayout is rejected
    fireEvent.change(widthDraft(), { target: { value: '9999' } })
    fireEvent.blur(widthDraft())

    fireEvent.click(makeTemplateButton())
    expect(screen.getByRole('region', { name: 'Card editor' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Template editor' })).toBeNull()
    expect(screen.getByRole('alert').getAttribute('data-feedback-kind')).toBe('error')
    expect(layoutKind()).toBe('Standard Card') // not detached
  })

  it('§7 Apply succeeds then Template creation fails — the Apply stays, no Template, no navigation', () => {
    open(seedTemplateCard)
    editFirstCard()
    fireEvent.change(widthDraft(), { target: { value: '500' } })
    fireEvent.blur(widthDraft())
    // a whitespace-only name makes createTemplateFromCard fail
    fireEvent.change(within(cardEditor()).getByLabelText('新しいテンプレート名'), {
      target: { value: '   ' },
    })

    fireEvent.click(makeTemplateButton())
    expect(screen.getByRole('region', { name: 'Card editor' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Template editor' })).toBeNull()
    expect(screen.getByRole('alert').textContent).toContain('INVALID_TEMPLATE')

    // the appearance Apply was already committed and is NOT rolled back
    expect(layoutKind()).toBe('個別設定')
    expect(widthDraft().value).toBe('500')
  })
})

// --- landed-in Template editor -------------------------------

describe('9C-5 — the new Template editor is fully live', () => {
  it('§9 §10 §11 the new Template is the editor target and its draft + Apply work', () => {
    open(seedCustomCard)
    editFirstCard()
    fireEvent.change(within(cardEditor()).getByLabelText('新しいテンプレート名'), {
      target: { value: 'マイ枠' },
    })
    fireEvent.click(makeTemplateButton())

    expect(tplName().value).toBe('マイ枠')
    fireEvent.change(tplName(), { target: { value: 'マイ枠2' } })
    fireEvent.click(within(templateEditor()).getByRole('button', { name: 'テンプレートの変更を適用' }))
    expect(screen.getByRole('alert').textContent).toContain('テンプレートを更新しました')
    expect(unsaved().getAttribute('data-template-draft-dirty')).toBe('false')
  })
})

// --- failure --------------------------------------------------

describe('9C-5 — failure stays put', () => {
  it('§12 a blank (whitespace) name fails; no navigation, no Template, source unchanged', () => {
    open(seedTemplateCard)
    editFirstCard()
    fireEvent.change(within(cardEditor()).getByLabelText('新しいテンプレート名'), {
      target: { value: '   ' },
    })
    fireEvent.click(makeTemplateButton())

    const alert = screen.getByRole('alert')
    expect(alert.getAttribute('data-feedback-kind')).toBe('error')
    expect(alert.textContent).toContain('INVALID_TEMPLATE')
    expect(cardEditor()).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Template editor' })).toBeNull()
    expect(layoutKind()).toBe('Standard Card')

    backToList()
    // still only the seed Template — nothing was created.
    expect(
      within(screen.getByRole('region', { name: 'Templates' })).getAllByRole('row'),
    ).toHaveLength(2) // header row + the one seed Template
  })
})
