/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { applyCreatorOperation } from '../../../src/creator'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import {
  createCreatorSession,
  type CreatorSession,
} from '../../../src/ui/creator/creatorSession'
import { useCommittableSession } from './sessionHarness'

/**
 * Stage 9C-4 Blocking fix — numeric fields keep a local string draft and only
 * commit on blur / Enter. Clearing "744" to "" never sends `Number('') === 0`
 * onward, so a Template-using Card is not detached mid-edit; an invalid value on
 * commit snaps back to the last committed value. Shared by the Card appearance
 * editor and the Template editor form.
 */

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** A clean session with `count` Cards, each on the default Template. */
function seedWithCards(count: number): () => CreatorSession {
  return () => {
    const base = createCreatorSession()
    let project = base.project
    for (let i = 0; i < count; i += 1) {
      const added = applyCreatorOperation(project, { type: 'addCardContent' })
      if (!added.ok) throw new Error('seed addCardContent failed')
      project = added.state
    }
    return Object.freeze({ project, assets: base.assets, dirty: false })
  }
}

function Harness({ seed }: { seed?: () => CreatorSession }) {
  const { session, commitSession } = useCommittableSession(seed)
  return <CreatorApp session={session} commitSession={commitSession} />
}

const cardListRegion = () => screen.getByRole('region', { name: 'Card list' })
const cardEditor = () => screen.getByRole('region', { name: 'Card editor' })
const templateEditor = () => screen.getByRole('region', { name: 'Template editor' })
const unsaved = () => screen.getByTestId('creator-unsaved')
const sessionDirty = () => unsaved().getAttribute('data-session-dirty')
const layoutKind = () => within(cardEditor()).getByTestId('card-editor-layout-kind').textContent
const appearanceSelect = () =>
  within(cardEditor()).getByLabelText('テンプレート') as HTMLSelectElement
const previewCanvas = () => within(cardEditor()).getByTestId('creator-preview-canvas')
const widthField = () => within(cardEditor()).getByLabelText('幅') as HTMLInputElement
const nameFontField = () => within(cardEditor()).getByLabelText('文字サイズ') as HTMLInputElement

function openWorkspace(seed?: () => CreatorSession): void {
  render(<Harness seed={seed} />)
  const edit = screen.queryByRole('button', { name: '編集' })
  if (edit) fireEvent.click(edit)
  else fireEvent.click(screen.getByRole('button', { name: '新しいデッキ' }))
}
function editCard(index: number): void {
  const rows = within(cardListRegion()).getAllByRole('row', { name: /を選択$/ })
  fireEvent.click(rows[index])
  fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
  expect(cardEditor()).toBeTruthy()
}
function backToList(): void {
  fireEvent.click(screen.getByRole('button', { name: /^← / }))
  expect(cardListRegion()).toBeTruthy()
}
function type(input: HTMLInputElement, value: string): void {
  fireEvent.change(input, { target: { value } })
}
function blur(input: HTMLInputElement): void {
  fireEvent.blur(input)
}
function enter(input: HTMLInputElement): void {
  fireEvent.keyDown(input, { key: 'Enter' })
}
function applyAppearance(): void {
  fireEvent.click(within(cardEditor()).getByRole('button', { name: '見た目の変更を適用' }))
}

// --- Card editor: clearing the field does not detach --------------------

