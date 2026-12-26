/** @vitest-environment jsdom */

import { Blob as NodeBlob } from 'node:buffer'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { buildPlayableDeck, BuildPlayableDeckResult } from '../../../src/creator-playable'
import type {
  downloadCgnld,
  DownloadCgnldResult,
  serializePlayableDeck,
  SerializeCgnldResult,
} from '../../../src/creator-cgnld'
import { asDeckLibraryId } from '../../../src/creator-library'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import { createFakeDeckLibrary } from './fakeDeckLibrary'
import { useCommittableSession } from './sessionHarness'

const RealBlob = globalThis.Blob
beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
  // The output pre-save runs the real `.cgnlp` serializer, which needs Blob.stream().
  globalThis.Blob = NodeBlob as unknown as typeof Blob
})
afterAll(() => {
  globalThis.Blob = RealBlob
})

/**
 * Stage 9B-4: an output first saves the deck to the Library. These tests are
 * about the export pipeline itself, so the harness starts on a registered,
 * clean deck — the "clean shortcut" then makes the pre-save a no-op and the
 * export mechanics below run untouched. The seeded record also lets a test that
 * dirties the deck auto-save successfully before it exports.
 */
const REGISTERED_ID = asDeckLibraryId('a0000000-0000-4000-8000-0000000000a1')

function seededRepo(): ReturnType<typeof createFakeDeckLibrary> {
  const repo = createFakeDeckLibrary()
  repo.seed({
    libraryId: REGISTERED_ID,
    projectId: 'p-seed',
    projectName: 'Deck',
    cgnlpBytes: new Uint8Array([1]),
    createdAt: '2026-09-06T00:00:00.000Z',
    updatedAt: '2026-09-06T00:00:00.000Z',
    tags: [],
  })
  return repo
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

interface Overrides {
  readonly buildPlayableDeck?: typeof buildPlayableDeck
  readonly serializePlayableDeck?: typeof serializePlayableDeck
  readonly downloadCgnld?: typeof downloadCgnld
}

function Harness(overrides: Overrides) {
  const { session, commitSession } = useCommittableSession()
  const [repo] = useState(seededRepo)
  return (
    <CreatorApp
      session={session}
      commitSession={commitSession}
      deckLibraryRepository={repo}
      activeLibraryId={REGISTERED_ID}
      buildPlayableDeck={overrides.buildPlayableDeck}
      serializePlayableDeck={overrides.serializePlayableDeck}
      downloadCgnld={overrides.downloadCgnld}
    />
  )
}

function LeaveHarness({ mounted, ...overrides }: Overrides & { mounted: boolean }) {
  const { session, commitSession } = useCommittableSession()
  const [repo] = useState(seededRepo)
  return mounted ? (
    <CreatorApp
      session={session}
      commitSession={commitSession}
      deckLibraryRepository={repo}
      activeLibraryId={REGISTERED_ID}
      buildPlayableDeck={overrides.buildPlayableDeck}
      serializePlayableDeck={overrides.serializePlayableDeck}
      downloadCgnld={overrides.downloadCgnld}
    />
  ) : (
    <div data-testid="play-stand-in">play table</div>
  )
}

function okBuild(): BuildPlayableDeckResult {
  return {
    ok: true,
    deck: {
      formatVersion: 1,
      projectId: 'p1',
      projectName: 'Deck',
      cards: [],
      deckOrder: [],
      assets: new Map(),
    },
  }
}

function okSerialize(): SerializeCgnldResult {
  return { ok: true, bytes: new Uint8Array([1, 2, 3]), fileName: 'deck.cgnld' }
}

/** Deck Library list is async now, so wait for the active row, then open the card list. */
async function enterCardList(): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: '編集' }))
  await screen.findByRole('region', { name: 'Card list' })
}

