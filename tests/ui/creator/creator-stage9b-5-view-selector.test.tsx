/** @vitest-environment jsdom */
/// <reference types="node" />

import { readFileSync } from 'node:fs'
import { Blob as NodeBlob } from 'node:buffer'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import App from '../../../src/App'
import { CreatorNavigation } from '../../../src/ui/creator/CreatorNavigation'
import { createFakeDeckLibrary } from './fakeDeckLibrary'

/**
 * Stage 9B-5 — the card-list / deck-view selector is one framed two-choice
 * control (a real radiogroup), not two peer buttons: the active half fills with
 * a rounded indicator + dot, both labels always visible, each half a full click
 * target. Re-selecting the current side never re-navigates or resets. Existing
 * view-switch state and Stage 9B-4 busy contracts are unchanged. The blocking
 * regression: a `.creator-app`-scoped rule keeps the transparent native radio
 * at opacity:0 even when `disabled` by a global-busy op (it otherwise loses the
 * cascade to the Stage 9B-1 generic `input:disabled { opacity: 1 }`).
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
const selector = () => screen.getByRole('radiogroup', { name: '表示切替' })
const viewRadio = (name: 'カード一覧' | 'デッキを見る') =>
  within(selector()).getByRole('radio', { name }) as HTMLInputElement
const cardListRegion = () => screen.getByRole('region', { name: 'Card list' })
const deckViewRegion = () => screen.getByRole('region', { name: 'Deck view' })
const unsaved = () => screen.getByTestId('creator-unsaved')

function openWorkspace(): void {
  const edit = screen.queryByRole('button', { name: '編集' })
  if (edit) fireEvent.click(edit)
  else fireEvent.click(screen.getByRole('button', { name: '新しいデッキ' }))
}
function addCard(): void {
  fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
}

function renderCreatorOnCardList(): void {
  render(<App />)
  enterCreator()
  openWorkspace()
  // sanity: we start on the card list
  expect(cardListRegion()).toBeTruthy()
}

// --- structure / indicator ----------------------------------------------

describe('Stage 9B-5 — one framed two-choice selector', () => {
  it('§struct both choices live in a single radiogroup, one framed control, labels always shown', () => {
    renderCreatorOnCardList()

    const group = selector()
    // exactly one group, holding exactly the two view radios
    expect(within(group).getAllByRole('radio')).toHaveLength(2)
    // both halves are the framed control's own options (not free-standing buttons)
    expect(group.querySelectorAll('.creator-view-toggle-option')).toHaveLength(2)
    // both labels are rendered text at all times (not icon-only / not hidden)
    expect(within(group).getByText('カード一覧').textContent).toBe('カード一覧')
    expect(within(group).getByText('デッキを見る').textContent).toBe('デッキを見る')
    // the active half carries the indicator hook
    const selected = group.querySelectorAll('.creator-view-toggle-option[data-selected="true"]')
    expect(selected).toHaveLength(1)
    expect(selected[0].textContent).toContain('カード一覧')
  })

  it('§1 on the card list the selector reads "カード一覧", indicator on the left', () => {
    renderCreatorOnCardList()

    expect(viewRadio('カード一覧').checked).toBe(true)
    expect(viewRadio('デッキを見る').checked).toBe(false)
    expect(selector().getAttribute('data-active')).toBe('card-list')
  })

  it('§2 on the deck view the selector reads "デッキを見る", indicator on the right', () => {
    renderCreatorOnCardList()
    fireEvent.click(viewRadio('デッキを見る'))

    expect(deckViewRegion()).toBeTruthy()
    expect(viewRadio('デッキを見る').checked).toBe(true)
    expect(viewRadio('カード一覧').checked).toBe(false)
    expect(selector().getAttribute('data-active')).toBe('deck-view')
  })
})

// --- switching --------------------------------------------------------

describe('Stage 9B-5 — switching reuses the existing view logic', () => {
  it('§3 selecting "デッキを見る" shows the deck view', () => {
    renderCreatorOnCardList()
    fireEvent.click(viewRadio('デッキを見る'))
    expect(deckViewRegion()).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Card list' })).toBeNull()
  })

  it('§4 selecting "カード一覧" returns to the card list', () => {
    renderCreatorOnCardList()
    fireEvent.click(viewRadio('デッキを見る'))
    fireEvent.click(viewRadio('カード一覧'))
    expect(cardListRegion()).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Deck view' })).toBeNull()
  })

  it('§clickarea clicking the label text (not just the dot) switches the view', () => {
    renderCreatorOnCardList()
    // click the visible label span, which covers half the control
    fireEvent.click(within(selector()).getByText('デッキを見る'))
    expect(deckViewRegion()).toBeTruthy()
  })

  it('§5 re-selecting the current side does not re-navigate or reset session state', () => {
    renderCreatorOnCardList()
    addCard()
    const revisionBefore = unsaved().getAttribute('data-revision')
    const dirtyBefore = unsaved().getAttribute('data-session-dirty')
    const statusBefore = screen.getByRole('status').textContent

    // already on the card list — clicking its radio again is a no-op
    fireEvent.click(viewRadio('カード一覧'))
    fireEvent.click(within(selector()).getByText('カード一覧'))

    expect(cardListRegion()).toBeTruthy()
    expect(within(cardListRegion()).getAllByRole('row', { name: /を選択$/ })).toHaveLength(1)
    expect(unsaved().getAttribute('data-revision')).toBe(revisionBefore)
    expect(unsaved().getAttribute('data-session-dirty')).toBe(dirtyBefore)
    expect(screen.getByRole('status').textContent).toBe(statusBefore)
  })

  it('§10 a card-list ↔ deck-view round trip preserves the project / session', () => {
    renderCreatorOnCardList()
    addCard()
    const name = screen.getByLabelText('デッキ名') as HTMLInputElement
    fireEvent.change(name, { target: { value: '往復デッキ' } })
    fireEvent.blur(name)
    const revisionBefore = unsaved().getAttribute('data-revision')

    fireEvent.click(viewRadio('デッキを見る'))
    expect(deckViewRegion()).toBeTruthy()
    fireEvent.click(viewRadio('カード一覧'))

    expect((screen.getByLabelText('デッキ名') as HTMLInputElement).value).toBe('往復デッキ')
    expect(within(cardListRegion()).getAllByRole('row', { name: /を選択$/ })).toHaveLength(1)
    expect(unsaved().getAttribute('data-project-name')).toBe('往復デッキ')
    expect(unsaved().getAttribute('data-revision')).toBe(revisionBefore)
  })
})

// --- accessibility ---------------------------------------------------

describe('Stage 9B-5 — accessible two-choice semantics', () => {
  it('§6 the choices are native, focusable radios (keyboard-operable), not mouse-only', () => {
    renderCreatorOnCardList()
    const card = viewRadio('カード一覧')
    const deck = viewRadio('デッキを見る')

    // native radio inputs → the platform handles Space / arrow-key selection
    expect(card.tagName).toBe('INPUT')
    expect(card.type).toBe('radio')
    // grouped, so arrow keys move within the one selector
    expect(card.name).toBe(deck.name)

    // reachable by keyboard focus while idle
    expect(card.disabled).toBe(false)
    expect(deck.disabled).toBe(false)
    deck.focus()
    expect(document.activeElement).toBe(deck)
  })

  it('§7 selected state is exposed to assistive tech (checked radio, named group)', () => {
    renderCreatorOnCardList()
    expect(within(selector()).getByRole('radio', { name: 'カード一覧', checked: true })).toBeTruthy()
    expect(
      within(selector()).getByRole('radio', { name: 'デッキを見る', checked: false }),
    ).toBeTruthy()

    fireEvent.click(viewRadio('デッキを見る'))
    expect(within(selector()).getByRole('radio', { name: 'デッキを見る', checked: true })).toBeTruthy()
    expect(
      within(selector()).getByRole('radio', { name: 'カード一覧', checked: false }),
    ).toBeTruthy()
  })

  it('§focus-visible the stylesheet gives the focused half a visible ring', () => {
    // The rule targets the (visually-transparent) input's focus-visible state
    // and paints the outline on the adjacent visible label.
    const css = readFileSync('src/ui/creator/creator.css', 'utf8')
    expect(css).toMatch(
      /\.creator-view-toggle-input:focus-visible \+ \.creator-view-toggle-label\s*\{[^}]*outline/,
    )
  })
})

// --- busy contracts ------------------------------------------------

describe('Stage 9B-5 — busy contracts unchanged', () => {
  const RealBlob = globalThis.Blob
  beforeAll(() => {
    globalThis.Blob = NodeBlob as unknown as typeof Blob
  })
  afterAll(() => {
    globalThis.Blob = RealBlob
  })

  it('§8 an in-flight export (output-local busy) does NOT disable the view selector', async () => {
    const repo = createFakeDeckLibrary()
    repo.holdNextPut()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await waitFor(() => expect(screen.getByRole('button', { name: '新しいデッキ' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: '新しいデッキ' }))
    addCard()

    fireEvent.click(
      within(screen.getByRole('region', { name: 'Actions' })).getByRole('button', {
        name: '編集用ファイルを出力',
      }),
    )
    await waitFor(() => expect(repo.isPutHeld()).toBe(true))

    // output is toolbar-local (Stage 9B-4): the selector stays fully usable
    expect(viewRadio('カード一覧').disabled).toBe(false)
    expect(viewRadio('デッキを見る').disabled).toBe(false)
    fireEvent.click(viewRadio('デッキを見る'))
    expect(deckViewRegion()).toBeTruthy()

    repo.releasePut()
    await waitFor(() =>
      expect(
        (
          within(screen.getByRole('region', { name: 'Actions' })).getByRole('button', {
            name: '編集用ファイルを出力',
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    )
  })

  it('§9 the selector still follows the global busy flag (wiring unchanged)', () => {
    // A global-busy operation (import / image registration) is only ever
    // triggered from the deck list / editor — screens where the selector is
    // not shown — so this locks the wiring at the component boundary: while
    // `busy`, both halves are disabled; idle, both are operable.
    const onNavigate = vi.fn()
    const { rerender } = render(
      <CreatorNavigation
        mode={{ kind: 'card-list' }}
        busy
        projectName="Deck"
        onNavigate={onNavigate}
      />,
    )
    expect((within(selector()).getByRole('radio', { name: 'カード一覧' }) as HTMLInputElement).disabled).toBe(true)
    expect((within(selector()).getByRole('radio', { name: 'デッキを見る' }) as HTMLInputElement).disabled).toBe(true)

    rerender(
      <CreatorNavigation
        mode={{ kind: 'card-list' }}
        busy={false}
        projectName="Deck"
        onNavigate={onNavigate}
      />,
    )
    expect((within(selector()).getByRole('radio', { name: 'カード一覧' }) as HTMLInputElement).disabled).toBe(false)
    expect((within(selector()).getByRole('radio', { name: 'デッキを見る' }) as HTMLInputElement).disabled).toBe(false)
  })
})

// --- Blocking regression: disabled radio must stay invisible ---------

/** Minimal a,b,c specificity for a flat compound/descendant selector. */
function specificity(sel: string): [number, number, number] {
  let s = sel
  const ids = (s.match(/#[\w-]+/g) ?? []).length
  s = s.replace(/#[\w-]+/g, ' ')
  const pseudoElements = (s.match(/::[\w-]+/g) ?? []).length
  s = s.replace(/::[\w-]+/g, ' ')
  const pseudoClasses = (s.match(/:[\w-]+/g) ?? []).length
  s = s.replace(/:[\w-]+/g, ' ')
  const attrs = (s.match(/\[[^\]]+\]/g) ?? []).length
  s = s.replace(/\[[^\]]+\]/g, ' ')
  const classes = (s.match(/\.[\w-]+/g) ?? []).length
  s = s.replace(/\.[\w-]+/g, ' ')
  const types = (s.match(/\b[a-z][\w-]*\b/gi) ?? []).length
  return [ids, classes + attrs + pseudoClasses, types + pseudoElements]
}
const gt = (a: [number, number, number], b: [number, number, number]) =>
  a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] > b[2]

