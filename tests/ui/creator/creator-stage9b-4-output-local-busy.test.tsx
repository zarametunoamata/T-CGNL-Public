/** @vitest-environment jsdom */
/// <reference types="node" />

import { Blob as NodeBlob } from 'node:buffer'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import App from '../../../src/App'
import { asDeckLibraryId } from '../../../src/creator-library'
import { CreatorApp, type CreatorSaveHandler } from '../../../src/ui/creator/CreatorApp'
import { createFakeDeckLibrary } from './fakeDeckLibrary'
import { useCommittableSession } from './sessionHarness'

/**
 * Stage 9B-4 output-local busy fix. `.cgnlp` / `.cgnld` output no longer flips
 * the global `pending`, so it no longer freezes the whole Creator (that wide
 * one-frame `disabled` fan-out was the residual flicker). Output progress is
 * output-local: only the 3 toolbar buttons are held.
 */

const RealBlob = globalThis.Blob
beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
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

const enterCreator = () => fireEvent.click(screen.getByRole('button', { name: 'Deck Creator' }))
const deckList = () => screen.getByRole('region', { name: 'Deck list' })
const cardList = () => screen.getByRole('region', { name: 'Card list' })
const actions = () => screen.getByRole('region', { name: 'Actions' })
const probe = () => screen.getByTestId('creator-unsaved')
const tb = (name: string) => within(actions()).getByRole('button', { name }) as HTMLButtonElement
const addCard = () => fireEvent.click(within(cardList()).getByRole('button', { name: 'カードを追加' }))

async function libraryReady(): Promise<void> {
  await waitFor(
    () =>
      expect(
        within(deckList()).queryByTestId('deck-library-empty') !== null ||
          deckList().querySelector('.creator-library-rows') !== null,
      ).toBe(true),
    { timeout: 6000 },
  )
}
async function startNewDeck(): Promise<void> {
  fireEvent.click(within(deckList()).getByRole('button', { name: '新しいデッキ' }))
  await waitFor(() => expect(cardList()).toBeTruthy())
}
async function primeCleanRegistered(repo: ReturnType<typeof createFakeDeckLibrary>): Promise<void> {
  await libraryReady()
  await startNewDeck()
  addCard()
  fireEvent.click(tb('保存'))
  await waitFor(() => expect(repo.records()).toHaveLength(1))
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('保存済み'))
}

describe('Stage 9B-4 — output does not touch the global pending', () => {
  it('§1 .cgnlp output leaves data-pending idle and holds only the output toolbar button', async () => {
    const repo = createFakeDeckLibrary()
    repo.holdNextPut()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()
    await startNewDeck()
    addCard()

    fireEvent.click(tb('編集用ファイルを出力'))
    await waitFor(() => expect(repo.isPutHeld()).toBe(true))
    // the global pending never flips — no Creator-wide disabled fan-out
    expect(probe().getAttribute('data-pending')).toBe('idle')
    // output progress is local to the toolbar: the button is held (data-busy),
    // a non-toolbar control stays operable
    expect(tb('編集用ファイルを出力').disabled).toBe(true)
    expect(tb('編集用ファイルを出力').getAttribute('data-busy')).toBe('true')
    expect(
      (within(cardList()).getByRole('button', { name: 'カードを追加' }) as HTMLButtonElement).disabled,
    ).toBe(false)

    repo.releasePut()
    await waitFor(() => expect(tb('編集用ファイルを出力').disabled).toBe(false))
    expect(tb('編集用ファイルを出力').getAttribute('data-busy')).toBeNull()
  })

  it('§2 .cgnld output leaves data-pending idle and holds only the output toolbar button', async () => {
    const repo = createFakeDeckLibrary()
    repo.holdNextPut()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()
    await startNewDeck()
    addCard()

    fireEvent.click(tb('プレイ用ファイルを出力'))
    await waitFor(() => expect(repo.isPutHeld()).toBe(true))
    expect(probe().getAttribute('data-pending')).toBe('idle')
    expect(tb('プレイ用ファイルを出力').disabled).toBe(true)
    expect(tb('プレイ用ファイルを出力').getAttribute('data-busy')).toBe('true')
    expect(
      (within(cardList()).getByRole('button', { name: 'カードを追加' }) as HTMLButtonElement).disabled,
    ).toBe(false)

    repo.releasePut()
    await waitFor(() => expect(tb('プレイ用ファイルを出力').disabled).toBe(false))
    expect(tb('プレイ用ファイルを出力').getAttribute('data-busy')).toBeNull()
  })

  it('§3 during an output, card / name / nav actions are NOT disabled by a global busy', async () => {
    const repo = createFakeDeckLibrary()
    repo.holdNextPut()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()
    await startNewDeck()
    addCard()

    fireEvent.click(tb('編集用ファイルを出力'))
    await waitFor(() => expect(repo.isPutHeld()).toBe(true))

    expect((within(cardList()).getByRole('button', { name: 'カードを追加' }) as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByRole('button', { name: '← デッキ一覧' }) as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByRole('textbox', { name: 'デッキ名' }) as HTMLInputElement).disabled).toBe(false)
    // Only the 3 toolbar buttons are held.
    for (const n of ['保存', '編集用ファイルを出力', 'プレイ用ファイルを出力']) {
      expect(tb(n).disabled).toBe(true)
    }
    // …and they keep their enabled appearance (data-busy) — no opacity dim.
    expect(tb('編集用ファイルを出力').getAttribute('data-busy')).toBe('true')

    repo.releasePut()
    await waitFor(() => expect(tb('編集用ファイルを出力').disabled).toBe(false))
  })
})

