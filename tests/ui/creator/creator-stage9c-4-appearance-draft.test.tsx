/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { applyCreatorOperation } from '../../../src/creator'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import { createCreatorSession, type CreatorSession } from '../../../src/ui/creator/creatorSession'
import { useCommittableSession } from './sessionHarness'

/**
 * Stage 9C-4 follow-up 5 (Fix A) — the Card appearance is edited in a local
 * draft and only reaches the session via "見た目の変更を適用". Editing shows in
 * the Preview immediately but leaves session / dirty / template state alone
 * until Apply; an un-applied draft never leaks to another Card, and switching
 * the used appearance discards the draft after a confirm.
 */

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** A clean session with `n` Cards, each on the default Template. */
function seedCards(n: number): () => CreatorSession {
  return () => {
    const base = createCreatorSession()
    let project = base.project
    for (let i = 0; i < n; i += 1) {
      const r = applyCreatorOperation(project, { type: 'addCardContent' })
      if (!r.ok) throw new Error('seed failed')
      project = r.state
    }
    return Object.freeze({ project, assets: base.assets, dirty: false })
  }
}

function Harness({ seed }: { seed: () => CreatorSession }) {
  const { session, commitSession } = useCommittableSession(seed)
  return <CreatorApp session={session} commitSession={commitSession} />
}

const cardListRegion = () => screen.getByRole('region', { name: 'Card list' })
const cardEditor = () => screen.getByRole('region', { name: 'Card editor' })
const unsaved = () => screen.getByTestId('creator-unsaved')
const layoutKind = () => within(cardEditor()).getByTestId('card-editor-layout-kind').textContent
const previewCanvas = () => within(cardEditor()).getByTestId('creator-preview-canvas')
const widthInput = () =>
  within(within(cardEditor()).getByTestId('card-layout-controls')).getByLabelText(
    '幅',
  ) as HTMLInputElement
const applyBtn = () =>
  within(cardEditor()).getByRole('button', { name: '見た目の変更を適用' }) as HTMLButtonElement
const templateSelect = () => within(cardEditor()).getByLabelText('テンプレート') as HTMLSelectElement

function open(seed: () => CreatorSession): void {
  render(<Harness seed={seed} />)
  fireEvent.click(screen.getByRole('button', { name: '編集' }))
}
function editRow(i: number): void {
  const rows = within(cardListRegion()).getAllByRole('row', { name: /を選択$/ })
  fireEvent.click(rows[i])
  fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
  expect(cardEditor()).toBeTruthy()
}
function backToList(): void {
  fireEvent.click(screen.getByRole('button', { name: /^← / }))
}
function setWidth(v: string): void {
  fireEvent.change(widthInput(), { target: { value: v } })
  fireEvent.blur(widthInput())
}

describe('9C-4 follow-up 5 — appearance draft', () => {
  it('§1 §2 opening + drafting changes the Preview only; session / template state hold', () => {
    open(seedCards(1))
    editRow(0)
    expect(unsaved().getAttribute('data-session-dirty')).toBe('false')

    setWidth('600')
    expect(previewCanvas().getAttribute('data-plan-width')).toBe('600') // Preview follows draft
    expect(unsaved().getAttribute('data-session-dirty')).toBe('false') // session untouched
    expect(layoutKind()).toBe('Standard Card') // still on the Template
    expect(templateSelect().value).not.toBe('__custom__')
  })

  it('§3 Apply commits the draft and detaches into 個別設定', () => {
    open(seedCards(1))
    editRow(0)
    setWidth('600')
    fireEvent.click(applyBtn())
    expect(unsaved().getAttribute('data-session-dirty')).toBe('true')
    expect(layoutKind()).toBe('個別設定')
    expect(templateSelect().value).toBe('__custom__')
    expect(previewCanvas().getAttribute('data-plan-width')).toBe('600')
  })

  it('§4 editing back to the original value disables Apply (no-op)', () => {
    open(seedCards(1))
    editRow(0)
    setWidth('600')
    expect(applyBtn().disabled).toBe(false)
    setWidth('744')
    expect(applyBtn().disabled).toBe(true)
    expect(unsaved().getAttribute('data-session-dirty')).toBe('false')
  })

  it('§7 an un-applied draft does not leak to another Card', () => {
    vi.stubGlobal('confirm', () => true) // allow the leave-draft guard
    open(seedCards(2))
    editRow(0)
    setWidth('500') // draft, not applied
    backToList()
    editRow(1)
    // Card B seeds fresh from its own Template
    expect(widthInput().value).toBe('744')
    expect(layoutKind()).toBe('Standard Card')
  })

  it('§8 switching the used appearance with a live draft asks to discard it', () => {
    const confirmSpy = vi.fn(() => false) // decline the discard
    vi.stubGlobal('confirm', confirmSpy)
    open(seedCards(1))
    editRow(0)
    setWidth('500')

    fireEvent.change(templateSelect(), { target: { value: '' } }) // try "no template"
    expect(confirmSpy).toHaveBeenCalledWith('編集中の見た目を破棄しますか？')
    // declined -> nothing changed
    expect(layoutKind()).toBe('Standard Card')
    expect(widthInput().value).toBe('500') // draft kept
  })

  it('§8b leaving the editor with a live draft is guarded', () => {
    const confirmSpy = vi.fn(() => false)
    vi.stubGlobal('confirm', confirmSpy)
    open(seedCards(1))
    editRow(0)
    setWidth('500')
    backToList()
    // guard fired and was declined — still in the editor
    expect(confirmSpy).toHaveBeenCalled()
    expect(cardEditor()).toBeTruthy()
  })
})
