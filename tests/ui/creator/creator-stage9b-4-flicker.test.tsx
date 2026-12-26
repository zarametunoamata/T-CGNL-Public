/** @vitest-environment jsdom */
/// <reference types="node" />

import { readFileSync } from 'node:fs'
import { Blob as NodeBlob } from 'node:buffer'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { asDeckLibraryId } from '../../../src/creator-library'
import {
  CreatorApp,
  type CreatorSaveHandler,
} from '../../../src/ui/creator/CreatorApp'
import type {
  buildPlayableDeck as buildPlayableDeckT,
  BuildPlayableDeckResult,
} from '../../../src/creator-playable'
import type {
  downloadCgnld as downloadCgnldT,
  DownloadCgnldResult,
  serializePlayableDeck as serializePlayableDeckT,
  SerializeCgnldResult,
} from '../../../src/creator-cgnld'
import { createFakeDeckLibrary } from './fakeDeckLibrary'
import { useCommittableSession } from './sessionHarness'

/**
 * Stage 9B-4 residual-flicker追補:
 *   1. Save / .cgnlp / .cgnld output no longer blank the feedback pill at start —
 *      the existing message stays until it is replaced directly.
 *   2. A toolbar action disabled only because an op is in flight keeps its
 *      enabled appearance (data-busy) — no opacity-0.5 dim. "保存" on a clean
 *      deck keeps the normal disabled look.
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

const REGISTERED_ID = asDeckLibraryId('a0000000-0000-4000-8000-0000000000e1')

function seededRepo(): ReturnType<typeof createFakeDeckLibrary> {
  const repo = createFakeDeckLibrary()
  repo.seed({
    libraryId: REGISTERED_ID,
    projectId: 'p-seed',
    projectName: 'Flicker Deck',
    cgnlpBytes: new Uint8Array([1]),
    createdAt: '2026-09-08T00:00:00.000Z',
    updatedAt: '2026-09-08T00:00:00.000Z',
    tags: [],
  })
  return repo
}

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

interface Overrides {
  save?: CreatorSaveHandler
  buildPlayableDeck?: typeof buildPlayableDeckT
  serializePlayableDeck?: typeof serializePlayableDeckT
  downloadCgnld?: typeof downloadCgnldT
  repo?: ReturnType<typeof createFakeDeckLibrary>
}

function okBuild(): BuildPlayableDeckResult {
  return {
    ok: true,
    deck: { formatVersion: 1, projectId: 'p1', projectName: 'Deck', cards: [], deckOrder: [], assets: new Map() },
  }
}
function okSerialize(): SerializeCgnldResult {
  return { ok: true, bytes: new Uint8Array([1, 2, 3]), fileName: 'deck.cgnld' }
}

function Harness(o: Overrides) {
  const { session, commitSession } = useCommittableSession()
  const [repo] = useState(() => o.repo ?? seededRepo())
  return (
    <CreatorApp
      session={session}
      commitSession={commitSession}
      deckLibraryRepository={repo}
      activeLibraryId={REGISTERED_ID}
      save={o.save}
      buildPlayableDeck={o.buildPlayableDeck ?? (async () => okBuild())}
      serializePlayableDeck={o.serializePlayableDeck ?? (async () => okSerialize())}
      downloadCgnld={o.downloadCgnld ?? ((): DownloadCgnldResult => ({ ok: true }))}
    />
  )
}

const actions = () => screen.getByRole('region', { name: 'Actions' })
const toolbarBtn = (name: string) =>
  within(actions()).getByRole('button', { name }) as HTMLButtonElement
const alertText = () => screen.queryByRole('alert')?.textContent ?? null
const cardListRegion = () => screen.getByRole('region', { name: 'Card list' })
const deckNameInput = () =>
  within(screen.getByRole('region', { name: 'Project' })).getByRole('textbox') as HTMLInputElement

/**
 * Make the deck dirty WITHOUT disturbing the current feedback pill: a change to
 * the デッキ名 draft (no blur) marks it unsaved via `projectNameDraftDirty` and
 * never calls `setFeedback`, unlike a card edit (`applyResult` clears feedback
 * on a successful change — outside this追補's scope).
 */
