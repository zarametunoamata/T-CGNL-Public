/** @vitest-environment jsdom */

import { Blob as NodeBlob } from 'node:buffer'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { CreatorRuntime } from '../../../src/creator'
import {
  CreatorApp,
  type CreatorSaveHandler,
} from '../../../src/ui/creator/CreatorApp'
import {
  applySessionOperation,
  confirmSessionProjectName,
  createCreatorSession,
  type CreatorImportResult,
  type CreatorSession,
} from '../../../src/ui/creator/creatorSession'
import type { BuildPlayableDeckResult } from '../../../src/creator-playable'
import { createFakeDeckLibrary } from './fakeDeckLibrary'
import { useCommittableSession } from './sessionHarness'

const RealBlob = globalThis.Blob
beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
  // An output pre-save (Stage 9B-4) runs the real `.cgnlp` serializer.
  globalThis.Blob = NodeBlob as unknown as typeof Blob
})
afterAll(() => {
  globalThis.Blob = RealBlob
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// A whole-session replacement with unsaved work opens the in-app 3-way dialog.
const REPLACEMENT_DIALOG_BODY = /未保存のデッキがあります/
const replacementDialog = () => screen.queryByRole('dialog')
const awaitReplacementDialog = () =>
  waitFor(() => expect(replacementDialog()).toBeTruthy())
async function dialogDiscard(): Promise<void> {
  await awaitReplacementDialog()
  fireEvent.click(screen.getByRole('button', { name: '保存しない' }))
}
async function dialogCancel(): Promise<void> {
  await awaitReplacementDialog()
  fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
}

const TEMPLATE_LEAVE_WARNING =
  'テンプレートに未適用の変更があります。\nこの画面を離れると変更は失われます。続けますか？'

function queueRuntime(): Partial<CreatorRuntime> {
  let index = 0
  return {
    createUuid: () => {
      const n = (index++).toString(16).padStart(12, '0')
      return `0c0c0c0c-0000-4000-8000-${n}`
    },
    now: () => new Date('2026-09-06T00:00:00.000Z'),
  }
}

interface Probe {
  current: CreatorSession | null
}

function ProbeHarness({
  probeRef,
  commitSpy,
  runtime,
  save,
  runImport,
  buildPlayableDeck,
  onExitToPlayTable,
}: {
  probeRef: Probe
  commitSpy: (expected: CreatorSession, next: CreatorSession) => void
  runtime: Partial<CreatorRuntime>
  save?: CreatorSaveHandler
  runImport?: (session: CreatorSession, source: Blob) => Promise<CreatorImportResult>
  buildPlayableDeck?: () => Promise<BuildPlayableDeckResult>
  onExitToPlayTable?: () => void
}) {
  const { session, commitSession } = useCommittableSession()
  const [repo] = useState(createFakeDeckLibrary)
  useEffect(() => {
    probeRef.current = session
  }, [session, probeRef])
  const commit = (expected: CreatorSession, next: CreatorSession): boolean => {
    commitSpy(expected, next)
    return commitSession(expected, next)
  }
  return (
    <CreatorApp
      session={session}
      commitSession={commit}
      deckLibraryRepository={repo}
      runtime={runtime}
      save={save}
      runImport={runImport}
      buildPlayableDeck={buildPlayableDeck as never}
      onExitToPlayTable={onExitToPlayTable}
    />
  )
}

function renderApp(
  opts: {
    save?: CreatorSaveHandler
    runImport?: (session: CreatorSession, source: Blob) => Promise<CreatorImportResult>
    buildPlayableDeck?: () => Promise<BuildPlayableDeckResult>
    onExitToPlayTable?: () => void
  } = {},
): { probeRef: Probe; commitSpy: ReturnType<typeof vi.fn> } {
  const probeRef: Probe = { current: null }
  const commitSpy = vi.fn()
  render(
    <ProbeHarness
      probeRef={probeRef}
      commitSpy={commitSpy}
      runtime={queueRuntime()}
      save={opts.save}
      runImport={opts.runImport}
      buildPlayableDeck={opts.buildPlayableDeck}
      onExitToPlayTable={opts.onExitToPlayTable}
    />,
  )
  return { probeRef, commitSpy }
}

// The view selector became a radiogroup in Stage 9B-5; back / edit links stay
// buttons. Resolve whichever role carries the name.
const nav = (name: string) =>
  fireEvent.click(screen.queryByRole('button', { name }) ?? screen.getByRole('radio', { name }))
const unsavedProbe = () => screen.getByTestId('creator-unsaved')
const templateEditorRegion = () => screen.getByRole('region', { name: 'Template editor' })
const cardListRegion = () => screen.getByRole('region', { name: 'Card list' })

function openCardList(): void {
  nav('編集')
}

/** Card list → New template → its editor. */
function newTemplateEditor(): void {
  openCardList()
  fireEvent.click(
    within(screen.getByRole('region', { name: 'Templates' })).getByRole('button', {
      name: 'テンプレートを追加',
    }),
  )
}

function editTemplateName(value: string): void {
  fireEvent.change(within(templateEditorRegion()).getByLabelText('テンプレート名'), {
    target: { value },
  })
}

/** A distinct valid session the fake import returns. */
function importedSession(): CreatorSession {
  let s = createCreatorSession(queueRuntime())
  const added = applySessionOperation(s, { type: 'addCardContent' })
  s = added.ok ? added.session : s
  const named = confirmSessionProjectName(s, 'Loaded Deck')
  s = named.ok ? named.session : s
  return Object.freeze({ ...s, dirty: false })
}

describe('Stage 8-4A — Template draft dirty (§43)', () => {
  it('Case 1 — editing a Template value before Apply marks the draft dirty', () => {
    renderApp()
    newTemplateEditor()
    expect(unsavedProbe().getAttribute('data-template-draft-dirty')).toBe('false')

    editTemplateName('My Layout')
    expect(unsavedProbe().getAttribute('data-template-draft-dirty')).toBe('true')
    expect(unsavedProbe().getAttribute('data-has-unsaved')).toBe('true')
  })

  it('Case 2 — restoring the value returns the draft to clean', () => {
    renderApp()
    newTemplateEditor()
    // A new Project already has the seeded "Standard Card", so the button-added
    // Template opens its editor named "Standard Card 2".
    editTemplateName('My Layout')
    expect(unsavedProbe().getAttribute('data-template-draft-dirty')).toBe('true')

    editTemplateName('Standard Card 2')
    expect(unsavedProbe().getAttribute('data-template-draft-dirty')).toBe('false')
  })

  it('Case 3 — Apply clears the draft dirty flag and leaves the session dirty', () => {
    renderApp()
    newTemplateEditor()
    editTemplateName('My Layout')

    fireEvent.click(
      within(templateEditorRegion()).getByRole('button', { name: 'テンプレートの変更を適用' }),
    )

    expect(unsavedProbe().getAttribute('data-template-draft-dirty')).toBe('false')
    expect(unsavedProbe().getAttribute('data-session-dirty')).toBe('true')
    expect(screen.getByRole('status').textContent).toBe('デッキライブラリに未保存')
  })

  it('Case 4 — cancelling the leave confirm keeps the editor and the draft', () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    renderApp()
    newTemplateEditor()
    editTemplateName('My Layout')

    nav('← カード一覧')

    expect(confirm).toHaveBeenCalledWith(TEMPLATE_LEAVE_WARNING)
    expect(templateEditorRegion()).toBeTruthy()
    expect((within(templateEditorRegion()).getByLabelText('テンプレート名') as HTMLInputElement).value).toBe(
      'My Layout',
    )
    expect(unsavedProbe().getAttribute('data-template-draft-dirty')).toBe('true')
  })

  it('Case 5 — confirming the leave discards the draft and changes mode', () => {
    const confirm = vi.fn(() => true)
    vi.stubGlobal('confirm', confirm)
    renderApp()
    newTemplateEditor()
    editTemplateName('My Layout')

    nav('← カード一覧')

    expect(confirm).toHaveBeenCalledWith(TEMPLATE_LEAVE_WARNING)
    expect(cardListRegion()).toBeTruthy()
    expect(unsavedProbe().getAttribute('data-template-draft-dirty')).toBe('false')
  })
})

describe('Stage 8-4A — .cgnlp Load whole-session replacement (§45, §46)', () => {
  function loadFile(): void {
    // The file picker now lives on the Deck Library screen — walk back there.
    for (const label of ['← カード一覧', '← デッキ一覧']) {
      const btn = screen.queryByRole('button', { name: label })
      if (btn && !(btn as HTMLButtonElement).disabled) fireEvent.click(btn)
    }
    fireEvent.change(screen.getByLabelText('編集用ファイルを読み込む'), {
      target: { files: [new File([new Uint8Array([1])], 'deck.cgnlp')] },
    })
  }

  it('an unregistered current project prompts before a Load, then replaces on "保存しない"', async () => {
    const runImport = vi.fn(async (): Promise<CreatorImportResult> => ({
      ok: true,
      session: importedSession(),
    }))
    const { commitSpy } = renderApp({ runImport })
    openCardList()

    loadFile()

    await awaitReplacementDialog()
    expect(within(replacementDialog()!).getByText(REPLACEMENT_DIALOG_BODY)).toBeTruthy()
    await dialogDiscard()

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('編集用ファイルを読み込みました'))
    expect(commitSpy).toHaveBeenCalledTimes(1)
    expect(cardListRegion()).toBeTruthy()
    expect((screen.getByRole('textbox', { name: 'デッキ名' }) as HTMLInputElement).value).toBe(
      'Loaded Deck',
    )
    expect(unsavedProbe().getAttribute('data-template-draft-dirty')).toBe('false')
  })

  it('a dirty project keeps its exact session when the Load dialog is cancelled', async () => {
    const runImport = vi.fn(async (): Promise<CreatorImportResult> => ({
      ok: true,
      session: importedSession(),
    }))
    const { probeRef, commitSpy } = renderApp({ runImport })
    openCardList()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    const dirty = probeRef.current
    expect(dirty?.dirty).toBe(true)
    commitSpy.mockClear()

    loadFile()

    await waitFor(() => expect(runImport).toHaveBeenCalledTimes(1))
    await dialogCancel()
    expect(commitSpy).not.toHaveBeenCalled()
    expect(probeRef.current).toBe(dirty)
    expect(probeRef.current?.project).toBe(dirty?.project)
    nav('編集') // the untouched deck is still there to reopen
    expect(within(cardListRegion()).getByPlaceholderText('（無名カード）')).toBeTruthy()
  })

  it('a dirty project is replaced once the Load dialog proceeds, and UI state resets', async () => {
    const loaded = importedSession()
    const runImport = vi.fn(async (): Promise<CreatorImportResult> => ({ ok: true, session: loaded }))
    const { probeRef, commitSpy } = renderApp({ runImport })
    openCardList()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    const dirty = probeRef.current
    commitSpy.mockClear()

    loadFile()
    await dialogDiscard()

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('編集用ファイルを読み込みました'))
    expect(commitSpy).toHaveBeenCalledWith(dirty, loaded)
    expect(probeRef.current).toBe(loaded)
    expect(cardListRegion()).toBeTruthy()
    expect((screen.getByRole('textbox', { name: 'デッキ名' }) as HTMLInputElement).value).toBe(
      'Loaded Deck',
    )
    expect(unsavedProbe().getAttribute('data-template-draft-dirty')).toBe('false')
  })

  it('an un-applied Template draft guards the way out before any Load can start', () => {
    const confirmFn = vi.fn(() => false) // decline the template-editor leave guard
    vi.stubGlobal('confirm', confirmFn)
    renderApp({ runImport: vi.fn() })
    newTemplateEditor()
    editTemplateName('Scratch')

    // The load picker only exists on the Deck Library screen; leaving the editor
    // with a dirty draft prompts first, and declining keeps you in the editor —
    // the file picker is never reached.
    fireEvent.click(screen.getByRole('button', { name: '← カード一覧' }))
    expect(confirmFn).toHaveBeenCalled()
    expect(templateEditorRegion()).toBeTruthy()
    expect(screen.queryByLabelText('編集用ファイルを読み込む')).toBeNull()
  })

  it('an import failure never touches the current session or asks to confirm', async () => {
    const confirm = vi.fn(() => true)
    vi.stubGlobal('confirm', confirm)
    const runImport = vi.fn(
      async (session: CreatorSession): Promise<CreatorImportResult> => ({
        ok: false,
        session,
        error: { code: 'MALFORMED_ARCHIVE', message: 'bad zip' },
      }),
    )
    const { probeRef, commitSpy } = renderApp({ runImport })
    openCardList()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    const before = probeRef.current
    commitSpy.mockClear()

    nav('← デッキ一覧')
    fireEvent.change(screen.getByLabelText('編集用ファイルを読み込む'), {
      target: { files: [new File([new Uint8Array([9])], 'broken.cgnlp')] },
    })

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('MALFORMED_ARCHIVE'),
    )
    expect(confirm).not.toHaveBeenCalled()
    expect(commitSpy).not.toHaveBeenCalled()
    expect(probeRef.current).toBe(before)
  })
})

