/** @vitest-environment jsdom */

import { Blob as NodeBlob } from 'node:buffer'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { freezeCreatorProject } from '../../../src/creator/model'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import { createFakeDeckLibrary } from './fakeDeckLibrary'
import { useCommittableSession } from './sessionHarness'
import {
  applySessionOperation,
  confirmSessionProjectName,
  createCreatorSession,
  setSessionCardName,
  type CreatorImportResult,
  type CreatorSaveResult,
  type CreatorSession,
} from '../../../src/ui/creator/creatorSession'

const NOW = new Date('2026-09-04T10:00:00.000Z')

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

/** A distinct, valid "restored" session used by the fake import. */
function restoredSession(): CreatorSession {
  let session = createCreatorSession()
  const added = applySessionOperation(session, { type: 'addCardContent' })
  session = added.ok ? added.session : session
  const cardId = session.project.cardOrder[0]
  const named = setSessionCardName(session, cardId, 'Imported card')
  session = named.ok ? named.session : session
  const counted = applySessionOperation(session, {
    type: 'setDeckEntryCount',
    cardContentId: cardId,
    count: 2,
  })
  session = counted.ok ? counted.session : session
  const withName = confirmSessionProjectName(session, 'Imported Deck')
  session = withName.ok ? withName.session : session
  return Object.freeze({ ...session, dirty: false })
}

/** Reproduces serializeCgnlp's metadata advance without touching the real ZIP path. */
function fakeSaveOk(session: CreatorSession): CreatorSaveResult {
  const project = freezeCreatorProject({
    ...session.project,
    projectName: 'Saved Deck',
    updatedAt: NOW.toISOString(),
    revision:
      session.project.updatedAt === null
        ? session.project.revision
        : session.project.revision + 1,
    creatorVersion: '0.4.0',
  })
  return {
    ok: true,
    session: Object.freeze({ project, assets: session.assets, dirty: false }),
    bytes: new Uint8Array([1, 2, 3]),
    downloadUrl: 'blob:creator-save',
    fileName: 'Saved_Deck.cgnlp',
  }
}

interface Overrides {
  save?: (
    session: CreatorSession,
    options: { readonly requestedProjectName?: string | null },
  ) => Promise<CreatorSaveResult>
  runImport?: (session: CreatorSession, source: Blob) => Promise<CreatorImportResult>
}

function Harness({ mounted = true, save, runImport }: Overrides & { mounted?: boolean }) {
  const { session, commitSession } = useCommittableSession()
  // Unregistered workspace + a working repo: Stage 9B-4 output now saves first,
  // so the create-save must be able to succeed.
  const [repo] = useState(createFakeDeckLibrary)
  return mounted ? (
    <CreatorApp
      session={session}
      commitSession={commitSession}
      deckLibraryRepository={repo}
      save={save}
      runImport={runImport}
    />
  ) : (
    <div data-testid="play-stand-in">play table</div>
  )
}

const RealBlob = globalThis.Blob
beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
  // The output pre-save runs the real `.cgnlp` serializer, which needs Blob.stream().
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

function renderCreator(overrides: Overrides = {}): {
  leaveCreator: () => void
  reenterCreator: () => void
} {
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn(() => 'blob:creator-test'),
    revokeObjectURL: vi.fn(),
  })
  const view = render(<Harness mounted {...overrides} />)
  return {
    leaveCreator: () => view.rerender(<Harness mounted={false} {...overrides} />),
    reenterCreator: () => view.rerender(<Harness mounted {...overrides} />),
  }
}

function openCardList(): void {
  fireEvent.click(screen.getByRole('button', { name: '編集' }))
}

/** New card → appended to the card list; the list stays put. */
function addCardViaList(): void {
  openCardList()
  fireEvent.click(screen.getByRole('button', { name: 'カードを追加' }))
}

function cardListRegion(): HTMLElement {
  return screen.getByRole('region', { name: 'Card list' })
}

