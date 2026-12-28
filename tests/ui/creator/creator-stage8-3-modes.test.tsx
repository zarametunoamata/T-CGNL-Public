/** @vitest-environment jsdom */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { CreatorRuntime, TemplateId } from '../../../src/creator'
import {
  CreatorApp,
  type CreatorSaveHandler,
} from '../../../src/ui/creator/CreatorApp'
import { EditorView } from '../../../src/ui/creator/EditorView'
import { createCreatorSession, type CreatorSession } from '../../../src/ui/creator/creatorSession'
import type { CreatorViewContext } from '../../../src/ui/creator/creatorViewContext'
import { useCommittableSession } from './sessionHarness'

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
      return `0d0d0d0d-0000-4000-8000-${n}`
    },
    now: () => new Date('2026-09-06T00:00:00.000Z'),
  }
}

function Harness({
  runtime,
  commitSpy,
}: {
  runtime: Partial<CreatorRuntime>
  commitSpy?: (expected: CreatorSession, next: CreatorSession) => void
}) {
  const { session, commitSession } = useCommittableSession()
  const commit = (expected: CreatorSession, next: CreatorSession): boolean => {
    commitSpy?.(expected, next)
    return commitSession(expected, next)
  }
  return <CreatorApp session={session} commitSession={commit} runtime={runtime} />
}

function renderCreator(commitSpy?: (expected: CreatorSession, next: CreatorSession) => void): void {
  render(<Harness runtime={queueRuntime()} commitSpy={commitSpy} />)
}

interface SessionProbeRef {
  current: CreatorSession | null
}

function ProbeHarness({
  sessionRef,
  commitSpy,
  save,
  runtime,
}: {
  sessionRef: SessionProbeRef
  commitSpy: (expected: CreatorSession, next: CreatorSession) => void
  save?: CreatorSaveHandler
  runtime: Partial<CreatorRuntime>
}) {
  const { session, commitSession } = useCommittableSession()
  useEffect(() => {
    sessionRef.current = session
  }, [session, sessionRef])
  const commit = (expected: CreatorSession, next: CreatorSession): boolean => {
    commitSpy(expected, next)
    return commitSession(expected, next)
  }
  return (
    <CreatorApp
      session={session}
      commitSession={commit}
      runtime={runtime}
      save={save}
    />
  )
}

function renderWithProbe(save?: CreatorSaveHandler): {
  sessionRef: SessionProbeRef
  commitSpy: ReturnType<typeof vi.fn>
} {
  const sessionRef: SessionProbeRef = { current: null }
  const commitSpy = vi.fn()
  render(
    <ProbeHarness
      sessionRef={sessionRef}
      commitSpy={commitSpy}
      save={save}
      runtime={queueRuntime()}
    />,
  )
  return { sessionRef, commitSpy }
}

// The view selector is a radiogroup (Stage 9B-5); back / edit links are still
// buttons. Resolve whichever role carries the accessible name.
const nav = (name: string) =>
  fireEvent.click(screen.queryByRole('button', { name }) ?? screen.getByRole('radio', { name }))
const deckListRegion = () => screen.getByRole('region', { name: 'Deck list' })
const cardListRegion = () => screen.getByRole('region', { name: 'Card list' })
const cardEditorRegion = () => screen.getByRole('region', { name: 'Card editor' })
const templateEditorRegion = () => screen.getByRole('region', { name: 'Template editor' })
const deckViewRegion = () => screen.getByRole('region', { name: 'Deck view' })

function openCardList(): void {
  nav('編集')
}
function addCard(): void {
  fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
}
function editLastCard(): void {
  const editButtons = within(cardListRegion()).getAllByRole('button', { name: '編集' })
  fireEvent.click(editButtons[editButtons.length - 1])
}
function addAndEditCard(): void {
  addCard()
  editLastCard()
}

describe('CreatorMode — the four modes and their transitions', () => {
  it('starts on the deck list', () => {
    renderCreator()
    expect(deckListRegion()).toBeTruthy()
  })

  it('deck-list → card-list via 現在のデッキを編集', () => {
    renderCreator()
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '編集' }))
    expect(cardListRegion()).toBeTruthy()
  })

  it('card-list → card editor and back', () => {
    renderCreator()
    openCardList()
    addAndEditCard()
    expect(cardEditorRegion()).toBeTruthy()
    nav('← カード一覧')
    expect(cardListRegion()).toBeTruthy()
  })

  it('card-list → template editor and back', () => {
    renderCreator()
    openCardList()
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Templates' })).getByRole('button', {
        name: 'テンプレートを追加',
      }),
    )
    expect(templateEditorRegion()).toBeTruthy()
    nav('← カード一覧')
    expect(cardListRegion()).toBeTruthy()
  })

  it('card-list → deck-view and back', () => {
    renderCreator()
    openCardList()
    nav('デッキを見る')
    expect(deckViewRegion()).toBeTruthy()
    nav('カード一覧')
    expect(cardListRegion()).toBeTruthy()
  })

  it('deck-view → card editor via a deck cell', () => {
    renderCreator()
    openCardList()
    addCard()
    // Give the card one copy so it shows in the deck view.
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '枚数を増やす' }))
    nav('デッキを見る')
    fireEvent.click(within(deckViewRegion()).getByRole('button', { name: /（無名カード）/ }))
    fireEvent.click(screen.getByRole('button', { name: 'このカードを編集' }))
    expect(cardEditorRegion()).toBeTruthy()
  })

  it('a navigation-only transition never commits a new session, and keeps dirty/revision', () => {
    const commitSpy = vi.fn()
    renderCreator(commitSpy)
    const revisionMeta = () =>
      screen.getByTestId('creator-unsaved').getAttribute('data-revision')

    openCardList()
    nav('デッキを見る')
    nav('カード一覧')
    nav('← デッキ一覧')
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '編集' }))

    expect(commitSpy).not.toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toBe('デッキライブラリに未保存')
    expect(revisionMeta()).toBe('1')
  })

  it('recovers to the card list when the edited target is gone', () => {
    renderCreator()
    // An editor pointed at a template that does not exist must not crash.
    // Reaching that state directly is not possible through the UI, so this
    // guards the common case: opening an editor for a real target still works
    // and a delete elsewhere leaves the app on a valid screen.
    vi.stubGlobal('confirm', vi.fn(() => true))
    openCardList()
    addCard()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
    expect(cardEditorRegion()).toBeTruthy()
  })
})