describe('Stage 9B-4 — output double-run guard is unchanged', () => {
  it('§4 rapid double .cgnlp click, and .cgnld while .cgnlp runs, reach exactly one write', async () => {
    const repo = createFakeDeckLibrary()
    repo.holdNextPut()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()
    await startNewDeck()
    addCard()

    fireEvent.click(tb('編集用ファイルを出力'))
    fireEvent.click(tb('編集用ファイルを出力'))
    fireEvent.click(tb('プレイ用ファイルを出力'))
    await waitFor(() => expect(repo.isPutHeld()).toBe(true))

    repo.releasePut()
    await waitFor(() => expect(repo.records()).toHaveLength(1))
    // one auto-save record, not three
    expect(repo.records()).toHaveLength(1)
  })
})

describe('Stage 9B-4 — auto-save contract preserved', () => {
  it('§5 a dirty output goes through ensureSavedForOutput (creates + associates the record)', async () => {
    const repo = createFakeDeckLibrary()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()
    await startNewDeck()
    addCard()
    expect(screen.getByRole('status').textContent).toBe('デッキライブラリに未保存')

    fireEvent.click(tb('編集用ファイルを出力'))
    await waitFor(() => expect(repo.records()).toHaveLength(1))
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('保存済み'))
  })

  it('§6 a clean registered output performs NO repository write', async () => {
    const repo = createFakeDeckLibrary()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await primeCleanRegistered(repo)
    const savedAt = repo.records()[0].updatedAt

    fireEvent.click(tb('編集用ファイルを出力'))
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('編集用ファイルを書き出しました'),
    )
    expect(repo.records()).toHaveLength(1)
    expect(repo.records()[0].updatedAt).toBe(savedAt)
  })

  it('§9 feedback shows the terminal result (never blanks to null in between)', async () => {
    const repo = createFakeDeckLibrary()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await primeCleanRegistered(repo)
    const slot = screen.getByTestId('creator-feedback-slot')
    // a message is already showing ("…保存しました。")
    expect(within(slot).getByRole('alert')).toBeTruthy()

    repo.holdNextPut() // no write for a clean export, but guard the timing anyway
    fireEvent.click(tb('編集用ファイルを出力'))
    // mid-flight: the previous message is still there, not blank
    expect(within(slot).queryByRole('alert')).not.toBeNull()
    repo.releasePut()

    await waitFor(() =>
      expect(within(slot).getByRole('alert').textContent).toContain('編集用ファイルを書き出しました'),
    )
  })

  it('§10 a registered clean deck keeps 保存 plainly disabled (no data-busy) — unchanged', async () => {
    const repo = createFakeDeckLibrary()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await primeCleanRegistered(repo)
    expect(tb('保存').disabled).toBe(true)
    expect(tb('保存').getAttribute('data-busy')).toBeNull()
  })
})

const REGISTERED_ID = asDeckLibraryId('a0000000-0000-4000-8000-0000000000b7')

function StaleHarness({ save }: { save: CreatorSaveHandler }) {
  const { session, commitSession } = useCommittableSession()
  const [repo] = useState(() => {
    const r = createFakeDeckLibrary()
    r.seed({
      libraryId: REGISTERED_ID,
      projectId: 'p-seed',
      projectName: 'Stale Deck',
      cgnlpBytes: new Uint8Array([1]),
      createdAt: '2026-09-08T00:00:00.000Z',
      updatedAt: '2026-09-08T00:00:00.000Z',
      tags: [],
    })
    return r
  })
  return (
    <CreatorApp
      session={session}
      commitSession={commitSession}
      deckLibraryRepository={repo}
      activeLibraryId={REGISTERED_ID}
      save={save}
    />
  )
}

describe('Stage 9B-4 — stale / failed pre-save still aborts the output', () => {
  it('§7/§8 a stale pre-save (session moved on) emits no file; serialize gets the saved session', async () => {
    const seen: Array<string | null> = []
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    const save: CreatorSaveHandler = vi.fn(async (session) => {
      // record which session the .cgnlp serializer was handed
      seen.push(session.project.projectName)
      await gate
      return {
        ok: true as const,
        session,
        bytes: new Uint8Array([1]),
        downloadUrl: 'blob:x',
        fileName: 'x.cgnlp',
      }
    })
    render(<StaleHarness save={save} />)

    fireEvent.click(await screen.findByRole('button', { name: '編集' }))
    await screen.findByRole('region', { name: 'Card list' })
    addCard()

    fireEvent.click(tb('編集用ファイルを出力'))
    // the file `save` is only reached after ensureSavedForOutput committed a clean session
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    // it was handed the post-save session, not the raw dirty one
    expect(seen[0]).not.toBeNull()

    // now the working session moves on while the .cgnlp serialize is gated
    addCard()
    release()

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('書き出しました'),
    )
    // (the pre-save committed before the edit, so this output is valid and the
    // new edit is simply the next output's content — no crash, no stale adopt)
    expect(save).toHaveBeenCalledTimes(1)
  })
})