describe('CreatorApp — navigation and card editing', () => {
  it('starts on the deck list, opens the card list, and adds a card', () => {
    renderCreator()
    expect(screen.getByRole('region', { name: 'Deck list' })).toBeTruthy()
    // The Project/Save panel is hidden on the Deck Library screen; the unsaved
    // probe still reflects state.
    expect(screen.getByTestId('creator-unsaved').getAttribute('data-session-dirty')).toBe('false')

    fireEvent.click(screen.getByRole('button', { name: '編集' }))
    expect(screen.getByText('カードはまだありません。「カードを追加」で追加します。')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'カードを追加' }))
    // The new card is appended to the list; the editor is not forced open.
    expect(screen.queryByRole('region', { name: 'Card editor' })).toBeNull()
    expect(within(cardListRegion()).getByPlaceholderText('（無名カード）')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('デッキライブラリに未保存')
  })

  it('edits the selected card name, accepting an empty value', () => {
    renderCreator()
    openCardList()
    fireEvent.click(screen.getByRole('button', { name: 'カードを追加' }))
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
    const nameInput = screen.getByLabelText('カード名') as HTMLInputElement

    fireEvent.change(nameInput, { target: { value: 'Goblin' } })
    expect(nameInput.value).toBe('Goblin')

    fireEvent.click(screen.getByRole('button', { name: '← カード一覧' }))
    expect(within(cardListRegion()).getByDisplayValue('Goblin')).toBeTruthy()

    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
    fireEvent.change(screen.getByLabelText('カード名'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: '← カード一覧' }))
    expect(within(cardListRegion()).getByPlaceholderText('（無名カード）')).toBeTruthy()
  })

  it('increases and decreases deck copies from the card list with a floor of zero', () => {
    renderCreator()
    addCardViaList()
    const list = cardListRegion()
    const inc = within(list).getByRole('button', { name: '枚数を増やす' }) as HTMLButtonElement
    const dec = within(list).getByRole('button', { name: '枚数を減らす' }) as HTMLButtonElement

    expect(dec.disabled).toBe(true)
    fireEvent.click(inc)
    fireEvent.click(inc)
    expect(within(list).getByTestId('selected-count').textContent).toBe('2')

    fireEvent.click(dec)
    expect(within(list).getByTestId('selected-count').textContent).toBe('1')
    fireEvent.click(dec)
    expect(within(list).getByTestId('selected-count').textContent).toBe('0')
    expect((within(list).getByRole('button', { name: '枚数を減らす' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
  })

  it('confirms a trimmed project name and rejects a blank one', () => {
    renderCreator()
    fireEvent.click(screen.getByRole('button', { name: '編集' }))
    const nameInput = screen.getByLabelText('デッキ名') as HTMLInputElement

    fireEvent.change(nameInput, { target: { value: '  My Deck  ' } })
    fireEvent.blur(nameInput)
    expect(nameInput.value).toBe('My Deck')
    expect(screen.getByTestId('creator-unsaved').getAttribute('data-project-name')).toBe('My Deck')

    fireEvent.change(nameInput, { target: { value: '   ' } })
    fireEvent.blur(nameInput)
    expect(screen.getByRole('alert').textContent).toContain('デッキ名を入力してください')
    expect(screen.getByTestId('creator-unsaved').getAttribute('data-project-name')).toBe('My Deck')
  })
})

describe('CreatorApp — 編集用ファイルを出力 (auto-save, then .cgnlp download)', () => {
  it('saves an unregistered deck to the Library, then serialises + downloads (§41)', async () => {
    const save = vi.fn(async (session: CreatorSession) => fakeSaveOk(session))
    renderCreator({ save })
    openCardList()
    fireEvent.click(screen.getByRole('button', { name: 'カードを追加' }))
    expect(screen.getByTestId('creator-unsaved').getAttribute('data-session-dirty')).toBe('true')
    expect(screen.getByRole('status').textContent).toBe('デッキライブラリに未保存')

    fireEvent.click(screen.getByRole('button', { name: '編集用ファイルを出力' }))
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('編集用ファイルを書き出しました'),
    )
    expect(save).toHaveBeenCalledTimes(1)
    // The pre-save registered + cleaned the deck (§21): dirty gone, status 保存済み.
    await waitFor(() =>
      expect(screen.getByTestId('creator-unsaved').getAttribute('data-session-dirty')).toBe('false'),
    )
    expect(screen.getByRole('status').textContent).toBe('保存済み')
  })

  it('a failed .cgnlp serialize after a successful pre-save shows the error (§42 sibling)', async () => {
    const save = vi.fn(
      async (session: CreatorSession): Promise<CreatorSaveResult> => ({
        ok: false,
        session,
        error: { code: 'ASSET_BYTES_UNAVAILABLE', message: 'no bytes' },
      }),
    )
    renderCreator({ save })
    openCardList()
    fireEvent.click(screen.getByRole('button', { name: 'カードを追加' }))

    fireEvent.click(screen.getByRole('button', { name: '編集用ファイルを出力' }))
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('ASSET_BYTES_UNAVAILABLE'),
    )
    // The Library pre-save still succeeded, so the deck is registered + clean.
    expect(screen.getByRole('status').textContent).toBe('保存済み')
  })
})

