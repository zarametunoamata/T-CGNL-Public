/** @vitest-environment jsdom */
/// <reference types="node" />

import { Blob as NodeBlob } from 'node:buffer'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import App from '../../src/App'
import { applyCreatorOperation, createCreatorProject, type CreatorRuntime } from '../../src/creator'
import { buildPlayableDeck, type PlayableCardRuntime } from '../../src/creator-playable'
import { serializePlayableDeck } from '../../src/creator-cgnld'
import { createCreatorAssetStore } from '../../src/ui/creator/assetStore'
import { readCgnldImageDimensions, type CgnldImageDecoder } from '../../src/import'
import { prepareMainImport } from '../../src/ui/mainImportCgnld'

beforeAll(() => {
  // jsdom ships no 2D canvas; only exercised here if a Creator card gets selected.
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
})

afterEach(() => {
  cleanup()
})

const PROJECT_ID = 'e1000000-0000-4000-8000-000000000001'
const CARD_A_ID = 'e1000000-0000-4000-8000-0000000000a0'
const CARD_B_ID = 'e1000000-0000-4000-8000-0000000000b0'

function runtime(...ids: string[]): Partial<CreatorRuntime> {
  let index = 0
  return {
    createUuid: () => {
      const id = ids[index]
      index += 1
      if (!id) throw new Error('UUID queue exhausted')
      return id
    },
    now: () => new Date('2026-09-05T00:00:00.000Z'),
  }
}

function fakePlayableRuntime(): Partial<PlayableCardRuntime> {
  const png = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x08, 0x08, 0x02, 0x00, 0x00, 0x00,
    1, 2, 3, 4,
  ])
  let nextAssetId = 0
  return {
    renderCard: async () => ({ ok: true, blob: new Blob([png.slice().buffer as ArrayBuffer], { type: 'image/png' }) }),
    createAssetId: () => `stage7-ui-asset-${(nextAssetId += 1)}`,
  }
}

/** jsdom has no createImageBitmap; the real Main decoder needs it, so this reads PNG headers instead. */
const headerDecoder: CgnldImageDecoder = async (bytes, mimeType) => {
  const dimensions = readCgnldImageDimensions(bytes, mimeType)
  if (!dimensions) throw new Error('fixture cannot decode')
  return dimensions
}

/** jsdom-safe Play-side prepare: reads PNG headers instead of `createImageBitmap`. */
function jsdomSafePrepare(file: Blob) {
  return prepareMainImport(file, { decodeImage: headerDecoder })
}

/**
 * jsdom's own `Blob` polyfill has no `.stream()`, which the real `@zip.js/zip.js`
 * writer (used unmodified by the real `serializePlayableDeck`) needs. Swapping
 * in Node's actual `Blob` only for the duration of building the fixture — never
 * touching production code — lets this test still build the `.cgnld` bytes
 * through the real Creator -> Stage 5.5 -> Stage 6 pipeline instead of a
 * hand-typed fixture, the same jsdom-environment-only substitution `headerDecoder`
 * already makes for `createImageBitmap`.
 */
async function withNodeBlob<T>(run: () => Promise<T>): Promise<T> {
  const jsdomBlob = globalThis.Blob
  globalThis.Blob = NodeBlob as unknown as typeof Blob
  try {
    return await run()
  } finally {
    globalThis.Blob = jsdomBlob
  }
}