describe('Stage 9C-4 numeric draft — Card editor', () => {
  it('§1 clearing width to "" keeps the field empty and the session untouched', () => {
    openWorkspace(seedWithCards(1))
    editCard(0)
    expect(widthField().value).toBe('744')

    type(widthField(), '')
    expect(widthField().value).toBe('')
    expect(sessionDirty()).toBe('false')
    expect(layoutKind()).toBe('Standard Card')
    expect(appearanceSelect().value).not.toBe('__custom__')
    expect(previewCanvas().getAttribute('data-plan-width')).toBe('744')
  })

  it('§2 blurring an empty field reverts to the last committed value, no commit', () => {
    openWorkspace(seedWithCards(1))
    editCard(0)
    type(widthField(), '')
    blur(widthField())
    expect(widthField().value).toBe('744')
    expect(sessionDirty()).toBe('false')
    expect(layoutKind()).toBe('Standard Card')
  })

  it('§3 "" → "1200" → blur updates the draft once; Apply detaches', () => {
    openWorkspace(seedWithCards(1))
    editCard(0)
    type(widthField(), '')
    type(widthField(), '1200')
    // still nothing committed before blur
    expect(sessionDirty()).toBe('false')
    expect(layoutKind()).toBe('Standard Card')

    blur(widthField())
    // draft accepted the value (Preview follows), session still clean
    expect(widthField().value).toBe('1200')
    expect(previewCanvas().getAttribute('data-plan-width')).toBe('1200')
    expect(sessionDirty()).toBe('false')
    expect(layoutKind()).toBe('Standard Card')

    applyAppearance()
    expect(sessionDirty()).toBe('true')
    expect(layoutKind()).toBe('個別設定')
  })

  it('§4 Enter feeds the draft the same way as blur', () => {
    openWorkspace(seedWithCards(1))
    editCard(0)
    type(widthField(), '')
    type(widthField(), '1200')
    enter(widthField())
    expect(widthField().value).toBe('1200')
    expect(previewCanvas().getAttribute('data-plan-width')).toBe('1200')
    expect(sessionDirty()).toBe('false')

    applyAppearance()
    expect(sessionDirty()).toBe('true')
    expect(layoutKind()).toBe('個別設定')
  })

  it('§5 width 0 is rejected in the presentation layer — no commit, snaps back', () => {
    openWorkspace(seedWithCards(1))
    editCard(0)
    type(widthField(), '0')
    blur(widthField())
    expect(widthField().value).toBe('744')
    expect(sessionDirty()).toBe('false')
    expect(layoutKind()).toBe('Standard Card')
    // field is still editable afterwards
    type(widthField(), '900')
    blur(widthField())
    expect(widthField().value).toBe('900')
    applyAppearance()
    expect(layoutKind()).toBe('個別設定')
  })

  it('§6 a negative width is rejected the same way', () => {
    openWorkspace(seedWithCards(1))
    editCard(0)
    type(widthField(), '-40')
    blur(widthField())
    expect(widthField().value).toBe('744')
    expect(sessionDirty()).toBe('false')
  })

  it('§7 a 0 font size is rejected the same way', () => {
    openWorkspace(seedWithCards(1))
    editCard(0)
    const before = nameFontField().value
    expect(before).not.toBe('')
    type(nameFontField(), '0')
    blur(nameFontField())
    expect(nameFontField().value).toBe(before)
    expect(sessionDirty()).toBe('false')
  })

  it('§8 on an already-custom Card, 744 → "" → 900 → blur + Apply updates in place, no re-copy', () => {
    openWorkspace(seedWithCards(1))
    editCard(0)
    // first real edit: detach at 700
    type(widthField(), '700')
    blur(widthField())
    applyAppearance()
    expect(layoutKind()).toBe('個別設定')

    type(widthField(), '')
    type(widthField(), '900')
    blur(widthField())
    applyAppearance()
    expect(layoutKind()).toBe('個別設定')
    expect(widthField().value).toBe('900')
    expect(previewCanvas().getAttribute('data-plan-width')).toBe('900')
    // height still the Template's — the individual layout was not re-seeded
    expect(previewCanvas().getAttribute('data-plan-height')).toBe('1039')
  })
})

// --- Template editor: same behaviour, draft + Apply preserved -----------

describe('Stage 9C-4 numeric draft — Template editor', () => {
  function openDefaultTemplate(): void {
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Templates' })).getAllByRole('button', {
        name: '編集',
      })[0],
    )
    expect(templateEditor()).toBeTruthy()
  }
  const tWidth = () => within(templateEditor()).getByLabelText('幅') as HTMLInputElement
  const applyButton = () =>
    within(templateEditor()).getByRole('button', { name: 'テンプレートの変更を適用' })

  it('§9 a Template numeric field can be held empty while typing', () => {
    openWorkspace()
    openDefaultTemplate()
    type(tWidth(), '')
    expect(tWidth().value).toBe('')
  })

  it('§10 a valid value committed on blur reaches the draft and Applies', () => {
    openWorkspace()
    openDefaultTemplate()
    type(tWidth(), '')
    type(tWidth(), '620')
    blur(tWidth())
    expect(tWidth().value).toBe('620')
    fireEvent.click(applyButton())
    expect(screen.getByRole('alert').textContent).toContain('テンプレートを更新しました')
  })

  it('§11 an invalid (empty) blur reverts to the last committed value', () => {
    openWorkspace()
    openDefaultTemplate()
    type(tWidth(), '')
    blur(tWidth())
    expect(tWidth().value).toBe('744')
  })
})

// --- external value sync ------------------------------------------------

describe('Stage 9C-4 numeric draft — external sync', () => {
  it('§12 an uncommitted draft on Card A is not carried to Card B', () => {
    openWorkspace(seedWithCards(2))
    editCard(0)
    type(widthField(), '70') // typed, NOT blurred
    expect(widthField().value).toBe('70')

    backToList()
    editCard(1)
    expect(widthField().value).toBe('744')
    expect(layoutKind()).toBe('Standard Card')
  })
})