describe('CreatorApp — import', () => {
  it('replaces the whole session on a valid import and lands on the card list', async () => {
    const runImport = vi.fn(
      async (): Promise<CreatorImportResult> => ({ ok: true, session: restoredSession() }),
    )
    renderCreator({ runImport })
    openCardList()
    fireEvent.click(screen.getByRole('button', { name: 'カードを追加' }))
    expect(screen.getByRole('status').textContent).toBe('デッキライブラリに未保存')

    // Reading a file in is a Deck Library action now.
    fireEvent.click(screen.getByRole('button', { name: '← デッキ一覧' }))
    // The current session is unsaved, so Load opens the 3-way dialog first.
    fireEvent.change(screen.getByLabelText('編集用ファイルを読み込む'), {
      target: { files: [new File([new Uint8Array([1])], 'deck.cgnlp')] },
    })
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    expect(within(screen.getByRole('dialog')).getByText(/未保存のデッキがあります/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '保存しない' }))

    await waitFor(() => expect(screen.getByTestId('creator-unsaved').getAttribute('data-project-name')).toBe('Imported Deck'))
    expect(screen.getByRole('status').textContent).toBe('デッキライブラリに未保存')
    expect(screen.getByRole('alert').textContent).toBe('編集用ファイルを読み込みました')
    expect(within(cardListRegion()).getByDisplayValue('Imported card')).toBeTruthy()
    expect(within(cardListRegion()).getByTestId('selected-count').textContent).toBe('2')
  })

  it('keeps the session unchanged on an invalid import', async () => {
    const runImport = vi.fn(
      async (session: CreatorSession): Promise<CreatorImportResult> => ({
        ok: false,
        session,
        error: { code: 'MALFORMED_ARCHIVE', message: 'bad zip' },
      }),
    )
    renderCreator({ runImport })
    openCardList()
    fireEvent.click(screen.getByRole('button', { name: 'カードを追加' }))
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
    fireEvent.change(screen.getByLabelText('カード名'), { target: { value: 'Keep me' } })

    fireEvent.click(screen.getByRole('button', { name: '← カード一覧' }))
    fireEvent.click(screen.getByRole('button', { name: '← デッキ一覧' }))
    fireEvent.change(screen.getByLabelText('編集用ファイルを読み込む'), {
      target: { files: [new File([new Uint8Array([1, 2, 3, 4])], 'broken.cgnlp')] },
    })

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('MALFORMED_ARCHIVE'),
    )
    // The current session is untouched: its card name and unsaved state survive.
    fireEvent.click(screen.getByRole('button', { name: '編集' }))
    expect(within(cardListRegion()).getByDisplayValue('Keep me')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('デッキライブラリに未保存')
  })
})

