/** @vitest-environment jsdom */

import { Blob as NodeBlob } from 'node:buffer'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { asDeckLibraryId } from '../../../src/creator-library'
import { freezeCreatorProject } from '../../../src/creator/model'
import { createFakeDeckLibrary } from './fakeDeckLibrary'
import {
  CreatorApp,
  type CreatorImageRegisterHandler,
  type CreatorImportHandler,
  type CreatorSaveHandler,
} from '../../../src/ui/creator/CreatorApp'
import {
  applySessionOperation,
  createCreatorSession,
  setSessionCardName,
  type CreatorSession,
} from '../../../src/ui/creator/creatorSession'
import { useCommittableSession } from './sessionHarness'

const NOW = '2026-09-04T10:00:00.000Z'

const RealBlob = globalThis.Blob
beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
  // 編集用ファイルを出力 now saves to the Library first (real `.cgnlp` serializer).
  globalThis.Blob = NodeBlob as unknown as typeof Blob
})
afterAll(() => {
  globalThis.Blob = RealBlob
})

const REGISTERED_ID = asDeckLibraryId('a0000000-0000-4000-8000-0000000000c1')

/** A fake repo pre-seeded with the deck the harness starts registered against. */
function seededRepo(): ReturnType<typeof createFakeDeckLibrary> {
  const repo = createFakeDeckLibrary()
  repo.seed({
    libraryId: REGISTERED_ID,
    projectId: 'p-seed',
    projectName: 'CAS Deck',
    cgnlpBytes: new Uint8Array([1]),
    createdAt: '2026-09-04T00:00:00.000Z',
    updatedAt: '2026-09-04T00:00:00.000Z',
    tags: [],
  })
  return repo
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

interface Overrides {
  save?: CreatorSaveHandler
  runImport?: CreatorImportHandler
  registerImage?: CreatorImageRegisterHandler
  repo?: ReturnType<typeof createFakeDeckLibrary>
}

function LeaveHarness({
  mounted,
  save,
  runImport,
  registerImage,
  repo,
}: Overrides & { mounted: boolean }) {
  const { session, commitSession } = useCommittableSession()
  const [activeRepo] = useState(() => repo ?? seededRepo())
  return mounted ? (
    <CreatorApp
      session={session}
      commitSession={commitSession}
      deckLibraryRepository={activeRepo}
      activeLibraryId={REGISTERED_ID}
      save={save}
      runImport={runImport}
      registerImage={registerImage}
    />
  ) : (
    <div data-testid="play">play table</div>
  )
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

/** Reproduces a save that advances metadata and clears dirty on the passed session. */
function savedResult(session: CreatorSession) {
  const project = freezeCreatorProject({
    ...session.project,
    projectName: 'Saved Deck',
    updatedAt: NOW,
    revision: session.project.updatedAt === null ? session.project.revision : session.project.revision + 1,
  })
  return {
    ok: true as const,
    session: Object.freeze({ project, assets: session.assets, dirty: false }),
    bytes: new Uint8Array([1, 2, 3]),
    downloadUrl: 'blob:stale-save',
    fileName: 'Saved_Deck.cgnlp',
  }
}

/** A wholly different session, dirty:false, that a stale Import must not adopt. */
function buildImported(): CreatorSession {
  let s = createCreatorSession()
  const added = applySessionOperation(s, { type: 'addCardContent' })
  s = added.ok ? added.session : s
  const id = s.project.cardOrder[0]
  const named = setSessionCardName(s, id, 'Imported card')
  s = named.ok ? named.session : s
  return Object.freeze({ ...s, dirty: false })
}

async function openCardList(): Promise<void> {
  // The active Library row (async list) carries the only "編集" on the deck list.
  fireEvent.click(await screen.findByRole('button', { name: '編集' }))
  await screen.findByRole('region', { name: 'Card list' })
}

function editLastCard(): void {
  const rows = within(screen.getByRole('region', { name: 'Card list' })).getAllByRole('button', {
    name: '編集',
  })
  fireEvent.click(rows[rows.length - 1])
}

async function enterCreatorEdits(): Promise<void> {
  await openCardList()
  fireEvent.click(screen.getByRole('button', { name: 'カードを追加' }))
  editLastCard()
  fireEvent.change(screen.getByLabelText('カード名'), { target: { value: 'S1 card' } })
}

async function reenterAndAddS2(
  view: ReturnType<typeof render>,
  overrides: Overrides,
): Promise<void> {
  view.rerender(<LeaveHarness mounted={false} {...overrides} />)
  view.rerender(<LeaveHarness mounted {...overrides} />)
  await openCardList()
  fireEvent.click(screen.getByRole('button', { name: 'カードを追加' }))
  editLastCard()
  fireEvent.change(screen.getByLabelText('カード名'), { target: { value: 'S2 card' } })
  fireEvent.click(screen.getByRole('button', { name: '← カード一覧' }))
}

describe('Blocking 1 — stale async result cannot overwrite the current CreatorSession', () => {
  it('a stale output pre-save cannot clean a session that moved on (§44)', async () => {
    // 編集用ファイルを出力 now saves to the Library first. Hold that write, let the
    // session move on, then release it: the stale completion must NOT clean the
    // moved-on session, and the `.cgnlp` file `save` must never be reached.
    const repo = seededRepo()
    const save: CreatorSaveHandler = vi.fn(async (session) => savedResult(session))
    const overrides: Overrides = { save, repo }
    const view = render(<LeaveHarness mounted {...overrides} />)

    await enterCreatorEdits()
    repo.holdNextPut()
    fireEvent.click(screen.getByRole('button', { name: '編集用ファイルを出力' }))
    await waitFor(() => expect(repo.isPutHeld()).toBe(true))

    await reenterAndAddS2(view, overrides)
    expect(screen.getByTestId('creator-unsaved').getAttribute('data-session-dirty')).toBe('true')

    repo.releasePut()
    await waitFor(() => expect(repo.isPutHeld()).toBe(false))
    await Promise.resolve()

    expect(
      screen
        .getAllByDisplayValue(/S1 card|S2 card/)
        .map((n) => (n as HTMLInputElement).value)
        .sort(),
    ).toEqual(['S1 card', 'S2 card'])
    // The moved-on (S2) session is still dirty, and the file serializer never ran.
    expect(screen.getByTestId('creator-unsaved').getAttribute('data-session-dirty')).toBe('true')
    expect(save).not.toHaveBeenCalled()
  })

  it('discards a stale Import result after the session moved on', async () => {
    // Dirty session -> Load confirms; accept it so the stale-result CAS reject
    // (not the unsaved guard) is what protects the current session here.
    vi.stubGlobal('confirm', vi.fn(() => true))
    const gate = deferred<void>()
    const imported = buildImported()
    const runImport: CreatorImportHandler = vi.fn(async () => {
      await gate.promise
      return { ok: true as const, session: imported }
    })
    const overrides: Overrides = { runImport }
    const view = render(<LeaveHarness mounted {...overrides} />)

    await enterCreatorEdits()
    fireEvent.click(screen.getByRole('button', { name: '← カード一覧' }))
    fireEvent.click(screen.getByRole('button', { name: '← デッキ一覧' }))
    fireEvent.change(screen.getByLabelText('編集用ファイルを読み込む'), {
      target: { files: [new File([new Uint8Array([1])], 'x.cgnlp')] },
    })

    await reenterAndAddS2(view, overrides)

    gate.resolve()
    await waitFor(() => expect(runImport).toHaveBeenCalledTimes(1))
    await Promise.resolve()

    expect(screen.queryByDisplayValue('Imported card')).toBeNull()
    expect(screen.getByDisplayValue('S2 card')).toBeTruthy()
  })

  it('discards a stale Asset registration result after the session moved on', async () => {
    const gate = deferred<void>()
    const registerImage: CreatorImageRegisterHandler = vi.fn(async (session) => {
      await gate.promise
      const added = applySessionOperation(session, { type: 'addCardContent' })
      return added.ok ? { ok: true as const, session: added.session, changed: true } : added
    })
    const overrides: Overrides = { registerImage }
    const view = render(<LeaveHarness mounted {...overrides} />)

    await enterCreatorEdits()
    const region = screen.getByRole('region', { name: 'Card editor' })
    fireEvent.change(within(region).getByLabelText('画像'), {
      target: { files: [new File([new Uint8Array([1])], 'a.png', { type: 'image/png' })] },
    })

    await reenterAndAddS2(view, overrides)
    const cardCountBefore = screen.getAllByLabelText(/^カード名 /).length

    gate.resolve()
    await waitFor(() => expect(registerImage).toHaveBeenCalledTimes(1))
    await Promise.resolve()

    // The stale registration would have added a third card; it must not apply.
    expect(screen.getAllByLabelText(/^カード名 /).length).toBe(cardCountBefore)
  })

  it('編集用ファイルを出力 saves the deck to the Library, then downloads (§38)', async () => {
    const repo = seededRepo()
    const save: CreatorSaveHandler = vi.fn(async (session) => savedResult(session))
    render(<LeaveHarness mounted repo={repo} save={save} />)

    await enterCreatorEdits()
    expect(screen.getByTestId('creator-unsaved').getAttribute('data-session-dirty')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: '編集用ファイルを出力' }))

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('編集用ファイルを書き出しました'),
    )
    // The pre-save cleaned the working session and updated the one record.
    await waitFor(() =>
      expect(screen.getByTestId('creator-unsaved').getAttribute('data-session-dirty')).toBe('false'),
    )
    expect(repo.records()).toHaveLength(1)
  })
})
