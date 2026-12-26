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
 * Stage 9C-4 — the Card editor is an appearance editor. Opening it changes
 * nothing; the first real layout edit auto-detaches a Template-using Card into
 * its own individual layout without the appearance jumping; leaving the
 * individual layout for a Template or the whole-image view is confirmed first.
 */

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** A clean (dirty:false) session that already holds one Card on the default Template. */
function seedWithCard(): CreatorSession {
  const base = createCreatorSession()
  const added = applyCreatorOperation(base.project, { type: 'addCardContent' })
  if (!added.ok) throw new Error('seed addCardContent failed')
  return Object.freeze({
    project: added.state, // already a frozen snapshot from applyCreatorOperation
    assets: base.assets,
    dirty: false,
  })
}

function Harness({ seed }: { seed?: () => CreatorSession }) {
  const { session, commitSession } = useCommittableSession(seed)
  return <CreatorApp session={session} commitSession={commitSession} />
}

const cardEditor = () => screen.getByRole('region', { name: 'Card editor' })
const cardListRegion = () => screen.getByRole('region', { name: 'Card list' })
const layoutControls = () => within(cardEditor()).getByTestId('card-layout-controls')
const unsaved = () => screen.getByTestId('creator-unsaved')
const sessionDirty = () => unsaved().getAttribute('data-session-dirty')
const layoutKind = () =>
  within(cardEditor()).getByTestId('card-editor-layout-kind').textContent
const appearanceSelect = () =>
  within(cardEditor()).getByLabelText('テンプレート') as HTMLSelectElement
const previewCanvas = () => within(cardEditor()).getByTestId('creator-preview-canvas')
const widthInput = () => within(layoutControls()).getByLabelText('幅') as HTMLInputElement
const heightInput = () => within(layoutControls()).getByLabelText('高さ') as HTMLInputElement

function openWorkspace(seed?: () => CreatorSession): void {
  render(<Harness seed={seed} />)
  const edit = screen.queryByRole('button', { name: '編集' })
  if (edit) fireEvent.click(edit)
  else fireEvent.click(screen.getByRole('button', { name: '新しいデッキ' }))
}
function editSeededCard(): void {
  const row = within(cardListRegion()).getByRole('row', { name: /を選択$/ })
  fireEvent.click(row)
  fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
  expect(cardEditor()).toBeTruthy()
}
function addCardAndEdit(): void {
  fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
  fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
  expect(cardEditor()).toBeTruthy()
}
/** Type into a numeric field and commit it the way a user does — blur. */
function setNumber(input: HTMLInputElement, value: string): void {
  fireEvent.change(input, { target: { value } })
  fireEvent.blur(input)
}
/** Commit the appearance draft to the session. */
function applyAppearance(): void {
  fireEvent.click(within(cardEditor()).getByRole('button', { name: '見た目の変更を適用' }))
}

describe('Stage 9C-4 — opening the editor changes nothing', () => {
  it('§1 opening a Template-using Card leaves the session clean and on its Template', () => {
    openWorkspace(seedWithCard)
    expect(sessionDirty()).toBe('false')
    editSeededCard()
    expect(sessionDirty()).toBe('false')
    expect(layoutKind()).toBe('Standard Card')
    expect(appearanceSelect().value).not.toBe('__custom__')
  })

  it('§2 the layout controls seed from the resolved Template (no re-hardcoded size)', () => {
    openWorkspace(seedWithCard)
    editSeededCard()
    // "Standard Card" is 744×1039.
    expect(widthInput().value).toBe('744')
    expect(heightInput().value).toBe('1039')
    expect(sessionDirty()).toBe('false')
  })
})