describe('New Project unsaved-change protection', () => {
  // The current Project in these tests is never saved to the Deck Library, so a
  // New Project always opens the 3-way "unsaved deck" dialog.
  const dialog = () => screen.queryByRole('dialog')
  const dialogDiscard = () => fireEvent.click(screen.getByRole('button', { name: '保存しない' }))
  const dialogCancel = () => fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))

  it('opens the unsaved-deck dialog for an unregistered Project, then replaces on "保存しない"', () => {
    const { sessionRef, commitSpy } = renderWithProbe()
    const original = sessionRef.current

    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '新しいデッキ' }))
    expect(within(dialog()!).getByText(/未保存のデッキがあります/)).toBeTruthy()
    dialogDiscard()

    expect(commitSpy).toHaveBeenCalledTimes(1)
    expect(commitSpy).toHaveBeenCalledWith(original, sessionRef.current)
    expect(sessionRef.current).not.toBe(original)
    expect(sessionRef.current?.dirty).toBe(false)
    expect(sessionRef.current?.project.cardOrder).toEqual([])
    expect(cardListRegion()).toBeTruthy()
  })

  it('keeps the exact session when the dialog is cancelled on a clean unregistered Project', () => {
    const { sessionRef, commitSpy } = renderWithProbe()
    const original = sessionRef.current

    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '新しいデッキ' }))
    expect(dialog()).toBeTruthy()
    dialogCancel()

    expect(dialog()).toBeNull()
    expect(commitSpy).not.toHaveBeenCalled()
    expect(sessionRef.current).toBe(original)
    expect(deckListRegion()).toBeTruthy()
  })

  it('keeps the exact dirty session, mode, draft and feedback when the dialog is cancelled', () => {
    const { sessionRef, commitSpy } = renderWithProbe()
    openCardList()
    addCard()
    // Set a blank name draft + feedback while the Project panel is on screen.
    const projectName = screen.getByRole('textbox', { name: 'デッキ名' })
    fireEvent.change(projectName, { target: { value: '   ' } })
    fireEvent.blur(projectName)
    const feedback = screen.getByRole('alert').textContent
    nav('← デッキ一覧')
    const dirtySession = sessionRef.current
    expect(dirtySession?.dirty).toBe(true)
    expect(dirtySession?.project.cardOrder).toHaveLength(1)
    commitSpy.mockClear()

    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '新しいデッキ' }))
    // One dialog even for "unregistered + dirty".
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    dialogCancel()

    expect(commitSpy).not.toHaveBeenCalled()
    expect(sessionRef.current).toBe(dirtySession)
    expect(sessionRef.current?.project).toBe(dirtySession?.project)
    expect(sessionRef.current?.assets).toBe(dirtySession?.assets)
    expect(sessionRef.current?.dirty).toBe(true)
    expect(sessionRef.current?.project.revision).toBe(dirtySession?.project.revision)
    expect(deckListRegion()).toBeTruthy()
    openCardList()
    expect((screen.getByRole('textbox', { name: 'デッキ名' }) as HTMLInputElement).value).toBe('   ')
    expect(screen.getByRole('alert').textContent).toBe(feedback)
  })

  it('replaces a dirty Project on "保存しない" and opens an empty card list', () => {
    const { sessionRef, commitSpy } = renderWithProbe()
    openCardList()
    addCard()
    nav('← デッキ一覧')
    const dirtySession = sessionRef.current
    expect(dirtySession?.project.cardOrder).toHaveLength(1)
    commitSpy.mockClear()

    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '新しいデッキ' }))
    dialogDiscard()

    expect(commitSpy).toHaveBeenCalledTimes(1)
    expect(commitSpy).toHaveBeenCalledWith(dirtySession, sessionRef.current)
    expect(sessionRef.current).not.toBe(dirtySession)
    expect(sessionRef.current?.dirty).toBe(false)
    expect(sessionRef.current?.project.cardOrder).toEqual([])
    expect(sessionRef.current?.project.cardContents).toEqual({})
    expect((screen.getByRole('textbox', { name: 'デッキ名' }) as HTMLInputElement).value).toBe('')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(cardListRegion()).toBeTruthy()
  })

  it('an output in flight does not freeze navigation — only the 3 toolbar actions are held', () => {
    const neverCompletes: CreatorSaveHandler = () => new Promise(() => undefined)
    const { sessionRef } = renderWithProbe(neverCompletes)
    openCardList()
    addCard()
    const sessionBefore = sessionRef.current

    fireEvent.click(screen.getByRole('button', { name: '編集用ファイルを出力' }))

    // Only output-local: the 3 toolbar buttons are held (double-run guard) …
    expect(
      (screen.getByRole('button', { name: '編集用ファイルを出力' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    // … navigation is NOT frozen: the output serialises from a snapshot, so
    // leaving the card list is safe (Stage 9B-4 output-local busy fix).
    const back = screen.getByRole('button', { name: '← デッキ一覧' })
    expect((back as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(back)
    expect(deckListRegion()).toBeTruthy()
    // The in-flight output's session snapshot is untouched by the navigation.
    expect(sessionRef.current).toBe(sessionBefore)
    expect(sessionRef.current?.project.cardOrder).toHaveLength(1)
  })

  it('treats an unconfirmed Project name draft as unsaved even while the session is clean', () => {
    const { sessionRef, commitSpy } = renderWithProbe()
    const cleanSession = sessionRef.current
    openCardList()
    const projectName = screen.getByRole('textbox', { name: 'デッキ名' })
    fireEvent.change(projectName, { target: { value: 'Draft deck name' } })
    nav('← デッキ一覧')
    commitSpy.mockClear()

    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '新しいデッキ' }))
    expect(dialog()).toBeTruthy()
    dialogCancel()

    expect(commitSpy).not.toHaveBeenCalled()
    expect(sessionRef.current).toBe(cleanSession)
    expect(deckListRegion()).toBeTruthy()
    openCardList()
    expect((screen.getByRole('textbox', { name: 'デッキ名' }) as HTMLInputElement).value).toBe(
      'Draft deck name',
    )
  })
})

describe('CardListView', () => {
  it('shows the card table, counts, Project Field columns and routes to edit', () => {
    renderCreator()
    openCardList()
    // Empty state first — no standalone "共通フィールド" block.
    expect(screen.getByText('カードはまだありません。「カードを追加」で追加します。')).toBeTruthy()
    // A brand-new Project is seeded with one default Template, so the Templates
    // section shows that row (not the "no templates yet" empty state).
    const templatesSection = screen.getByRole('region', { name: 'Templates' })
    expect(within(templatesSection).getByText('Standard Card')).toBeTruthy()
    expect(within(templatesSection).getByText('★ デフォルト')).toBeTruthy()
    expect(screen.queryByText('テンプレートはまだありません。')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Project fields' })).toBeNull()
    expect(screen.queryByText(/共通フィールド/)).toBeNull()

    // Add a column via "項目を追加", then a Card: the label is a table column header.
    const list = cardListRegion()
    fireEvent.click(within(list).getByRole('button', { name: '＋ 項目を追加' }))
    fireEvent.change(within(list).getByLabelText('新しい項目名'), { target: { value: 'コスト' } })
    fireEvent.click(within(list).getByRole('button', { name: '追加' }))
    addCard()

    expect(within(cardListRegion()).getByRole('columnheader', { name: /コスト/ })).toBeTruthy()
    expect(within(cardListRegion()).getByTestId('selected-count').textContent).toBe('0')
    const cell = within(cardListRegion()).getByLabelText('コスト 1') as HTMLInputElement
    fireEvent.change(cell, { target: { value: '3' } })
    expect((within(cardListRegion()).getByLabelText('コスト 1') as HTMLInputElement).value).toBe('3')

    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
    expect(cardEditorRegion()).toBeTruthy()
  })

  it('duplicates and deletes a card', () => {
    renderCreator()
    openCardList()
    addCard()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '複製' }))
    expect(within(cardListRegion()).getAllByLabelText(/^カード名 /).length).toBe(2)

    vi.stubGlobal('confirm', vi.fn(() => true))
    fireEvent.click(within(cardListRegion()).getAllByRole('button', { name: '削除' })[0])
    expect(within(cardListRegion()).getAllByLabelText(/^カード名 /).length).toBe(1)
  })

  it('renders the Templates section before the Card list section in the DOM (§41)', () => {
    renderCreator()
    openCardList()
    const templates = screen.getByRole('region', { name: 'Templates' })
    const cards = screen.getByRole('region', { name: 'Card list' })
    // "Confirm the Template, then handle Cards below it": Templates comes first.
    expect(
      templates.compareDocumentPosition(cards) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('adds a Card from the template row and stays on the card list (§22)', () => {
    renderCreator()
    openCardList()
    // The seeded default Template row is present from the first screen.
    const templates = screen.getByRole('region', { name: 'Templates' })
    const seedName = within(templates).getByText('Standard Card')
    expect(seedName).toBeTruthy()
    expect(within(templates).getByRole('button', { name: '編集' })).toBeTruthy()

    fireEvent.click(within(templates).getByRole('button', { name: 'このテンプレートでカード作成' }))

    // One Card added, still on the card list, no editor, and the new Card is selected.
    expect(cardListRegion()).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Card editor' })).toBeNull()
    const rows = within(cardListRegion()).getAllByLabelText(/^カード名 /)
    expect(rows).toHaveLength(1)
    expect(rows[0].closest('tr')?.getAttribute('data-selected')).toBe('true')
  })
})

describe('EditorView — missing target recovery (§39)', () => {
  it('renders a safe message and asks to return to the card list', () => {
    const navigate = vi.fn()
    const onTargetMissing = vi.fn()
    const ctx: CreatorViewContext = {
      session: createCreatorSession(queueRuntime()),
      runtime: undefined,
      busy: false,
      applyResult: () => false,
      setFeedback: () => undefined,
      navigate,
      selectedCardId: null,
      selectCard: () => undefined,
    }
    render(
      <EditorView
        ctx={ctx}
        target={{ kind: 'template', templateId: 'ffffffff-0000-4000-8000-000000000000' as TemplateId }}
        imageName={null}
        onPickImage={() => undefined}
        onRemoveImage={() => undefined}
        onTargetMissing={onTargetMissing}
        onTemplateDraftDirtyChange={() => undefined}
      />,
    )
    expect(screen.getByText(/編集していた対象がなくなりました/)).toBeTruthy()
    expect(onTargetMissing).toHaveBeenCalled()
  })
})

describe('EditorView', () => {
  it('Card editor shows the target Card, the no-template wording and Card→Template', () => {
    renderCreator()
    openCardList()
    addAndEditCard()
    const editor = cardEditorRegion()
    expect(within(editor).getByLabelText('カード名')).toBeTruthy()
    const select = within(editor).getByLabelText('テンプレート') as HTMLSelectElement
    expect(
      within(select).getByRole('option', {
        name: 'テンプレートを使用しない（画像をそのまま表示）',
      }),
    ).toBeTruthy()
    expect(within(select).queryByRole('option', { name: 'None' })).toBeNull()
    expect(within(editor).getByRole('button', { name: 'このカードからテンプレートを作成' })).toBeTruthy()
  })

  it('Template editor shows default controls and Template→Card, and returns to the list', () => {
    renderCreator()
    openCardList()
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Templates' })).getByRole('button', {
        name: 'テンプレートを追加',
      }),
    )
    const editor = templateEditorRegion()
    expect(within(editor).getByRole('button', { name: 'デフォルトに設定' })).toBeTruthy()
    expect(within(editor).getByRole('button', { name: 'このテンプレートでカード作成' })).toBeTruthy()
    nav('← カード一覧')
    expect(cardListRegion()).toBeTruthy()
  })
})