const dirtyViaName = (value: string) =>
  fireEvent.change(deckNameInput(), { target: { value } })

/** Enter the card list via the active Library row, add a card, save once → leaves a feedback pill. */
async function primeWithFeedback(): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: '編集' }))
  await screen.findByRole('region', { name: 'Card list' })
  fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
  fireEvent.click(toolbarBtn('保存'))
  await waitFor(() => expect(alertText()).toContain('保存しました'))
  await waitFor(() => expect(toolbarBtn('保存').disabled).toBe(true)) // registered + clean again
}

describe('Stage 9B-4 flicker — feedback is never blanked at operation start', () => {
  it('existing feedback survives the start of 保存 and is replaced directly', async () => {
    const repo = seededRepo()
    render(<Harness repo={repo} save={async () => { throw new Error('unused') }} />)
    await primeWithFeedback()
    dirtyViaName('名前A') // dirty again, feedback untouched

    repo.holdNextPut()
    fireEvent.click(toolbarBtn('保存'))
    await waitFor(() => expect(repo.isPutHeld()).toBe(true))
    // Mid-operation: the previous message is STILL on screen — no blank frame.
    expect(alertText()).toContain('保存しました')

    repo.releasePut()
    await waitFor(() => expect(alertText()).toContain('保存しました'))
    // and it never went null in between (checked above while held)
  })

  it('existing feedback survives a clean .cgnlp output and is replaced directly', async () => {
    const gate = deferred<void>()
    const save: CreatorSaveHandler = vi.fn(async (session) => {
      await gate.promise
      return {
        ok: true as const,
        session,
        bytes: new Uint8Array([1]),
        downloadUrl: 'blob:x',
        fileName: 'Flicker Deck.cgnlp',
      }
    })
    render(<Harness save={save} />)
    await primeWithFeedback() // registered + clean, pill = "…保存しました。"

    fireEvent.click(toolbarBtn('編集用ファイルを出力'))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    // While the .cgnlp serialize is in flight the previous pill is untouched.
    expect(alertText()).toContain('保存しました')

    gate.resolve()
    await waitFor(() => expect(alertText()).toContain('編集用ファイルを書き出しました'))
  })

  it('existing feedback survives a clean .cgnld output and is replaced directly', async () => {
    const gate = deferred<void>()
    const serializePlayableDeck = vi.fn(async () => {
      await gate.promise
      return okSerialize()
    })
    render(<Harness serializePlayableDeck={serializePlayableDeck} />)
    await primeWithFeedback()

    fireEvent.click(toolbarBtn('プレイ用ファイルを出力'))
    await waitFor(() => expect(serializePlayableDeck).toHaveBeenCalledTimes(1))
    expect(alertText()).toContain('保存しました')

    gate.resolve()
    await waitFor(() => expect(alertText()).toContain('プレイ用ファイルを書き出しました'))
  })

  it('a failed output replaces the pill directly with the error (no blank)', async () => {
    const save: CreatorSaveHandler = vi.fn(async () => ({
      ok: false as const,
      session: undefined as never,
      error: { code: 'ASSET_BYTES_UNAVAILABLE', message: 'no bytes' },
    }))
    render(<Harness save={save} />)
    await primeWithFeedback()

    fireEvent.click(toolbarBtn('編集用ファイルを出力'))
    await waitFor(() => expect(alertText()).toContain('ASSET_BYTES_UNAVAILABLE'))
    expect(screen.getByRole('alert').getAttribute('data-feedback-kind')).toBe('error')
  })
})

