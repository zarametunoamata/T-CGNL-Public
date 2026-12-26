/** @vitest-environment jsdom */
/// <reference types="node" />

import { Blob as NodeBlob } from 'node:buffer'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { asDeckLibraryId } from '../../../src/creator-library'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import { buildPlayableDeck } from '../../../src/creator-playable'
import type { PlayableDeckBuild } from '../../../src/creator-playable'
import type { SerializeCgnldResult } from '../../../src/creator-cgnld'
import { createFakeDeckLibrary } from './fakeDeckLibrary'
import { useCommittableSession } from './sessionHarness'

/**
 * Stage 9C-1 — "プレイ用ファイルを出力" on a deck whose Card has no name still
 * succeeds: the real `buildPlayableDeck` substitutes a `(n)` placeholder for the
 * `.cgnld` boundary. The Creator Card name / revision are never written.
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

const REGISTERED_ID = asDeckLibraryId('a0000000-0000-4000-8000-0000000009c1')

const actions = () => screen.getByRole('region', { name: 'Actions' })
const toolbarBtn = (name: string) => within(actions()).getByRole('button', { name }) as HTMLButtonElement
const cardList = () => screen.getByRole('region', { name: 'Card list' })
const alertText = () => screen.queryByRole('alert')?.textContent ?? null
const unsaved = () => screen.getByTestId('creator-unsaved')

/** A fake finished-PNG runtime so no real Canvas is needed for the real build. */
function fakeRenderRuntime() {
  const png = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x08, 0x08, 0x02, 0x00, 0x00, 0x00, 1, 2, 3, 4,
  ])
  return {
    renderCard: async () => ({
      ok: true as const,
      blob: new Blob([png.slice().buffer as ArrayBuffer], { type: 'image/png' }),
    }),
  }
}

function Harness({ onBuiltDeck }: { onBuiltDeck: (deck: PlayableDeckBuild) => void }) {
  const { session, commitSession } = useCommittableSession()
  const [repo] = useState(() => {
    const r = createFakeDeckLibrary()
    r.seed({
      libraryId: REGISTERED_ID,
      projectId: 'p-seed',
      projectName: '無名カードデッキ',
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
      buildPlayableDeck={(project, assets) =>
        buildPlayableDeck(project, assets, fakeRenderRuntime()).then((r) => {
          if (r.ok) onBuiltDeck(r.deck)
          return r
        })
      }
      serializePlayableDeck={async (deck: PlayableDeckBuild): Promise<SerializeCgnldResult> =>
        // stand in for the real serializer: it accepts the (non-blank) names
        deck.cards.some((c) => c.name.trim().length === 0)
          ? { ok: false, error: { code: 'INVALID_CARD_NAME', message: 'blank' } }
          : { ok: true, bytes: new Uint8Array([1, 2, 3]), fileName: 'deck.cgnld' }}
      downloadCgnld={() => ({ ok: true })}
    />
  )
}

describe('Stage 9C-1 — blank Card name .cgnld output', () => {
  it('Case A — an unnamed count-1 Card exports; playable name is "(1)"; Creator name stays blank', async () => {
    let builtDeck: PlayableDeckBuild | null = null
    render(<Harness onBuiltDeck={(d) => (builtDeck = d)} />)

    // open the active deck, add a card, give it one copy, and leave its name blank
    fireEvent.click(await screen.findByRole('button', { name: '編集' }))
    await screen.findByRole('region', { name: 'Card list' })
    fireEvent.click(within(cardList()).getByRole('button', { name: 'カードを追加' }))
    fireEvent.click(within(cardList()).getByRole('button', { name: '枚数を増やす' }))

    const nameCell = within(cardList()).getByLabelText('カード名 1') as HTMLInputElement
    expect(nameCell.value).toBe('')
    const revisionBefore = unsaved().getAttribute('data-revision')

    fireEvent.click(toolbarBtn('プレイ用ファイルを出力'))

    await waitFor(() =>
      expect(alertText()).toBe('プレイ用ファイルを書き出しました（deck.cgnld）'),
    )
    expect(builtDeck).not.toBeNull()
    expect(builtDeck!.cards[0]?.name).toBe('(1)')

    // the Creator Card itself was never renamed
    expect((within(cardList()).getByLabelText('カード名 1') as HTMLInputElement).value).toBe('')
    // the pre-save may bump revision once; the point is the Card name is intact.
    expect(unsaved().getAttribute('data-revision')).toBe(revisionBefore)
  })
})