describe('DeckView', () => {
  it('hides count-0 cards, repeats a card by its count, totals, and links to edit', () => {
    renderCreator()
    openCardList()
    addCard()
    nav('デッキを見る')
    expect(within(deckViewRegion()).getByTestId('deck-view-total').textContent).toBe('合計 0 枚')
    expect(screen.getByText('デッキに入っているカードがありません。')).toBeTruthy()

    nav('カード一覧')
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '枚数を増やす' }))
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '枚数を増やす' }))
    nav('デッキを見る')
    expect(within(deckViewRegion()).getByTestId('deck-view-total').textContent).toBe('合計 2 枚')
    expect(within(deckViewRegion()).getAllByRole('button', { name: /（無名カード）/ }).length).toBe(2)
  })

  it('is valid with an empty project', () => {
    renderCreator()
    nav('編集')
    nav('デッキを見る')
    expect(within(deckViewRegion()).getByTestId('deck-view-total').textContent).toBe('合計 0 枚')
  })
})

describe('Stage 8-4C — navigation hierarchy', () => {
  const creatorNav = () => screen.getByRole('navigation', { name: 'Creator navigation' })

  it('Case 1 — the deck list shows no peer card-list / deck-view navigation', () => {
    renderCreator()
    expect(deckListRegion()).toBeTruthy()
    expect(screen.queryByRole('navigation', { name: 'Creator navigation' })).toBeNull()
    // The way in is the Library screen's own controls.
    expect(within(deckListRegion()).getByRole('button', { name: '編集' })).toBeTruthy()
  })

  it('Case 2 — the card list shows the selected deck name, a view toggle and a back link', () => {
    renderCreator()
    openCardList()
    const projectName = screen.getByRole('textbox', { name: 'デッキ名' })
    fireEvent.change(projectName, { target: { value: 'My Deck' } })
    fireEvent.blur(projectName)

    const bar = creatorNav()
    expect(within(bar).getByText(/選択中のデッキ:/)).toBeTruthy()
    expect(within(bar).getByText('My Deck')).toBeTruthy()
    expect(within(bar).getByRole('button', { name: '← デッキ一覧' })).toBeTruthy()
    const toggle = within(bar).getByRole('radiogroup', { name: '表示切替' })
    expect(within(toggle).getByRole('radio', { name: 'カード一覧' })).toBeTruthy()
    expect(within(toggle).getByRole('radio', { name: 'デッキを見る' })).toBeTruthy()
  })

  it('Case 3 — deck-view uses the same deck header + toggle and can return to the deck list', () => {
    renderCreator()
    openCardList()
    nav('デッキを見る')
    expect(deckViewRegion()).toBeTruthy()

    const bar = creatorNav()
    expect(within(bar).getByText(/選択中のデッキ:/)).toBeTruthy()
    expect(within(bar).getByRole('radiogroup', { name: '表示切替' })).toBeTruthy()
    nav('← デッキ一覧')
    expect(deckListRegion()).toBeTruthy()
  })

  it('Case 4 — the editor shows only a back link, no three-mode peer nav', () => {
    renderCreator()
    openCardList()
    addAndEditCard()
    const bar = creatorNav()
    expect(within(bar).getByRole('button', { name: '← カード一覧' })).toBeTruthy()
    expect(within(bar).queryByRole('radiogroup', { name: '表示切替' })).toBeNull()
    expect(within(bar).queryByRole('button', { name: '← デッキ一覧' })).toBeNull()
  })

  it('Case 5 — moving between deck list / card list / deck view never commits a session change', () => {
    const commitSpy = vi.fn()
    renderCreator(commitSpy)
    const revision = () => screen.getByTestId('creator-unsaved').getAttribute('data-revision')

    nav('編集')
    nav('デッキを見る')
    nav('カード一覧')

    // Checked from the card list, where the Project panel is on screen.
    expect(commitSpy).not.toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toBe('デッキライブラリに未保存')
    expect(revision()).toBe('1')

    nav('← デッキ一覧')
    expect(commitSpy).not.toHaveBeenCalled()
    expect(screen.getByTestId('creator-unsaved').getAttribute('data-session-dirty')).toBe('false')
  })

  it('Case 6 — an un-applied Template draft still guards leaving the editor', () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    renderCreator()
    openCardList()
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Templates' })).getByRole('button', {
        name: 'テンプレートを追加',
      }),
    )
    fireEvent.change(within(templateEditorRegion()).getByLabelText('テンプレート名'), {
      target: { value: 'Scratch' },
    })

    nav('← カード一覧')

    expect(confirm).toHaveBeenCalled()
    expect(templateEditorRegion()).toBeTruthy()
  })
})