describe('CreatorApp — Export .cgnld', () => {
  it('shows an Export .cgnld button', async () => {
    render(<Harness />)
    await enterCardList()
    expect(screen.getByRole('button', { name: 'プレイ用ファイルを出力' })).toBeTruthy()
  })

  it('does not download when buildPlayableDeck fails', async () => {
    const build = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'INVALID_PROJECT' as const, message: 'bad deck' },
    }))
    const serialize = vi.fn(async () => okSerialize())
    const download = vi.fn((): DownloadCgnldResult => ({ ok: true }))
    render(<Harness buildPlayableDeck={build} serializePlayableDeck={serialize} downloadCgnld={download} />)
    await enterCardList()
    fireEvent.click(screen.getByRole('button', { name: 'プレイ用ファイルを出力' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('INVALID_PROJECT'))
    expect(serialize).not.toHaveBeenCalled()
    expect(download).not.toHaveBeenCalled()
  })

  it('a blank Card name in the built deck fails serialize, feedback shown, no download (Blocking 1)', async () => {
    const build = vi.fn(async () => ({
      ok: true as const,
      deck: {
        formatVersion: 1 as const,
        projectId: 'p1',
        projectName: 'Deck',
        cards: [{ cardContentId: 'card-a', name: '', imageAssetId: 'asset-a' }],
        deckOrder: ['card-a'],
        assets: new Map(),
      },
    }))
    // DI stand-in for the real serializer's blank-name gate — exercising the UI
    // wiring, not re-testing serializePlayableDeck's own validation here.
    const serialize = vi.fn<typeof serializePlayableDeck>(async (deck) =>
      deck.cards.some((card) => card.name.trim().length === 0)
        ? { ok: false, error: { code: 'INVALID_CARD_NAME', message: 'blank Card name' } }
        : okSerialize(),
    )
    const download = vi.fn<typeof downloadCgnld>((): DownloadCgnldResult => ({ ok: true }))
    render(<Harness buildPlayableDeck={build} serializePlayableDeck={serialize} downloadCgnld={download} />)
    await enterCardList()
    fireEvent.click(screen.getByRole('button', { name: 'プレイ用ファイルを出力' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('INVALID_CARD_NAME'))
    expect(download).not.toHaveBeenCalled()
  })

  it('does not download when serializePlayableDeck fails', async () => {
    const build = vi.fn(async () => okBuild())
    const serialize = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'ASSET_HASH_MISMATCH' as const, message: 'bad hash' },
    }))
    const download = vi.fn((): DownloadCgnldResult => ({ ok: true }))
    render(<Harness buildPlayableDeck={build} serializePlayableDeck={serialize} downloadCgnld={download} />)
    await enterCardList()
    fireEvent.click(screen.getByRole('button', { name: 'プレイ用ファイルを出力' }))
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('ASSET_HASH_MISMATCH'),
    )
    expect(download).not.toHaveBeenCalled()
  })

  it('reports a download failure without a success message', async () => {
    const build = vi.fn(async () => okBuild())
    const serialize = vi.fn(async () => okSerialize())
    const download = vi.fn(
      (): DownloadCgnldResult => ({
        ok: false,
        error: { code: 'DOWNLOAD_FAILED', message: 'no url' },
      }),
    )
    render(<Harness buildPlayableDeck={build} serializePlayableDeck={serialize} downloadCgnld={download} />)
    await enterCardList()
    fireEvent.click(screen.getByRole('button', { name: 'プレイ用ファイルを出力' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('DOWNLOAD_FAILED'))
  })

  it('downloads exactly once on success and shows success feedback', async () => {
    const build = vi.fn(async () => okBuild())
    const serialize = vi.fn(async () => okSerialize())
    const download = vi.fn((): DownloadCgnldResult => ({ ok: true }))
    render(<Harness buildPlayableDeck={build} serializePlayableDeck={serialize} downloadCgnld={download} />)
    await enterCardList()
    fireEvent.click(screen.getByRole('button', { name: 'プレイ用ファイルを出力' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('プレイ用ファイルを書き出しました'))
    expect(download).toHaveBeenCalledTimes(1)
    expect(download).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]), 'deck.cgnld')
  })

  it('ignores a second click while an export is in flight', async () => {
    const gate = deferred<BuildPlayableDeckResult>()
    const build = vi.fn(() => gate.promise)
    const serialize = vi.fn(async () => okSerialize())
    const download = vi.fn((): DownloadCgnldResult => ({ ok: true }))
    render(<Harness buildPlayableDeck={build} serializePlayableDeck={serialize} downloadCgnld={download} />)
    await enterCardList()
    const button = screen.getByRole('button', { name: 'プレイ用ファイルを出力' })
    fireEvent.click(button)
    fireEvent.click(button)
    // The pre-save step is async now, so `build` is reached a tick later — but
    // the second click is already refused by the in-flight guard.
    await waitFor(() => expect(build).toHaveBeenCalledTimes(1))

    gate.resolve(okBuild())
    await waitFor(() => expect(download).toHaveBeenCalledTimes(1))
  })

  it('does not change the CreatorSession on a successful export, and reuses the same project/assets snapshot', async () => {
    const build = vi.fn<typeof buildPlayableDeck>(async () => okBuild())
    const serialize = vi.fn(async () => okSerialize())
    const download = vi.fn((): DownloadCgnldResult => ({ ok: true }))
    render(<Harness buildPlayableDeck={build} serializePlayableDeck={serialize} downloadCgnld={download} />)
    await enterCardList()
    const statusBefore = screen.getByRole('status').textContent
    fireEvent.click(screen.getByRole('button', { name: 'プレイ用ファイルを出力' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('プレイ用ファイルを書き出しました'))
    expect(screen.getByRole('status').textContent).toBe(statusBefore)

    // Export a second time; since nothing else edited the session, the exact
    // same project/assets references are handed to buildPlayableDeck both
    // times — proof the export path never wrote anything back.
    fireEvent.click(screen.getByRole('button', { name: 'プレイ用ファイルを出力' }))
    await waitFor(() => expect(download).toHaveBeenCalledTimes(2))
    expect(build.mock.calls[0][0]).toBe(build.mock.calls[1][0])
    expect(build.mock.calls[0][1]).toBe(build.mock.calls[1][1])
  })

  it('CreatorSession survives leaving and re-entering the Creator view across an export', async () => {
    const build = vi.fn<typeof buildPlayableDeck>(async () => okBuild())
    const serialize = vi.fn<typeof serializePlayableDeck>(async () => okSerialize())
    const download = vi.fn<typeof downloadCgnld>((): DownloadCgnldResult => ({ ok: true }))
    const overrides: Overrides = { buildPlayableDeck: build, serializePlayableDeck: serialize, downloadCgnld: download }
    const view = render(<LeaveHarness mounted {...overrides} />)

    await enterCardList()
    fireEvent.click(screen.getByRole('button', { name: 'カードを追加' }))
    fireEvent.click(screen.getByRole('button', { name: 'プレイ用ファイルを出力' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('プレイ用ファイルを書き出しました'))

    view.rerender(<LeaveHarness mounted={false} {...overrides} />)
    expect(screen.getByTestId('play-stand-in')).toBeTruthy()
    view.rerender(<LeaveHarness mounted {...overrides} />)

    // The Card added before the first export is still there, and a second
    // export after re-entering still works against the same live session.
    await enterCardList()
    expect(
      within(screen.getByRole('region', { name: 'Card list' })).getByPlaceholderText('（無名カード）'),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'プレイ用ファイルを出力' }))
    await waitFor(() => expect(download).toHaveBeenCalledTimes(2))
  })
})
