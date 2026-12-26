/** @vitest-environment jsdom */
/// <reference types="node" />

import { Blob as NodeBlob } from 'node:buffer'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import App from '../../src/App'
import { applyCreatorOperation, createCreatorProject, type CreatorRuntime } from '../../src/creator'
import { buildPlayableDeck, type PlayableCardRuntime } from '../../src/creator-playable'
import { serializePlayableDeck } from '../../src/creator-cgnld'
import { createCreatorAssetStore } from '../../src/ui/creator/assetStore'
import { readCgnldImageDimensions, type CgnldImageDecoder } from '../../src/import'
import { prepareMainImport, type MainPrepareOutcome } from '../../src/ui/mainImportCgnld'

/**
 * Stage 7 — Play-side `.cgnld` file picker: warning-free packages commit
 * straight away; packages with recoverable Asset warnings are held for a
 * Continue / Cancel confirmation and never auto-committed; hard failures are
 * shown and retryable; a stale prepare never overwrites a newer selection.
 */

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
  const createObjectURL = vi.fn(() => `blob:stage7-${Math.random().toString(16).slice(2)}`)
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL: vi.fn() })
})
afterEach(() => {
  cleanup()
})

const runtime = (...ids: string[]): Partial<CreatorRuntime> => {
  let i = 0
  return {
    createUuid: () => {
      const id = ids[i++]
      if (!id) throw new Error('UUID queue exhausted')
      return id
    },
    now: () => new Date('2026-09-10T00:00:00.000Z'),
  }
}

function fakePlayableRuntime(): Partial<PlayableCardRuntime> {
  const png = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x08, 0x08, 0x02, 0x00, 0x00, 0x00, 1, 2, 3, 4,
  ])
  let n = 0
  return {
    renderCard: async () => ({
      ok: true,
      blob: new Blob([png.slice().buffer as ArrayBuffer], { type: 'image/png' }),
    }),
    createAssetId: () => `s7wc-asset-${(n += 1)}`,
  }
}

const headerDecoder: CgnldImageDecoder = async (bytes, mimeType) => {
  const d = readCgnldImageDimensions(bytes, mimeType)
  if (!d) throw new Error('fixture cannot decode')
  return d
}
const throwingDecoder: CgnldImageDecoder = async () => {
  throw new Error('forced decode failure')
}

async function withNodeBlob<T>(run: () => Promise<T>): Promise<T> {
  const jsdomBlob = globalThis.Blob
  globalThis.Blob = NodeBlob as unknown as typeof Blob
  try {
    return await run()
  } finally {
    globalThis.Blob = jsdomBlob
  }
}

let fixtureSeq = 0
/** A real Creator → Playable → `.cgnld` file: `count` cards, each named `${prefix} N`, each with a rendered PNG. */
async function makeCgnldFile(prefix: string, count: number): Promise<File> {
  const batch = fixtureSeq++
  const id = (n: number) => `77770000-0000-4000-8000-${(batch * 100 + n).toString(16).padStart(12, '0')}`
  let project = createCreatorProject({ creatorVersion: '0.7.0' }, runtime(id(0)))
  for (let c = 1; c <= count; c += 1) {
    const cardId = id(c)
    const added = applyCreatorOperation(project, { type: 'addCardContent' }, runtime(cardId))
    if (!added.ok) throw new Error(added.error.code)
    project = {
      ...added.state,
      cardContents: {
        ...added.state.cardContents,
        [cardId]: { ...added.state.cardContents[cardId as never], name: `${prefix} ${c}` },
      },
    }
    const counted = applyCreatorOperation(project, {
      type: 'setDeckEntryCount',
      cardContentId: cardId as never,
      count: 1,
    })
    if (!counted.ok) throw new Error(counted.error.code)
    project = counted.state
  }

  const { bytes, fileName } = await withNodeBlob(async () => {
    const built = await buildPlayableDeck(project, createCreatorAssetStore(), fakePlayableRuntime())
    if (!built.ok) throw new Error(built.error.code)
    const serialized = await serializePlayableDeck(built.deck)
    if (!serialized.ok) throw new Error(serialized.error.code)
    return { bytes: serialized.bytes, fileName: serialized.fileName }
  })
  return new File([bytes.slice().buffer as ArrayBuffer], fileName, {
    type: 'application/octet-stream',
  })
}

const okPrepare = (file: Blob) => prepareMainImport(file, { decodeImage: headerDecoder })
const warnPrepare = (file: Blob) => prepareMainImport(file, { decodeImage: throwingDecoder })

const importInput = () => screen.getByLabelText('Import .cgnld') as HTMLInputElement
const deckCount = () => screen.getByTestId('deck-count').textContent
const feedback = () => screen.queryByRole('alert')?.textContent ?? ''
const confirmPanel = () => screen.queryByTestId('import-warning-confirm')
const select = (file: File) => fireEvent.change(importInput(), { target: { files: [file] } })

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => (resolve = r))
  return { promise, resolve }
}