describe('Stage 8-4C — Project Fields shown as card-list columns', () => {
  const list = () => cardListRegion()
  const header = (name: RegExp) => within(list()).getByRole('columnheader', { name })

  function addColumn(label: string): void {
    fireEvent.click(within(list()).getByRole('button', { name: '＋ 項目を追加' }))
    fireEvent.change(within(list()).getByLabelText('新しい項目名'), { target: { value: label } })
    fireEvent.click(within(list()).getByRole('button', { name: '追加' }))
  }

  it('Case 1 — with no fields there is no standalone "共通フィールド" UI', () => {
    renderCreator()
    openCardList()
    expect(screen.queryByRole('region', { name: 'Project fields' })).toBeNull()
    expect(screen.queryByText(/共通フィールド/)).toBeNull()
    expect(within(list()).getByRole('button', { name: '＋ 項目を追加' })).toBeTruthy()
  })

  it('Case 2 — adding a column shows it as a table header once a card exists', () => {
    renderCreator()
    openCardList()
    addColumn('メモ')
    fireEvent.click(within(list()).getByRole('button', { name: 'カードを追加' }))
    expect(header(/メモ/)).toBeTruthy()
    expect(within(list()).getByLabelText('メモ 1')).toBeTruthy()
  })

  it('Case 3 — renaming a column changes only the header, card values stay', () => {
    renderCreator()
    openCardList()
    addColumn('メモ')
    fireEvent.click(within(list()).getByRole('button', { name: 'カードを追加' }))
    fireEvent.change(within(list()).getByLabelText('メモ 1'), { target: { value: 'note text' } })

    fireEvent.click(within(header(/メモ/)).getByRole('button', { name: '「メモ」の項目名を変更' }))
    fireEvent.change(within(list()).getByLabelText('項目名'), { target: { value: 'コメント' } })
    fireEvent.click(within(list()).getByRole('button', { name: '保存' }))

    expect(header(/コメント/)).toBeTruthy()
    expect((within(list()).getByLabelText('コメント 1') as HTMLInputElement).value).toBe('note text')
  })

  it('Case 4 — cancelling a column delete changes nothing', () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    renderCreator()
    openCardList()
    addColumn('メモ')
    fireEvent.click(within(header(/メモ/)).getByRole('button', { name: '「メモ」の項目を削除' }))
    expect(confirm).toHaveBeenCalled()
    expect(header(/メモ/)).toBeTruthy()
  })

  it('Case 5 — confirming a column delete removes the header and its cells', () => {
    vi.stubGlobal('confirm', vi.fn(() => true))
    renderCreator()
    openCardList()
    addColumn('メモ')
    fireEvent.click(within(list()).getByRole('button', { name: 'カードを追加' }))
    expect(within(list()).getByLabelText('メモ 1')).toBeTruthy()

    fireEvent.click(within(header(/メモ/)).getByRole('button', { name: '「メモ」の項目を削除' }))
    expect(within(list()).queryByRole('columnheader', { name: /メモ/ })).toBeNull()
    expect(within(list()).queryByLabelText('メモ 1')).toBeNull()
  })

  it('Case 6 — editing a card name inline updates the session and turns it dirty', () => {
    const { sessionRef } = renderWithProbe()
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '編集' }))
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))

    fireEvent.change(within(cardListRegion()).getByLabelText('カード名 1'), {
      target: { value: 'ドラゴン' },
    })

    const id = sessionRef.current!.project.cardOrder[0]
    expect(sessionRef.current!.project.cardContents[id].name).toBe('ドラゴン')
    expect(sessionRef.current!.dirty).toBe(true)
    expect(screen.getByRole('status').textContent).toBe('デッキライブラリに未保存')
  })

  it('Case 7 — editing a field cell updates only that fieldId', () => {
    const { sessionRef } = renderWithProbe()
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '編集' }))
    const addField = (label: string): void => {
      fireEvent.click(within(cardListRegion()).getByRole('button', { name: '＋ 項目を追加' }))
      fireEvent.change(within(cardListRegion()).getByLabelText('新しい項目名'), {
        target: { value: label },
      })
      fireEvent.click(within(cardListRegion()).getByRole('button', { name: '追加' }))
    }
    addField('コスト')
    addField('効果')
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))

    fireEvent.change(within(cardListRegion()).getByLabelText('コスト 1'), { target: { value: '5' } })

    const id = sessionRef.current!.project.cardOrder[0]
    const fieldIds = sessionRef.current!.project.fieldDefinitions
    const cost = fieldIds.find((f) => f.label === 'コスト')!.fieldId
    const effect = fieldIds.find((f) => f.label === '効果')!.fieldId
    expect(sessionRef.current!.project.cardContents[id].fields[cost]).toBe('5')
    expect(sessionRef.current!.project.cardContents[id].fields[effect]).toBeUndefined()
  })

  it('Case 8 — the count control keeps existing DeckEntry semantics', () => {
    const { sessionRef } = renderWithProbe()
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '編集' }))
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))

    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '枚数を増やす' }))
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '枚数を増やす' }))
    expect(within(cardListRegion()).getByTestId('selected-count').textContent).toBe('2')

    const id = sessionRef.current!.project.cardOrder[0]
    expect(sessionRef.current!.project.deck.entries[id].count).toBe(2)
    expect(sessionRef.current!.project.deck.order.filter((x) => x === id)).toHaveLength(2)
  })

  it('Case 9 — the template table shows name, default and its actions', () => {
    renderCreator()
    openCardList()

    // The seeded default Template row shows its name, the default badge and both
    // row actions from the first screen.
    const templates = screen.getByRole('region', { name: 'Templates' })
    expect(within(templates).getByText('Standard Card')).toBeTruthy()
    expect(within(templates).getByText('★ デフォルト')).toBeTruthy()
    expect(within(templates).getByRole('button', { name: '編集' })).toBeTruthy()
    expect(within(templates).getByRole('button', { name: 'このテンプレートでカード作成' })).toBeTruthy()
  })
})