describe('Stage 8-4A — Save / Export with an un-applied Template draft (§47)', () => {
  it('Save is blocked and reported until the draft is applied', async () => {
    const save = vi.fn<CreatorSaveHandler>(async (session) => ({
      ok: true,
      session: Object.freeze({ ...session, dirty: false }),
      bytes: new Uint8Array([1]),
      downloadUrl: 'blob:x',
      fileName: 'x.cgnlp',
    }))
    renderApp({ save })
    newTemplateEditor()
    editTemplateName('Scratch')

    fireEvent.click(screen.getByRole('button', { name: '編集用ファイルを出力' }))
    expect(save).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('未適用の変更があります')

    fireEvent.click(
      within(templateEditorRegion()).getByRole('button', { name: 'テンプレートの変更を適用' }),
    )
    // §26 — after Apply: session dirty, draft clean.
    expect(unsavedProbe().getAttribute('data-session-dirty')).toBe('true')
    expect(unsavedProbe().getAttribute('data-template-draft-dirty')).toBe('false')

    fireEvent.click(screen.getByRole('button', { name: '編集用ファイルを出力' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    // Stage 9B-4 — the output's pre-save registered + cleaned the deck.
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('保存済み'))
    expect(unsavedProbe().getAttribute('data-template-draft-dirty')).toBe('false')
  })

  it('Export .cgnld is blocked until the draft is applied', async () => {
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() })
    const build = vi.fn(async (): Promise<BuildPlayableDeckResult> => ({
      ok: true,
      deck: {
        formatVersion: 1,
        projectId: 'p1',
        projectName: 'Deck',
        cards: [],
        deckOrder: [],
        assets: new Map(),
      },
    }))
    renderApp({ buildPlayableDeck: build })
    newTemplateEditor()
    editTemplateName('Scratch')

    fireEvent.click(screen.getByRole('button', { name: 'プレイ用ファイルを出力' }))
    expect(build).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('未適用の変更があります')

    fireEvent.click(
      within(templateEditorRegion()).getByRole('button', { name: 'テンプレートの変更を適用' }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'プレイ用ファイルを出力' }))
    await waitFor(() => expect(build).toHaveBeenCalledTimes(1))
  })
})

