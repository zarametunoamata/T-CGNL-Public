/** @vitest-environment jsdom */
/// <reference types="node" />

import { Blob as NodeBlob } from 'node:buffer'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import App from '../../../src/App'
import { createFakeDeckLibrary, makeLibraryRecord } from './fakeDeckLibrary'

/**
 * Stage 9B-4 — "保存" enabled/disabled + in-flight guard, and "output = save first
 * then put a file out". Driven end-to-end through <App>.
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
const saveButton = () => within(actions()).getByRole('button', { name: '保存' }) as HTMLButtonElement
const cgnlpButton = () =>
  within(actions()).getByRole('button', { name: '編集用ファイルを出力' }) as HTMLButtonElement
const cgnldButton = () =>
  within(actions()).getByRole('button', { name: 'プレイ用ファイルを出力' }) as HTMLButtonElement
const status = () => screen.getByRole('status').textContent
const probe = () => screen.getByTestId('creator-unsaved')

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
const addCard = () => fireEvent.click(within(cardList()).getByRole('button', { name: 'カードを追加' }))

describe('Stage 9B-4 — "保存" button enabled / disabled (§33–35)', () => {
  it('§35 an unregistered deck: 保存 is enabled even before any edit', async () => {
    render(<App deckLibraryRepository={createFakeDeckLibrary()} />)
    enterCreator()
    await libraryReady()
    await startNewDeck()
    expect(status()).toBe('デッキライブラリに未保存')
    expect(saveButton().disabled).toBe(false)
  })

  it('§33/§34 a registered deck: 保存 disabled when clean, enabled when dirty, disabled again after save', async () => {
    const repo = createFakeDeckLibrary()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()
    await startNewDeck()
    addCard()
    fireEvent.click(saveButton())
    await waitFor(() => expect(repo.records()).toHaveLength(1))
    await waitFor(() => expect(status()).toBe('保存済み'))

    // §33 — registered + clean: no unsaved changes ⇒ button disabled, and clicking is a no-op.
    expect(saveButton().disabled).toBe(true)
    fireEvent.click(saveButton())
    await new Promise((r) => setTimeout(r, 20))
    expect(repo.records()).toHaveLength(1)

    // §34 — one edit re-enables it; one save writes once and disables it again.
    addCard()
    await waitFor(() => expect(saveButton().disabled).toBe(false))
    fireEvent.click(saveButton())
    await waitFor(() => expect(status()).toBe('保存済み'))
    expect(saveButton().disabled).toBe(true)
    expect(repo.records()).toHaveLength(1)
  })
})

describe('Stage 9B-4 — Save in-flight guard (§36–37)', () => {
  it('§36/§37 a rapid double-click writes once; held save disables all three toolbar actions', async () => {
    const repo = createFakeDeckLibrary()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()
    await startNewDeck()
    addCard()

    repo.holdNextPut()
    fireEvent.click(saveButton())
    fireEvent.click(saveButton()) // second click must not reach a second write
    await waitFor(() => expect(repo.isPutHeld()).toBe(true))

    // §37 — while the write is held, nothing else can start.
    expect(saveButton().disabled).toBe(true)
    expect(cgnlpButton().disabled).toBe(true)
    expect(cgnldButton().disabled).toBe(true)

    repo.releasePut()
    await waitFor(() => expect(repo.records()).toHaveLength(1))
    // Exactly one record, from exactly one write.
    expect(repo.records()).toHaveLength(1)
  })
})

describe('Stage 9B-4 — output saves first (§41–42)', () => {
  it('§41 an unregistered deck whose name collides is auto-renamed, synced, and then exported', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: '新規' }))
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()
    await startNewDeck()
    addCard()
    const nameInput = screen.getByRole('textbox', { name: 'デッキ名' }) as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: '新規' } })
    fireEvent.blur(nameInput)

    fireEvent.click(cgnlpButton())
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('編集用ファイルを書き出しました'),
    )
    // Deck-name resolver kicked in: the Library got "新規(1)", and the workspace
    // name + the file both use the resolved name.
    await waitFor(() => expect(repo.records()).toHaveLength(2))
    const created = repo.records().find((r) => r.projectName !== '新規')
    expect(created?.projectName).toBe('新規(1)')
    expect(nameInput.value).toBe('新規(1)')
    expect(screen.getByRole('alert').textContent).toContain('新規(1)')
    expect(probe().getAttribute('data-session-dirty')).toBe('false')
    expect(status()).toBe('保存済み')
  })

  it('§42 a failed pre-save aborts the output: no download, dirty kept, still unregistered', async () => {
    const repo = createFakeDeckLibrary()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()
    await startNewDeck()
    addCard()
    expect(status()).toBe('デッキライブラリに未保存')

    repo.setFail('put', 'LIBRARY_WRITE_FAILED')
    fireEvent.click(cgnlpButton())
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('保存に失敗しました'),
    )
    // No record written, deck stays dirty + unregistered, no "書き出しました" success.
    expect(repo.records()).toHaveLength(0)
    expect(probe().getAttribute('data-session-dirty')).toBe('true')
    expect(status()).toBe('デッキライブラリに未保存')
    expect(screen.getByRole('alert').textContent).not.toContain('書き出しました')
  })
})