describe('Stage 9C-4 — the appearance draft detaches only on Apply', () => {
  it('§3 editing width changes the Preview but not the session until Apply', () => {
    openWorkspace(seedWithCard)
    editSeededCard()
    setNumber(widthInput(), '700')
    // draft only: Preview follows it, but the Card is still on its Template
    expect(previewCanvas().getAttribute('data-plan-width')).toBe('700')
    expect(sessionDirty()).toBe('false')
    expect(layoutKind()).toBe('Standard Card')
    expect(appearanceSelect().value).not.toBe('__custom__')

    applyAppearance()
    expect(sessionDirty()).toBe('true')
    expect(layoutKind()).toBe('個別設定')
    expect(appearanceSelect().value).toBe('__custom__')
  })

  it('§4 the applied individual layout keeps the edit — no reset', () => {
    openWorkspace(seedWithCard)
    editSeededCard()
    setNumber(widthInput(), '640')
    applyAppearance()
    expect(previewCanvas().getAttribute('data-plan-width')).toBe('640')
    // the base is still the Template's height — only width moved
    expect(previewCanvas().getAttribute('data-plan-height')).toBe('1039')
  })

  it('§5 a second edit + Apply updates the individual layout in place (no re-copy)', () => {
    openWorkspace(seedWithCard)
    editSeededCard()
    setNumber(widthInput(), '700')
    applyAppearance()
    setNumber(heightInput(), '900')
    applyAppearance()
    expect(widthInput().value).toBe('700') // the first edit survived the second
    expect(previewCanvas().getAttribute('data-plan-width')).toBe('700')
    expect(previewCanvas().getAttribute('data-plan-height')).toBe('900')
  })

  it('§4b editing back to the original value leaves Apply disabled (no-op)', () => {
    openWorkspace(seedWithCard)
    editSeededCard()
    setNumber(widthInput(), '700')
    setNumber(widthInput(), '744')
    expect(
      (within(cardEditor()).getByRole('button', { name: '見た目の変更を適用' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)
    expect(sessionDirty()).toBe('false')
  })
})

describe('Stage 9C-4 — leaving 個別設定 is confirmed', () => {
  function detachViaApply(width: string): void {
    openWorkspace(seedWithCard)
    editSeededCard()
    setNumber(widthInput(), width)
    applyAppearance()
    expect(layoutKind()).toBe('個別設定')
  }

  it('§6 個別設定 → Template asks to discard the individual layout, then applies it', () => {
    const confirmSpy = vi.fn(() => true)
    vi.stubGlobal('confirm', confirmSpy)
    detachViaApply('512')

    const standard = within(appearanceSelect()).getByRole('option', {
      name: /Standard Card/,
    }) as HTMLOptionElement
    fireEvent.change(appearanceSelect(), { target: { value: standard.value } })

    expect(confirmSpy).toHaveBeenCalledWith('個別設定を破棄して、このテンプレートを適用しますか？')
    expect(layoutKind()).toBe('Standard Card')
    expect(within(appearanceSelect()).queryByRole('option', { name: '個別設定' })).toBeNull()
  })

  it('§7 a cancelled confirm keeps the individual layout', () => {
    vi.stubGlobal('confirm', vi.fn(() => false))
    detachViaApply('512')

    const standard = within(appearanceSelect()).getByRole('option', {
      name: /Standard Card/,
    }) as HTMLOptionElement
    fireEvent.change(appearanceSelect(), { target: { value: standard.value } })

    expect(layoutKind()).toBe('個別設定')
    expect(appearanceSelect().value).toBe('__custom__')
  })

  it('§8 個別設定 → 画像をそのまま表示 uses the whole-image confirm wording', () => {
    const confirmSpy = vi.fn(() => true)
    vi.stubGlobal('confirm', confirmSpy)
    detachViaApply('512')

    fireEvent.change(appearanceSelect(), { target: { value: '' } })
    expect(confirmSpy).toHaveBeenCalledWith('個別設定を破棄して、画像をそのまま表示しますか？')
    expect(layoutKind()).toBe('テンプレートを使用しない（画像をそのまま表示）')
  })
})

describe('Stage 9C-4 — no-template appearance + Template switching', () => {
  it('§9 a no-template Card seeds the controls from the whole-image SSOT (744×1039)', () => {
    openWorkspace(seedWithCard)
    editSeededCard()
    fireEvent.change(appearanceSelect(), { target: { value: '' } })
    expect(layoutKind()).toBe('テンプレートを使用しない（画像をそのまま表示）')
    expect(widthInput().value).toBe('744')
    expect(heightInput().value).toBe('1039')
  })

  it('§10 switching between Templates (no individual layout) never prompts', () => {
    const confirmSpy = vi.fn(() => true)
    vi.stubGlobal('confirm', confirmSpy)
    openWorkspace()
    // add a second Template so there is something to switch to
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Templates' })).getByRole('button', {
        name: 'テンプレートを追加',
      }),
    )
    fireEvent.click(screen.getByRole('button', { name: /^← / }))
    addCardAndEdit()
    const options = within(appearanceSelect()).getAllByRole('option') as HTMLOptionElement[]
    const other = options.find((o) => /Standard Card 2/.test(o.textContent ?? ''))
    expect(other).toBeTruthy()
    fireEvent.change(appearanceSelect(), { target: { value: other!.value } })
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(within(cardEditor()).getByTestId('card-editor-layout-kind').textContent).toBe(
      'Standard Card 2',
    )
  })
})

describe('Stage 9C-4 — image edits do not detach', () => {
  it('§11 adding an image leaves the Card on its Template', () => {
    openWorkspace(seedWithCard)
    editSeededCard()
    const png = new File([new Uint8Array([1, 2, 3])], 'art.png', { type: 'image/png' })
    fireEvent.change(within(cardEditor()).getByLabelText('画像'), { target: { files: [png] } })
    expect(layoutKind()).toBe('Standard Card')
    expect(appearanceSelect().value).not.toBe('__custom__')
  })
})