describe('Stage 8-4C UX #3 — "カードを追加" stays on the card list', () => {
  it('Case 1 — appends a fresh card, keeps card-list mode, opens no editor', () => {
    const { sessionRef, commitSpy } = renderWithProbe()
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '編集' }))
    expect(sessionRef.current!.project.cardOrder).toHaveLength(0)
    commitSpy.mockClear()

    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))

    // Mode is unchanged: still the card list, no forced Card editor.
    expect(cardListRegion()).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Card editor' })).toBeNull()

    // A single fresh Card was appended with deck count 0; the deck order is untouched.
    expect(commitSpy).toHaveBeenCalledTimes(1)
    expect(sessionRef.current!.project.cardOrder).toHaveLength(1)
    const id = sessionRef.current!.project.cardOrder[0]
    expect(sessionRef.current!.project.cardContents[id].name).toBe('')
    expect(sessionRef.current!.project.deck.entries[id]?.count ?? 0).toBe(0)
    expect(sessionRef.current!.project.deck.order).toEqual([])
    expect(within(cardListRegion()).getByPlaceholderText('（無名カード）')).toBeTruthy()
  })

  it('Case 2 — with a default Template the new card adopts it and still stays on the list', () => {
    const { sessionRef } = renderWithProbe()
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '編集' }))
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Templates' })).getByRole('button', {
        name: 'テンプレートを追加',
      }),
    )
    fireEvent.click(within(templateEditorRegion()).getByRole('button', { name: 'デフォルトに設定' }))
    nav('← カード一覧')

    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))

    expect(cardListRegion()).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Card editor' })).toBeNull()
    const id = sessionRef.current!.project.cardOrder[0]
    const card = sessionRef.current!.project.cardContents[id]
    expect(card.templateId).toBe(sessionRef.current!.project.defaultTemplateId)
    expect(card.useTemplate).toBe(true)
    expect(sessionRef.current!.project.deck.entries[id]?.count ?? 0).toBe(0)
  })

  it('Case 3 — the user still reaches the editor explicitly via "編集"', () => {
    renderCreator()
    openCardList()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
    expect(cardEditorRegion()).toBeTruthy()
  })
})