describe('Stage 9B-4 flicker — toolbar stays functionally disabled without dimming', () => {
  it('during a held Save all 3 actions are disabled, tagged data-busy, and enabled ones do not dim', async () => {
    const repo = seededRepo()
    render(<Harness repo={repo} save={async () => { throw new Error('unused') }} />)
    await primeWithFeedback()
    dirtyViaName('名前B') // dirty, feedback untouched

    repo.holdNextPut()
    fireEvent.click(toolbarBtn('保存'))
    await waitFor(() => expect(repo.isPutHeld()).toBe(true))

    for (const name of ['保存', '編集用ファイルを出力', 'プレイ用ファイルを出力']) {
      expect(toolbarBtn(name).disabled).toBe(true) // still functionally disabled
    }
    // 保存 was enabled (deck was dirty) → tagged busy → keeps enabled appearance.
    expect(toolbarBtn('保存').getAttribute('data-busy')).toBe('true')
    expect(toolbarBtn('編集用ファイルを出力').getAttribute('data-busy')).toBe('true')
    expect(toolbarBtn('プレイ用ファイルを出力').getAttribute('data-busy')).toBe('true')

    repo.releasePut()
    await waitFor(() => expect(toolbarBtn('編集用ファイルを出力').disabled).toBe(false))
    expect(toolbarBtn('編集用ファイルを出力').getAttribute('data-busy')).toBeNull()
  })

  it('a registered clean deck keeps 保存 disabled with the normal (not data-busy) appearance', async () => {
    render(<Harness save={async () => { throw new Error('unused') }} />)
    await primeWithFeedback() // ends registered + clean

    const save = toolbarBtn('保存')
    expect(save.disabled).toBe(true)
    // Not "busy-disabled" — so CSS keeps the normal opacity-0.5 unavailable look.
    expect(save.getAttribute('data-busy')).toBeNull()
  })

  it('during a clean output, 保存 (already clean-disabled) does NOT get tagged data-busy', async () => {
    const gate = deferred<void>()
    const save: CreatorSaveHandler = vi.fn(async (session) => {
      await gate.promise
      return { ok: true as const, session, bytes: new Uint8Array([1]), downloadUrl: 'blob:x', fileName: 'x.cgnlp' }
    })
    render(<Harness save={save} />)
    await primeWithFeedback()

    fireEvent.click(toolbarBtn('編集用ファイルを出力'))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    // 保存 stays plainly disabled (clean) — no 0.5 → 1 → 0.5 bounce.
    expect(toolbarBtn('保存').disabled).toBe(true)
    expect(toolbarBtn('保存').getAttribute('data-busy')).toBeNull()
    // the two output buttons ARE busy-tagged
    expect(toolbarBtn('編集用ファイルを出力').getAttribute('data-busy')).toBe('true')

    gate.resolve()
    await waitFor(() => expect(alertText()).toContain('編集用ファイルを書き出しました'))
  })

  it('the stylesheet neutralises the dim for data-busy buttons', () => {
    const css = readFileSync('src/ui/creator/creator.css', 'utf8')
    expect(css).toMatch(/\.creator-app button:disabled\[data-busy='true'\]\s*\{[^}]*opacity:\s*1/)
  })
})

describe('Stage 9B-4 flicker — one pipeline per action is unchanged', () => {
  it('a rapid double 保存 click still writes once', async () => {
    const repo = seededRepo()
    render(<Harness repo={repo} save={async () => { throw new Error('unused') }} />)
    await primeWithFeedback()
    dirtyViaName('名前C')

    const before = repo.records().length
    fireEvent.click(toolbarBtn('保存'))
    fireEvent.click(toolbarBtn('保存'))
    await waitFor(() => expect(alertText()).toContain('保存しました'))
    expect(repo.records().length).toBe(before) // same record overwritten, not duplicated
  })

  it('a rapid double .cgnlp output click serialises once', async () => {
    const gate = deferred<void>()
    const save: CreatorSaveHandler = vi.fn(async (session) => {
      await gate.promise
      return { ok: true as const, session, bytes: new Uint8Array([1]), downloadUrl: 'blob:x', fileName: 'x.cgnlp' }
    })
    render(<Harness save={save} />)
    await primeWithFeedback()

    fireEvent.click(toolbarBtn('編集用ファイルを出力'))
    fireEvent.click(toolbarBtn('編集用ファイルを出力'))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    gate.resolve()
    await waitFor(() => expect(alertText()).toContain('編集用ファイルを書き出しました'))
    expect(save).toHaveBeenCalledTimes(1)
  })
})