/** Card A x2, Card B x1, deck order [A, B, A] — a real Creator -> Playable -> .cgnld pipeline. */
async function buildFixtureCgnldFile(): Promise<File> {
  let project = createCreatorProject({ creatorVersion: '0.7.0' }, runtime(PROJECT_ID))

  const addedA = applyCreatorOperation(project, { type: 'addCardContent' }, runtime(CARD_A_ID))
  if (!addedA.ok) throw new Error(addedA.error.code)
  project = addedA.state
  project = {
    ...project,
    cardContents: {
      ...project.cardContents,
      [CARD_A_ID]: { ...project.cardContents[CARD_A_ID as never], name: 'Card A' },
    },
  }

  const addedB = applyCreatorOperation(project, { type: 'addCardContent' }, runtime(CARD_B_ID))
  if (!addedB.ok) throw new Error(addedB.error.code)
  project = addedB.state
  project = {
    ...project,
    cardContents: {
      ...project.cardContents,
      [CARD_B_ID]: { ...project.cardContents[CARD_B_ID as never], name: 'Card B' },
    },
  }

  const countedA = applyCreatorOperation(project, {
    type: 'setDeckEntryCount',
    cardContentId: CARD_A_ID as never,
    count: 2,
  })
  if (!countedA.ok) throw new Error(countedA.error.code)
  project = countedA.state

  const countedB = applyCreatorOperation(project, {
    type: 'setDeckEntryCount',
    cardContentId: CARD_B_ID as never,
    count: 1,
  })
  if (!countedB.ok) throw new Error(countedB.error.code)
  project = countedB.state

  const reordered = applyCreatorOperation(project, {
    type: 'reorderDeck',
    cardContentIds: [CARD_A_ID, CARD_B_ID, CARD_A_ID] as never,
  })
  if (!reordered.ok) throw new Error(reordered.error.code)
  project = reordered.state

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

function importInput(): HTMLInputElement {
  return screen.getByLabelText('Import .cgnld') as HTMLInputElement
}

async function importFile(file: File): Promise<void> {
  fireEvent.change(importInput(), { target: { files: [file] } })
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Imported .cgnld'))
}

describe('Stage 7 — Main .cgnld Import UI wiring', () => {
  it('Case 14/16 — imports a Creator-built .cgnld through the existing Import UI onto a fresh Table', async () => {
    const file = await buildFixtureCgnldFile()
    render(<App initialSurface="developer" prepareCgnldImport={jsdomSafePrepare} />)
    expect(screen.getByTestId('deck-count').textContent).toBe('4 cards')

    await importFile(file)

    expect(screen.getByTestId('deck-count').textContent).toBe('3 cards')
  })

  it('Case 19 — an imported Deck behaves like any other Deck under existing Draw/Board operations', async () => {
    const file = await buildFixtureCgnldFile()
    render(<App initialSurface="developer" prepareCgnldImport={jsdomSafePrepare} />)
    await importFile(file)

    fireEvent.click(screen.getByRole('button', { name: 'Draw' }))
    expect(screen.getByTestId('deck-count').textContent).toBe('2 cards')
    expect(screen.getByText('Card A')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain('cardDrawn')

    const [boardCard] = screen.getAllByLabelText(/^Board card /)
    fireEvent.click(within(boardCard).getByRole('button', { name: 'Flip' }))
    expect(boardCard.getAttribute('data-face')).toBe('front')
  })

  it('Case 23 — an Empty Playable Deck imports successfully, then Draw is the existing EMPTY_DECK failure', async () => {
    const project = createCreatorProject({ creatorVersion: '0.7.0' }, runtime('e2000000-0000-4000-8000-000000000001'))
    const { bytes, fileName } = await withNodeBlob(async () => {
      const built = await buildPlayableDeck(project, createCreatorAssetStore(), fakePlayableRuntime())
      if (!built.ok) throw new Error(built.error.code)
      const serialized = await serializePlayableDeck(built.deck)
      if (!serialized.ok) throw new Error(serialized.error.code)
      return { bytes: serialized.bytes, fileName: serialized.fileName }
    })
    const file = new File([bytes.slice().buffer as ArrayBuffer], fileName, {
      type: 'application/octet-stream',
    })

    render(<App initialSurface="developer" prepareCgnldImport={jsdomSafePrepare} />)
    await importFile(file)
    expect(screen.getByTestId('deck-count').textContent).toBe('0 cards')

    fireEvent.click(screen.getByRole('button', { name: 'Draw' }))
    expect(screen.getByRole('status').textContent).toContain('EMPTY_DECK')
  })

  it('Case O — a Main Import failure leaves the Play Table State and status untouched', async () => {
    render(<App initialSurface="developer" prepareCgnldImport={jsdomSafePrepare} />)
    const statusBefore = screen.getByRole('status').textContent
    const garbage = new File([new Uint8Array([1, 2, 3]).buffer], 'broken.cgnld', {
      type: 'application/octet-stream',
    })

    fireEvent.change(importInput(), { target: { files: [garbage] } })
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('INVALID_ARCHIVE'))

    expect(screen.getByTestId('deck-count').textContent).toBe('4 cards')
    expect(screen.getByRole('status').textContent).toBe(statusBefore)
  })

  it('Case M/N — CreatorSession survives a Play -> Creator -> Play -> Import -> Creator round trip', async () => {
    const file = await buildFixtureCgnldFile()
    render(<App initialSurface="developer" prepareCgnldImport={jsdomSafePrepare} />)

    fireEvent.click(screen.getByRole('button', { name: 'Deck Creator' }))
    fireEvent.click(screen.getByRole('button', { name: '新しいデッキ' }))
    await screen.findByRole('region', { name: 'Card list' })
    fireEvent.click(screen.getByRole('button', { name: 'カードを追加' }))
    expect(screen.getByPlaceholderText('（無名カード）')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Core play table' }))
    await importFile(file)

    fireEvent.click(screen.getByRole('button', { name: 'Deck Creator' }))
    fireEvent.click(screen.getByRole('button', { name: '編集' }))
    expect(screen.getByPlaceholderText('（無名カード）')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Core play table' }))
    expect(screen.getByTestId('deck-count').textContent).toBe('3 cards')
  })
})