// --- warning-free -----------------------------------------------------

describe('9-7 — warning-free import', () => {
  it('§1 §11 a clean .cgnld prepares, auto-commits, and seats the deck (front image on Draw)', async () => {
    const file = await makeCgnldFile('Clean', 3)
    render(<App initialSurface="developer" prepareCgnldImport={okPrepare} />)
    expect(deckCount()).toBe('4 cards') // demo deck

    select(file)
    await waitFor(() => expect(feedback()).toContain('Imported .cgnld'))
    expect(deckCount()).toBe('3 cards')
    expect(confirmPanel()).toBeNull() // no confirmation for a clean package

    fireEvent.click(screen.getByRole('button', { name: 'Draw' }))
    fireEvent.click(screen.getByRole('button', { name: 'Flip' }))
    expect(await screen.findByRole('img', { name: 'Clean 1' })).toBeTruthy()
  })

  it('§13 an imported face-down card shows no front image', async () => {
    const file = await makeCgnldFile('Face', 2)
    render(<App initialSurface="developer" prepareCgnldImport={okPrepare} />)
    select(file)
    await waitFor(() => expect(deckCount()).toBe('2 cards'))

    fireEvent.click(screen.getByRole('button', { name: 'Draw' }))
    const [boardCard] = screen.getAllByLabelText(/^Board card /)
    expect(boardCard.getAttribute('data-face')).toBe('back')
    expect(screen.queryByRole('img', { name: 'Face 1' })).toBeNull()
    expect(within(boardCard).getByText('Face 1')).toBeTruthy() // name fallback
  })
})

// --- warning confirmation -------------------------------------------

describe('9-7 — warning confirmation', () => {
  it('§2 §3 §7-no-commit a .cgnld with recoverable warnings is NOT auto-committed and lists them', async () => {
    const file = await makeCgnldFile('Warn', 2)
    render(<App initialSurface="developer" prepareCgnldImport={warnPrepare} />)

    select(file)
    await waitFor(() => expect(confirmPanel()).not.toBeNull())
    // Nothing committed yet — the demo deck is still seated.
    expect(deckCount()).toBe('4 cards')
    expect(feedback()).not.toContain('Imported .cgnld')

    const panel = confirmPanel() as HTMLElement
    expect(within(panel).getByTestId('import-warning-count').textContent).toContain('警告 2 件')
    expect(within(panel).getAllByTestId('import-warning-code').map((n) => n.textContent)).toEqual([
      'ASSET_DECODE_FAILED',
      'ASSET_DECODE_FAILED',
    ])
    expect(within(panel).getAllByTestId('import-warning-asset').length).toBe(2)
    expect(
      within(panel).getAllByText('画像を読み込めませんでした。この画像は使用されません。').length,
    ).toBe(2)
    expect(within(panel).getByRole('button', { name: 'このまま続行' })).toBeTruthy()
    expect(within(panel).getByRole('button', { name: 'キャンセル' })).toBeTruthy()
  })

  it('§4 §12 Continue commits the same prepared candidate; the unusable image falls back to the name', async () => {
    const file = await makeCgnldFile('Cont', 1)
    render(<App initialSurface="developer" prepareCgnldImport={warnPrepare} />)
    select(file)
    await waitFor(() => expect(confirmPanel()).not.toBeNull())

    fireEvent.click(within(confirmPanel() as HTMLElement).getByRole('button', { name: 'このまま続行' }))
    await waitFor(() => expect(feedback()).toContain('Imported .cgnld'))
    expect(deckCount()).toBe('1 cards')
    expect(confirmPanel()).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Draw' }))
    fireEvent.click(screen.getByRole('button', { name: 'Flip' }))
    // The warned asset is excluded from the runtime registry → name fallback, no <img>.
    expect(screen.queryByRole('img', { name: 'Cont 1' })).toBeNull()
    const [boardCard] = screen.getAllByLabelText(/^Board card /)
    expect(within(boardCard).getByText('Cont 1')).toBeTruthy()
  })

  it('§5 §11-unchanged Cancel commits nothing and leaves the Table exactly as it was', async () => {
    const file = await makeCgnldFile('Cxl', 2)
    render(<App initialSurface="developer" prepareCgnldImport={warnPrepare} />)
    const statusBefore = screen.getByRole('status').textContent
    select(file)
    await waitFor(() => expect(confirmPanel()).not.toBeNull())

    fireEvent.click(within(confirmPanel() as HTMLElement).getByRole('button', { name: 'キャンセル' }))
    expect(confirmPanel()).toBeNull()
    expect(deckCount()).toBe('4 cards')
    expect(screen.getByRole('status').textContent).toBe(statusBefore)
    expect(screen.queryByRole('alert')).toBeNull()
    // A fresh selection still works after cancelling.
    select(await makeCgnldFile('After', 3))
    await waitFor(() => expect(confirmPanel()).not.toBeNull())
  })

  it('§10 a double "このまま続行" commits exactly once', async () => {
    const file = await makeCgnldFile('Dbl', 5)
    render(<App initialSurface="developer" prepareCgnldImport={warnPrepare} />)
    select(file)
    await waitFor(() => expect(confirmPanel()).not.toBeNull())

    const button = within(confirmPanel() as HTMLElement).getByRole('button', { name: 'このまま続行' })
    // Two synchronous clicks before React re-renders the panel away — mirrors a
    // real double click. The second must not re-commit (the candidate is
    // single-use) or replace the success feedback with an error.
    button.click()
    button.click()
    await waitFor(() => expect(feedback()).toContain('Imported .cgnld'))
    expect(deckCount()).toBe('5 cards') // seated once, not doubled or errored
    expect(feedback()).toBe('Imported .cgnld')
  })
})