describe('Stage 9B-5 — global-busy disabled radio never becomes visible (Blocking)', () => {
  it('a .creator-app-scoped rule pins the radio to opacity:0 for idle AND :disabled', () => {
    const css = readFileSync('src/ui/creator/creator.css', 'utf8')
    // the radio opacity rule, disabled variant included, scoped under .creator-app
    expect(css).toMatch(
      /\.creator-app \.creator-view-toggle-input,\s*\.creator-app \.creator-view-toggle-input:disabled\s*\{[^}]*opacity:\s*0/,
    )
    // the Stage 9B-1 generic readability rule is still there and still opacity:1
    expect(css).toMatch(
      /\.creator-app input:disabled,[\s\S]*?\.creator-app textarea:disabled\s*\{[^}]*opacity:\s*1/,
    )
    // and the toggle rule wins the cascade over that generic one
    const toggleDisabled = specificity('.creator-app .creator-view-toggle-input:disabled')
    const genericDisabled = specificity('.creator-app input:disabled')
    expect(toggleDisabled).toEqual([0, 3, 0])
    expect(genericDisabled).toEqual([0, 2, 1])
    expect(gt(toggleDisabled, genericDisabled)).toBe(true)
  })

  it('while global busy the radio is disabled but still a present, checked, named DOM node', () => {
    render(
      <CreatorNavigation
        mode={{ kind: 'card-list' }}
        busy
        projectName="Deck"
        onNavigate={vi.fn()}
      />,
    )
    const card = within(selector()).getByRole('radio', { name: 'カード一覧' }) as HTMLInputElement
    const deck = within(selector()).getByRole('radio', { name: 'デッキを見る' }) as HTMLInputElement
    // disabled for the duration…
    expect(card.disabled).toBe(true)
    expect(deck.disabled).toBe(true)
    // …but the control is untouched: both radios present, semantics intact
    expect(within(selector()).getAllByRole('radio')).toHaveLength(2)
    expect(card.checked).toBe(true)
    expect(deck.checked).toBe(false)
    // the visible half still shows its label and the indicator hook
    expect(within(selector()).getByText('カード一覧').textContent).toBe('カード一覧')
    expect(
      selector().querySelector('.creator-view-toggle-option[data-selected="true"]')?.textContent,
    ).toContain('カード一覧')
  })

  it('the toggle option forces flex-direction:row so the dot sits beside the label', () => {
    const css = readFileSync('src/ui/creator/creator.css', 'utf8')
    expect(css).toMatch(
      /\.creator-app \.creator-view-toggle-option\s*\{[^}]*flex-direction:\s*row/,
    )
    // beats the generic .creator-app label { flex-direction: column }
    expect(gt(specificity('.creator-app .creator-view-toggle-option'), specificity('.creator-app label'))).toBe(
      true,
    )
  })

  it('the indicator dot is a non-shrinking 6px circle on both halves', () => {
    const css = readFileSync('src/ui/creator/creator.css', 'utf8')
    const rule = css.match(
      /\.creator-app \.creator-view-toggle-option::before\s*\{([^}]*)\}/,
    )?.[1]
    expect(rule).toBeTruthy()
    // exact square, so border-radius:50% renders a true circle…
    expect(rule).toMatch(/(^|[\s;])width:\s*6px/)
    expect(rule).toMatch(/(^|[\s;])height:\s*6px/)
    expect(rule).toMatch(/(^|[\s;])border-radius:\s*50%/)
    // …and it must not shrink as a flex item on the longer "デッキを見る" half.
    expect(rule).toMatch(/(^|[\s;])flex:\s*0\s+0\s+6px/)
    // the two halves share the one ::before rule — no per-side override exists
    expect(
      css.match(/\.creator-view-toggle-option(\[data-selected='true'\])?::before/g),
    ).toEqual(['.creator-view-toggle-option::before', ".creator-view-toggle-option[data-selected='true']::before"])
  })
})