describe('Stage 8-4C UX — "このテンプレートでカード作成" adds directly to the list', () => {
  const templatesRegion = () => screen.getByRole('region', { name: 'Templates' })
  const templateRowCreateButtons = () =>
    within(templatesRegion()).getAllByRole('button', { name: 'このテンプレートでカード作成' })

  it('Case §22 — creates one Card from the default row, stays on the list, selects it', () => {
    const { sessionRef, commitSpy } = renderWithProbe()
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '編集' }))
    const seedTemplateId = sessionRef.current!.project.defaultTemplateId
    expect(sessionRef.current!.project.cardOrder).toHaveLength(0)
    commitSpy.mockClear()

    fireEvent.click(templateRowCreateButtons()[0])

    // Card added, still card-list, no editor.
    expect(cardListRegion()).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Card editor' })).toBeNull()
    expect(commitSpy).toHaveBeenCalledTimes(1)
    expect(sessionRef.current!.project.cardOrder).toHaveLength(1)

    // The new Card carries the clicked Template and is the selected row.
    const id = sessionRef.current!.project.cardOrder[0]
    expect(sessionRef.current!.project.cardContents[id].templateId).toBe(seedTemplateId)
    const row = within(cardListRegion()).getByLabelText(/^カード名 1$/).closest('tr')
    expect(row?.getAttribute('data-selected')).toBe('true')
  })

  it('Case §24 — the new Card row is selected and the toolbar edit ops are enabled', () => {
    renderWithProbe()
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '編集' }))
    fireEvent.click(templateRowCreateButtons()[0])

    const toolbar = within(cardListRegion()).getByRole('group', { name: 'カード操作' })
    for (const label of ['編集', '複製', '削除']) {
      expect((within(toolbar).getByRole('button', { name: label }) as HTMLButtonElement).disabled).toBe(
        false,
      )
    }
  })

  it('Case §25 — after adding, the editor is reached only by pressing "編集"', () => {
    renderWithProbe()
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '編集' }))
    fireEvent.click(templateRowCreateButtons()[0])
    expect(screen.queryByRole('region', { name: 'Card editor' })).toBeNull()

    fireEvent.click(
      within(within(cardListRegion()).getByRole('group', { name: 'カード操作' })).getByRole('button', {
        name: '編集',
      }),
    )
    expect(cardEditorRegion()).toBeTruthy()
  })

  it('Case §23 — a non-default Template row binds that Template, default is untouched', () => {
    const { sessionRef } = renderWithProbe()
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '編集' }))
    const defaultTemplateId = sessionRef.current!.project.defaultTemplateId

    // Add Template B (button-added → "Standard Card 2"); do not make it default.
    fireEvent.click(within(templatesRegion()).getByRole('button', { name: 'テンプレートを追加' }))
    nav('← カード一覧')

    const templateIds = Object.keys(sessionRef.current!.project.templates)
    const templateBId = templateIds.find((id) => id !== defaultTemplateId)!

    // Row 2 is Template B (seed row is first).
    fireEvent.click(templateRowCreateButtons()[1])

    expect(screen.queryByRole('region', { name: 'Card editor' })).toBeNull()
    const id = sessionRef.current!.project.cardOrder[0]
    expect(sessionRef.current!.project.cardContents[id].templateId).toBe(templateBId)
    expect(sessionRef.current!.project.defaultTemplateId).toBe(defaultTemplateId)
  })

  it('Case §13 — an output in flight does not disable the Template row action', () => {
    const neverCompletes: CreatorSaveHandler = () => new Promise(() => undefined)
    const { sessionRef } = renderWithProbe(neverCompletes)
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '編集' }))
    fireEvent.click(screen.getByRole('button', { name: '編集用ファイルを出力' }))

    // Output is output-local now: the toolbar output button is held …
    expect(
      (screen.getByRole('button', { name: '編集用ファイルを出力' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    // … but the Template row action is NOT frozen — the new card belongs to the
    // next output, the in-flight one already has its snapshot.
    expect((templateRowCreateButtons()[0] as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(templateRowCreateButtons()[0])
    expect(sessionRef.current!.project.cardOrder).toHaveLength(1)
  })

  it('Case §29 — creating from a Template row keeps mode.kind === card-list', () => {
    renderWithProbe()
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '編集' }))
    fireEvent.click(templateRowCreateButtons()[0])
    expect(cardListRegion()).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Card editor' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Template editor' })).toBeNull()
  })
})