describe('Stage 8-4A — navigation-only regression (§48)', () => {
  it('normal four-mode navigation never asks to confirm', () => {
    const confirm = vi.fn(() => true)
    vi.stubGlobal('confirm', confirm)
    renderApp()

    openCardList()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    nav('デッキを見る')
    nav('カード一覧')
    nav('← デッキ一覧')

    expect(confirm).not.toHaveBeenCalled()
  })
})

describe('Stage 8-4A Blocking — Core play table exit guards the Template draft', () => {
  const exitButton = () => screen.getByRole('button', { name: 'Core play table' })

  it('Case 1 — a clean Template draft exits without a confirmation', () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    const onExit = vi.fn()
    renderApp({ onExitToPlayTable: onExit })
    newTemplateEditor()

    fireEvent.click(exitButton())

    expect(confirm).not.toHaveBeenCalled()
    expect(onExit).toHaveBeenCalledTimes(1)
  })

  it('Case 2 — a dirty Template draft blocks exit on Cancel and keeps everything', () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    const onExit = vi.fn()
    const { probeRef } = renderApp({ onExitToPlayTable: onExit })
    newTemplateEditor()
    editTemplateName('My Layout')
    const dirtySession = probeRef.current

    fireEvent.click(exitButton())

    expect(confirm).toHaveBeenCalledWith(TEMPLATE_LEAVE_WARNING)
    expect(onExit).not.toHaveBeenCalled()
    expect(templateEditorRegion()).toBeTruthy()
    expect((within(templateEditorRegion()).getByLabelText('テンプレート名') as HTMLInputElement).value).toBe(
      'My Layout',
    )
    expect(unsavedProbe().getAttribute('data-template-draft-dirty')).toBe('true')
    expect(probeRef.current).toBe(dirtySession)
  })

  it('Case 3 — a dirty Template draft exits once the confirm is accepted', () => {
    const confirm = vi.fn(() => true)
    vi.stubGlobal('confirm', confirm)
    const onExit = vi.fn()
    renderApp({ onExitToPlayTable: onExit })
    newTemplateEditor()
    editTemplateName('My Layout')

    fireEvent.click(exitButton())

    expect(confirm).toHaveBeenCalledWith(TEMPLATE_LEAVE_WARNING)
    expect(onExit).toHaveBeenCalledTimes(1)
  })

  it('Case 4 — after Cancel the Template draft can still be edited', () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    const onExit = vi.fn()
    renderApp({ onExitToPlayTable: onExit })
    newTemplateEditor()
    editTemplateName('My Layout')
    fireEvent.click(exitButton())

    editTemplateName('My Layout v2')
    expect((within(templateEditorRegion()).getByLabelText('テンプレート名') as HTMLInputElement).value).toBe(
      'My Layout v2',
    )
    expect(unsavedProbe().getAttribute('data-template-draft-dirty')).toBe('true')

    fireEvent.click(
      within(templateEditorRegion()).getByRole('button', { name: 'テンプレートの変更を適用' }),
    )
    expect(unsavedProbe().getAttribute('data-template-draft-dirty')).toBe('false')
    expect(onExit).not.toHaveBeenCalled()
  })

  it('Case 5 — the in-Creator navigation guard still works alongside the exit guard', () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    const onExit = vi.fn()
    renderApp({ onExitToPlayTable: onExit })
    newTemplateEditor()
    editTemplateName('My Layout')

    // Cancel keeps the editor open (same TEMPLATE_LEAVE_WARNING, not the exit).
    nav('← カード一覧')
    expect(confirm).toHaveBeenCalledWith(TEMPLATE_LEAVE_WARNING)
    expect(templateEditorRegion()).toBeTruthy()
    expect(onExit).not.toHaveBeenCalled()

    // Accepting moves to the card list and drops the draft.
    confirm.mockReturnValue(true)
    nav('← カード一覧')
    expect(cardListRegion()).toBeTruthy()
    expect(unsavedProbe().getAttribute('data-template-draft-dirty')).toBe('false')
    expect(onExit).not.toHaveBeenCalled()
  })
})