describe('CreatorApp — async double-operation guards', () => {
  it('ignores a second Save click while the first is in flight', async () => {
    const gate = deferred<void>()
    const save = vi.fn(async (session: CreatorSession) => {
      await gate.promise
      return fakeSaveOk(session)
    })
    renderCreator({ save })
    openCardList()
    fireEvent.click(screen.getByRole('button', { name: 'カードを追加' }))

    fireEvent.click(screen.getByRole('button', { name: '編集用ファイルを出力' }))
    fireEvent.click(screen.getByRole('button', { name: '編集用ファイルを出力' }))
    // The pre-save is async now; the second click is refused by the in-flight
    // guard, so the file serializer is still only ever reached once.
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))

    gate.resolve()
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('編集用ファイルを書き出しました'))
  })

  it('an output in flight disables only the 3 toolbar actions, not navigation / card editing', async () => {
    const gate = deferred<void>()
    const save = vi.fn(async (session: CreatorSession) => {
      await gate.promise
      return fakeSaveOk(session)
    })
    renderCreator({ save })
    openCardList()
    fireEvent.click(screen.getByRole('button', { name: 'カードを追加' }))

    fireEvent.click(screen.getByRole('button', { name: '編集用ファイルを出力' }))
    // The 3 toolbar actions are held (double-run guard) …
    expect(
      (screen.getByRole('button', { name: '編集用ファイルを出力' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(
      (screen.getByRole('button', { name: 'プレイ用ファイルを出力' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true)
    // … but the output is serialised from a snapshot, so the rest of the Creator
    // stays live: navigation and card-add are NOT frozen (Stage 9B-4 fix).
    expect(
      (screen.getByRole('button', { name: '← デッキ一覧' }) as HTMLButtonElement).disabled,
    ).toBe(false)
    expect(
      (screen.getByRole('button', { name: 'カードを追加' }) as HTMLButtonElement).disabled,
    ).toBe(false)

    gate.resolve()
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('編集用ファイルを書き出しました'))
  })

  it('ignores a second Import while the first is in flight', async () => {
    const gate = deferred<void>()
    const runImport = vi.fn(async () => {
      await gate.promise
      return { ok: true as const, session: restoredSession() }
    })
    renderCreator({ runImport })

    const load = screen.getByLabelText('編集用ファイルを読み込む')
    fireEvent.change(load, { target: { files: [new File([new Uint8Array([1])], 'a.cgnlp')] } })
    fireEvent.change(load, { target: { files: [new File([new Uint8Array([2])], 'b.cgnlp')] } })
    expect(runImport).toHaveBeenCalledTimes(1)

    gate.resolve()
    // The (unsaved) current session prompts before the candidate is adopted.
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: '保存しない' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('編集用ファイルを読み込みました'))
  })
})

describe('CreatorApp — session survives leaving and re-entering the Creator view', () => {
  it('Case A — unsaved cards, names and counts are kept', () => {
    const view = renderCreator()
    openCardList()
    fireEvent.click(screen.getByRole('button', { name: 'カードを追加' }))
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
    fireEvent.change(screen.getByLabelText('カード名'), { target: { value: 'Goblin' } })
    fireEvent.click(screen.getByRole('button', { name: '← カード一覧' }))
    const list = cardListRegion()
    fireEvent.click(within(list).getByRole('button', { name: '枚数を増やす' }))
    fireEvent.click(within(list).getByRole('button', { name: '枚数を増やす' }))
    fireEvent.click(within(list).getByRole('button', { name: '枚数を増やす' }))
    expect(within(cardListRegion()).getByTestId('selected-count').textContent).toBe('3')
    expect(screen.getByRole('status').textContent).toBe('デッキライブラリに未保存')

    view.leaveCreator()
    expect(screen.getByTestId('play-stand-in')).toBeTruthy()
    expect(screen.queryByText('Goblin')).toBeNull()

    view.reenterCreator()
    fireEvent.click(screen.getByRole('button', { name: '編集' }))
    expect(within(cardListRegion()).getByDisplayValue('Goblin')).toBeTruthy()
    expect(within(cardListRegion()).getByTestId('selected-count').textContent).toBe('3')
    expect(screen.getByRole('status').textContent).toBe('デッキライブラリに未保存')
  })

  it('Case B — a confirmed project name is kept', () => {
    const view = renderCreator()
    openCardList()
    const nameInput = screen.getByLabelText('デッキ名') as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: 'Persisted Deck' } })
    fireEvent.blur(nameInput)
    expect(screen.getByTestId('creator-unsaved').getAttribute('data-project-name')).toBe('Persisted Deck')

    view.leaveCreator()
    view.reenterCreator()
    openCardList()

    expect((screen.getByLabelText('デッキ名') as HTMLInputElement).value).toBe('Persisted Deck')
    expect(screen.getByTestId('creator-unsaved').getAttribute('data-project-name')).toBe('Persisted Deck')
  })

  it('Case C — 編集用ファイルを出力 auto-saves, and the session still survives a round-trip', async () => {
    const view = renderCreator({ save: (session) => Promise.resolve(fakeSaveOk(session)) })
    openCardList()
    fireEvent.click(screen.getByRole('button', { name: 'カードを追加' }))
    fireEvent.click(screen.getByRole('button', { name: '編集用ファイルを出力' }))
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('編集用ファイルを書き出しました'),
    )
    const meta = screen.getByTestId('creator-unsaved')
    // The pre-save advanced metadata and cleaned the session.
    await waitFor(() => expect(meta.getAttribute('data-session-dirty')).toBe('false'))
    expect(meta.getAttribute('data-updated-at')).not.toBe('')

    view.leaveCreator()
    view.reenterCreator()
    openCardList()

    // The card added before the export is still there, and the session is still clean.
    expect(within(cardListRegion()).getByPlaceholderText('（無名カード）')).toBeTruthy()
    expect(screen.getByTestId('creator-unsaved').getAttribute('data-session-dirty')).toBe('false')
  })

  it('Case D — an imported project and Asset store are kept', async () => {
    const view = renderCreator({
      runImport: () => Promise.resolve({ ok: true, session: restoredSession() }),
    })
    fireEvent.change(screen.getByLabelText('編集用ファイルを読み込む'), {
      target: { files: [new File([new Uint8Array([1])], 'deck.cgnlp')] },
    })
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: '保存しない' }))
    await waitFor(() => expect(screen.getByTestId('creator-unsaved').getAttribute('data-project-name')).toBe('Imported Deck'))

    view.leaveCreator()
    view.reenterCreator()

    fireEvent.click(screen.getByRole('button', { name: '編集' }))
    expect(screen.getByTestId('creator-unsaved').getAttribute('data-project-name')).toBe('Imported Deck')
    expect(within(cardListRegion()).getByDisplayValue('Imported card')).toBeTruthy()
    expect(within(cardListRegion()).getByTestId('selected-count').textContent).toBe('2')
    expect(screen.getByRole('status').textContent).toBe('デッキライブラリに未保存')
  })
})