// --- hard failure -------------------------------------------------

describe('9-7 — hard failure', () => {
  it('§6 §14 a broken package shows an error, commits nothing, and never opens the confirmation', async () => {
    render(<App initialSurface="developer" prepareCgnldImport={okPrepare} />)
    const statusBefore = screen.getByRole('status').textContent
    const garbage = new File([new Uint8Array([1, 2, 3]).buffer], 'broken.cgnld', {
      type: 'application/octet-stream',
    })

    select(garbage)
    await waitFor(() => expect(feedback()).toContain('INVALID_ARCHIVE'))
    expect(confirmPanel()).toBeNull()
    expect(deckCount()).toBe('4 cards')
    expect(screen.getByRole('status').textContent).toBe(statusBefore)
  })

  it('§7 §15 a valid file can be imported right after a hard failure', async () => {
    render(<App initialSurface="developer" prepareCgnldImport={okPrepare} />)
    select(new File([new Uint8Array([9, 9, 9]).buffer], 'broken.cgnld', { type: 'application/octet-stream' }))
    await waitFor(() => expect(feedback()).toContain('INVALID_ARCHIVE'))

    select(await makeCgnldFile('Recover', 2))
    await waitFor(() => expect(feedback()).toContain('Imported .cgnld'))
    expect(deckCount()).toBe('2 cards')
  })

  it('§8 selecting the same file twice runs the import both times', async () => {
    const file = await makeCgnldFile('Same', 3)
    const spy = vi.fn(okPrepare)
    render(<App initialSurface="developer" prepareCgnldImport={spy} />)

    select(file)
    await waitFor(() => expect(deckCount()).toBe('3 cards'))
    select(file) // exact same File object
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2))
    expect(deckCount()).toBe('3 cards')
  })
})

// --- async stale-result safety -----------------------------------

describe('9-7 — async safety', () => {
  it('§9 §17 a slow prepare A is dropped when file B is selected while it is pending', async () => {
    const fileA = await makeCgnldFile('Aaa', 7) // 7 cards if it ever committed
    const fileB = await makeCgnldFile('Bbb', 2)
    const gate = deferred()
    let calls = 0
    const prepare = async (file: Blob): Promise<MainPrepareOutcome> => {
      calls += 1
      if (calls === 1) await gate.promise // hold A
      return okPrepare(file)
    }
    render(<App initialSurface="developer" prepareCgnldImport={prepare} />)

    select(fileA) // #1 — pending at the gate
    await waitFor(() => expect(calls).toBe(1))

    select(fileB) // #2 — newer selection
    await waitFor(() => expect(deckCount()).toBe('2 cards')) // B seated
    expect(feedback()).toContain('Imported .cgnld')

    gate.resolve() // A finally resolves — stale generation
    await new Promise((r) => setTimeout(r, 30))
    expect(deckCount()).toBe('2 cards') // A did NOT overwrite B
  })

  it('§17 a warning confirmation is dropped when a newer file is selected, and cannot be continued', async () => {
    const fileA = await makeCgnldFile('WarnA', 4)
    const fileB = await makeCgnldFile('WarnB', 2)
    let calls = 0
    const prepare = (file: Blob) => {
      calls += 1
      return calls === 1 ? warnPrepare(file) : okPrepare(file)
    }
    render(<App initialSurface="developer" prepareCgnldImport={prepare} />)

    select(fileA)
    await waitFor(() => expect(confirmPanel()).not.toBeNull()) // A's warnings held

    select(fileB) // newer selection — clean, auto-commits
    await waitFor(() => expect(deckCount()).toBe('2 cards'))
    expect(confirmPanel()).toBeNull() // A's confirmation is gone
  })
})
