/** @vitest-environment jsdom */

import { readFileSync } from 'node:fs'
import { Blob as NodeBlob } from 'node:buffer'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import {
  createCreatorSession,
  type CreatorImportResult,
  type CreatorSaveResult,
  type CreatorSession,
} from '../../../src/ui/creator/creatorSession'
import { createFakeDeckLibrary } from './fakeDeckLibrary'
import { useCommittableSession } from './sessionHarness'

/**
 * Stage 9B-2 — the file actions read in plain user terms and split by intent:
 *
 *   Deck Library (start an edit):  [新しいデッキ] [編集用ファイルを読み込む]
 *   Editing screen (put the deck out): [編集用ファイルを出力] [プレイ用ファイルを出力]
 *
 * and the developer strings (Project name / Save / Load / Export .cgnld /
 * revision N / ready) are gone from the visible UI.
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

const fakeSave = vi.fn(
  async (session: CreatorSession): Promise<CreatorSaveResult> => ({
    ok: true,
    session: Object.freeze({ ...session, dirty: false }),
    bytes: new Uint8Array([1, 2, 3]),
    downloadUrl: 'blob:x',
    fileName: 'Deck.cgnlp',
  }),
)
const fakeImport = vi.fn(
  async (): Promise<CreatorImportResult> => ({
    ok: true,
    session: Object.freeze({ ...createCreatorSession(), dirty: false }),
  }),
)

function Harness() {
  const { session, commitSession } = useCommittableSession()
  const [repo] = useState(createFakeDeckLibrary)
  return (
    <CreatorApp
      session={session}
      commitSession={commitSession}
      deckLibraryRepository={repo}
      save={fakeSave}
      runImport={fakeImport}
    />
  )
}

const deckListRegion = () => screen.getByRole('region', { name: 'Deck list' })
const actions = () => screen.getByRole('region', { name: 'Actions' })
const openEditor = () => fireEvent.click(screen.getByRole('button', { name: '編集' }))

describe('Stage 9B-2 — file action wording', () => {
  it('the Deck Library offers "新しいデッキ" and "編集用ファイルを読み込む" side by side', () => {
    render(<Harness />)
    const start = within(deckListRegion()).getByRole('group', { name: '編集を始める' })
    expect(within(start).getByRole('button', { name: '新しいデッキ' })).toBeTruthy()
    expect(within(start).getByRole('button', { name: '編集用ファイルを読み込む' })).toBeTruthy()
  })

  it('the editing toolbar is output-only: 編集用ファイルを出力 + プレイ用ファイルを出力, no load', () => {
    render(<Harness />)
    openEditor()

    expect(within(actions()).getByRole('button', { name: '編集用ファイルを出力' })).toBeTruthy()
    expect(within(actions()).getByRole('button', { name: 'プレイ用ファイルを出力' })).toBeTruthy()
    // The load control is NOT in the editing toolbar any more.
    expect(within(actions()).queryByRole('button', { name: /読み込む/ })).toBeNull()
    expect(screen.queryByLabelText('編集用ファイルを読み込む')).toBeNull()
    expect(screen.queryByLabelText('ファイルを読み込む')).toBeNull()
  })

  it('the old developer labels are gone everywhere', () => {
    render(<Harness />)
    openEditor()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Export .cgnld' })).toBeNull()
    expect(screen.queryByLabelText('Load')).toBeNull()
    expect(screen.queryByLabelText('Project name')).toBeNull()
    expect(screen.getByRole('textbox', { name: 'デッキ名' })).toBeTruthy()
  })

  it('keeps developer status strings (revision N, ready) out of the visible UI', () => {
    render(<Harness />)
    openEditor()
    expect(screen.queryByText(/revision/i)).toBeNull()
    expect(screen.queryByText(/\bready\b/i)).toBeNull()
    expect(screen.queryByText(/saved as/i)).toBeNull()
    const probe = screen.getByTestId('creator-unsaved')
    expect(probe.getAttribute('data-revision')).toBe('1')
    expect(probe.getAttribute('data-pending')).toBe('idle')
  })

  it('the editing toolbar carries "保存" (Library save), and the status reads for an unregistered deck', () => {
    render(<Harness />)
    openEditor()
    // An unregistered deck: the status says so, not "保存済み" / "未保存の変更があります".
    expect(screen.getByRole('status').textContent).toBe('デッキライブラリに未保存')
    // "保存" (Library save) is a first-class editing-toolbar action.
    expect(within(actions()).getByRole('button', { name: '保存' })).toBeTruthy()
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Card list' })).getByRole('button', {
        name: 'カードを追加',
      }),
    )
    // Still unregistered -> still the same status; dirty is tracked on the probe.
    expect(screen.getByRole('status').textContent).toBe('デッキライブラリに未保存')
    expect(screen.getByTestId('creator-unsaved').getAttribute('data-session-dirty')).toBe('true')
  })
})

describe('Stage 9B-2 — behaviour is preserved', () => {
  it('the Library load button hides the raw file input behind a real button', () => {
    render(<Harness />)
    const input = within(deckListRegion()).getByLabelText('編集用ファイルを読み込む') as HTMLInputElement
    expect(input.tagName).toBe('INPUT')
    expect(input.type).toBe('file')
    expect(input.className).toContain('creator-visually-hidden')
    const button = within(deckListRegion()).getByRole('button', { name: '編集用ファイルを読み込む' })
    expect(button.tagName).toBe('BUTTON')
  })

  it('"編集用ファイルを読み込む" feeds the file into the import path (from the Library)', async () => {
    render(<Harness />)
    const input = within(deckListRegion()).getByLabelText('編集用ファイルを読み込む')
    const file = new File([new Uint8Array([1, 2, 3])], 'deck.cgnlp', {
      type: 'application/octet-stream',
    })
    fireEvent.change(input, { target: { files: [file] } })
    await waitFor(() => expect(fakeImport).toHaveBeenCalled())
  })

  it('an unsaved current deck still gets the replacement guard before a Library load', async () => {
    render(<Harness />)
    openEditor()
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Card list' })).getByRole('button', {
        name: 'カードを追加',
      }),
    )
    expect(screen.getByTestId('creator-unsaved').getAttribute('data-session-dirty')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: '← デッキ一覧' }))
    const input = within(deckListRegion()).getByLabelText('編集用ファイルを読み込む')
    fireEvent.change(input, {
      target: { files: [new File([new Uint8Array([1])], 'x.cgnlp')] },
    })
    // The unsaved-deck guard dialog fires before any replacement — no silent swap.
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    expect(within(screen.getByRole('dialog')).getByText(/未保存のデッキがあります/)).toBeTruthy()
  })

  it('"編集用ファイルを出力" saves the deck to the Library first, then downloads', async () => {
    render(<Harness />)
    openEditor()
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Card list' })).getByRole('button', {
        name: 'カードを追加',
      }),
    )
    fireEvent.click(within(actions()).getByRole('button', { name: '編集用ファイルを出力' }))
    await waitFor(() => expect(fakeSave).toHaveBeenCalled())
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('編集用ファイルを書き出しました'),
    )
    // The pre-save registered + cleaned the deck.
    await waitFor(() =>
      expect(screen.getByTestId('creator-unsaved').getAttribute('data-session-dirty')).toBe('false'),
    )
    expect(screen.getByRole('status').textContent).toBe('保存済み')
  })

  it('"プレイ用ファイルを出力" is wired and clickable', () => {
    render(<Harness />)
    openEditor()
    const button = within(actions()).getByRole('button', { name: 'プレイ用ファイルを出力' })
    expect(button.hasAttribute('disabled')).toBe(false)
    expect(() => fireEvent.click(button)).not.toThrow()
  })

  it('"保存" is on the editing toolbar (Library save), not on any Library row', () => {
    render(<Harness />)
    // Deck Library screen: no bare "保存" button anywhere.
    expect(within(deckListRegion()).queryByRole('button', { name: '保存' })).toBeNull()
    // Editing screen: "保存" is present.
    openEditor()
    expect(within(actions()).getByRole('button', { name: '保存' })).toBeTruthy()
    // The Library's own "このデッキで遊ぶ" wording constant is unchanged.
    const deckList = readFileSync('src/ui/creator/DeckListView.tsx', 'utf8')
    expect(deckList).toContain('このデッキで遊ぶ')
  })
})