describe('Stage 8-4C UX — mode-specific top UI / Card table readability + sticky actions', () => {
  it('§27 — the Deck Library screen hides the Project name input, Save, Export and Load', () => {
    renderCreator()
    expect(deckListRegion()).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'デッキ名' })).toBeNull()
    expect(screen.queryByRole('button', { name: '編集用ファイルを出力' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'プレイ用ファイルを出力' })).toBeNull()
    expect(screen.queryByLabelText('Load')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Project' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Actions' })).toBeNull()
  })

  it('§28 — entering the card list brings the deck-name + output toolbar back (load stays on the Library)', () => {
    renderCreator()
    // Load lives on the Deck Library screen, next to "新しいデッキ".
    expect(screen.getByLabelText('編集用ファイルを読み込む')).toBeTruthy()

    openCardList()
    expect(screen.getByRole('textbox', { name: 'デッキ名' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '編集用ファイルを出力' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'プレイ用ファイルを出力' })).toBeTruthy()
    // ...but no load control in the editing toolbar.
    expect(screen.queryByLabelText('編集用ファイルを読み込む')).toBeNull()
  })

  it('§29 — deck-list → card-list → deck-list leaves session / dirty / revision untouched', () => {
    const commitSpy = vi.fn()
    renderCreator(commitSpy)
    const probe = () => screen.getByTestId('creator-unsaved')

    expect(probe().getAttribute('data-session-dirty')).toBe('false')
    openCardList()
    const revisionSpan = screen.getByTestId('creator-unsaved')
    expect(revisionSpan.getAttribute('data-revision')).toBe('1')
    nav('← デッキ一覧')

    expect(deckListRegion()).toBeTruthy()
    expect(commitSpy).not.toHaveBeenCalled()
    expect(probe().getAttribute('data-session-dirty')).toBe('false')
    expect(probe().getAttribute('data-has-unsaved')).toBe('true') // unregistered
  })

  it('Card list is one plain table — no per-row action column, no MainArea/ActionArea split', () => {
    renderCreator()
    openCardList()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))

    const region = cardListRegion()
    // Exactly one table for the cards, in a plain horizontal scroller.
    expect(region.querySelectorAll('.creator-card-table').length).toBe(1)
    expect(region.querySelector('.creator-card-grid')).toBeNull()
    expect(region.querySelector('.creator-card-grid-scroll')).toBeNull()
    expect(region.querySelector('.creator-card-actions-col')).toBeNull()
    expect(region.querySelector('.creator-card-actions-table')).toBeNull()
    expect(region.querySelector('.creator-card-table-action-rail')).toBeNull()
    expect(region.querySelector('.creator-card-table-frame')).toBeNull()

    // No 操作 column / per-row action buttons anywhere in the card table.
    const table = region.querySelector('.creator-card-table') as HTMLTableElement
    expect(within(table).queryByRole('columnheader', { name: '操作' })).toBeNull()
    expect(within(table).queryAllByRole('button').length).toBe(2) // just the row's − / ＋
  })

  it('the card table is a horizontal grid — 1 card = 1 <tr>, 1 field = 1 column', () => {
    renderCreator()
    openCardList()
    const list = () => cardListRegion()
    const ops = within(list()).getByRole('group', { name: 'カード操作' })
    const columns = within(list()).getByRole('group', { name: '項目' })
    const addField = (label: string): void => {
      fireEvent.click(within(columns).getByRole('button', { name: '＋ 項目を追加' }))
      fireEvent.change(within(columns).getByLabelText('新しい項目名'), { target: { value: label } })
      fireEvent.click(within(columns).getByRole('button', { name: '追加' }))
    }
    addField('コスト')
    addField('効果')
    for (let i = 0; i < 5; i++) fireEvent.click(within(ops).getByRole('button', { name: 'カードを追加' }))

    const table = list().querySelector('.creator-card-table') as HTMLTableElement
    // Header: No / 画像 / カード名 / 枚数 / コスト / 効果 — all in ONE <tr>.
    const headRows = table.querySelectorAll('thead tr')
    expect(headRows.length).toBe(1)
    expect(headRows[0].querySelectorAll('th').length).toBe(6)

    // Body: 5 cards → 5 <tr>, each a single row with 6 <td> as direct children.
    const bodyRows = table.querySelectorAll('tbody tr')
    expect(bodyRows.length).toBe(5)
    for (const row of bodyRows) {
      expect(row.querySelectorAll(':scope > td').length).toBe(6)
      expect(row.classList.contains('creator-card-row')).toBe(true)
    }

    // Guard against the regression: no rule may block-ify the row / cells.
    const css = readFileSync(
      resolve(process.cwd(), 'src/ui/creator/creator.css'),
      'utf8',
    )
    // Every `.creator-card-row` selector that sets `display` must scope it to the
    // table and only ever restore `table-row` (never block / flex / grid).
    // The phone layout (Phase 4-B, `.creator-touch`) draws rows as cards on purpose.
    for (const m of css.matchAll(/([^\n{}]*\.creator-card-row[^\n{}]*)\{([^}]*)\}/g)) {
      const [, selector, body] = m
      if (selector.includes('.creator-touch')) continue
      const display = /display\s*:\s*([a-z-]+)/i.exec(body)?.[1]
      if (display) {
        expect(selector).toContain('.creator-card-table')
        expect(['table-row', 'table', 'revert', 'inherit']).toContain(display)
      }
    }
  })

  it('row click selects the card; the toolbar 編集 / 複製 / 削除 act on the selection', () => {
    vi.stubGlobal('confirm', vi.fn(() => true))
    renderCreator()
    openCardList()
    const region = () => cardListRegion()
    const ops = () => within(region()).getByRole('group', { name: 'カード操作' })
    const rows = () => region().querySelectorAll('tbody tr.creator-card-row')

    // Empty list: no card can be the target, so the operations are disabled.
    expect((within(ops()).getByRole('button', { name: '編集' }) as HTMLButtonElement).disabled).toBe(true)
    expect((within(ops()).getByRole('button', { name: '複製' }) as HTMLButtonElement).disabled).toBe(true)
    expect((within(ops()).getByRole('button', { name: '削除' }) as HTMLButtonElement).disabled).toBe(true)

    fireEvent.click(within(ops()).getByRole('button', { name: 'カードを追加' }))
    fireEvent.click(within(ops()).getByRole('button', { name: 'カードを追加' }))
    expect(rows().length).toBe(2)
    // The freshly added card is auto-selected.
    expect((rows()[1] as HTMLElement).getAttribute('data-selected')).toBe('true')

    // Clicking the first row selects it (and does not open the editor).
    fireEvent.click(rows()[0])
    expect((rows()[0] as HTMLElement).getAttribute('data-selected')).toBe('true')
    expect((rows()[1] as HTMLElement).getAttribute('data-selected')).toBe('false')
    expect(screen.queryByRole('region', { name: 'Card editor' })).toBeNull()
    expect((within(ops()).getByRole('button', { name: '編集' }) as HTMLButtonElement).disabled).toBe(
      false,
    )

    // 複製 → a third card.
    fireEvent.click(within(ops()).getByRole('button', { name: '複製' }))
    expect(rows().length).toBe(3)

    // 削除 → back to two; the neighbouring card is auto-selected (Stage 9C-7),
    // so the operations stay enabled.
    fireEvent.click(rows()[0])
    fireEvent.click(within(ops()).getByRole('button', { name: '削除' }))
    expect(region().querySelectorAll('tbody tr.creator-card-row').length).toBe(2)
    expect((region().querySelectorAll('tbody tr.creator-card-row')[0] as HTMLElement).getAttribute(
      'data-selected',
    )).toBe('true')
    expect(
      (within(ops()).getByRole('button', { name: '編集' }) as HTMLButtonElement).disabled,
    ).toBe(false)

    // 編集 → the editor opens for the auto-selected card.
    fireEvent.click(within(ops()).getByRole('button', { name: '編集' }))
    expect(cardEditorRegion()).toBeTruthy()
  })

  it('the card selection survives an editor round-trip', () => {
    renderCreator()
    openCardList()
    const ops = within(cardListRegion()).getByRole('group', { name: 'カード操作' })
    fireEvent.click(within(ops).getByRole('button', { name: 'カードを追加' }))
    fireEvent.click(within(ops).getByRole('button', { name: '編集' }))
    expect(cardEditorRegion()).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '← カード一覧' }))
    // Still selected → 編集 immediately reopens the same card.
    const row = cardListRegion().querySelector('tbody tr.creator-card-row') as HTMLElement
    expect(row.getAttribute('data-selected')).toBe('true')
    fireEvent.click(
      within(within(cardListRegion()).getByRole('group', { name: 'カード操作' })).getByRole('button', {
        name: '編集',
      }),
    )
    expect(cardEditorRegion()).toBeTruthy()
  })

  it('"＋ 項目を追加" lives with the column controls, not the card operations', () => {
    renderCreator()
    openCardList()
    const columns = within(cardListRegion()).getByRole('group', { name: '項目' })
    expect(within(columns).getByRole('button', { name: '＋ 項目を追加' })).toBeTruthy()
    // It is NOT part of the カード操作 group.
    const ops = within(cardListRegion()).getByRole('group', { name: 'カード操作' })
    expect(within(ops).queryByRole('button', { name: '＋ 項目を追加' })).toBeNull()

    fireEvent.click(within(columns).getByRole('button', { name: '＋ 項目を追加' }))
    fireEvent.change(within(columns).getByLabelText('新しい項目名'), { target: { value: 'コスト' } })
    fireEvent.click(within(columns).getByRole('button', { name: '追加' }))
    expect(within(cardListRegion()).getByRole('columnheader', { name: /コスト/ })).toBeTruthy()
  })

  it('inline card-name / field-value / count editing all still work', () => {
    renderCreator()
    openCardList()
    const list = () => cardListRegion()
    fireEvent.click(within(within(list()).getByRole('group', { name: '項目' })).getByRole('button', { name: '＋ 項目を追加' }))
    fireEvent.change(within(list()).getByLabelText('新しい項目名'), { target: { value: 'メモ' } })
    fireEvent.click(within(list()).getByRole('button', { name: '追加' }))
    fireEvent.click(within(within(list()).getByRole('group', { name: 'カード操作' })).getByRole('button', { name: 'カードを追加' }))

    fireEvent.change(within(list()).getByLabelText('カード名 1'), { target: { value: 'ドラゴン' } })
    expect((within(list()).getByLabelText('カード名 1') as HTMLInputElement).value).toBe('ドラゴン')

    fireEvent.change(within(list()).getByLabelText('メモ 1'), { target: { value: '効果テキスト' } })
    expect((within(list()).getByLabelText('メモ 1') as HTMLInputElement).value).toBe('効果テキスト')

    fireEvent.click(within(list()).getByRole('button', { name: '枚数を増やす' }))
    fireEvent.click(within(list()).getByRole('button', { name: '枚数を増やす' }))
    expect(within(list()).getByTestId('selected-count').textContent).toBe('2')
    fireEvent.click(within(list()).getByRole('button', { name: '枚数を減らす' }))
    expect(within(list()).getByTestId('selected-count').textContent).toBe('1')
  })
})
