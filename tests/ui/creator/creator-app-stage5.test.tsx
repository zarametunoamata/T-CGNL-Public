/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import type { CardPngRenderer } from '../../../src/ui/creator/renderer'
import { useCommittableSession } from './sessionHarness'
import { pngFile } from './imageFixtures'

beforeAll(() => {
  // jsdom ships no 2D canvas; the preview guards a null context, this just quiets it.
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function Harness({ renderPng }: { renderPng?: CardPngRenderer }) {
  const { session, commitSession } = useCommittableSession()
  return <CreatorApp session={session} commitSession={commitSession} renderPng={renderPng} />
}

function renderCreator(renderPng?: CardPngRenderer) {
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn(() => 'blob:stage5'),
    revokeObjectURL: vi.fn(),
  })
  return render(<Harness renderPng={renderPng} />)
}

function templatesRegion(): HTMLElement {
  return screen.getByRole('region', { name: 'Templates' })
}
function cardListRegion(): HTMLElement {
  return screen.getByRole('region', { name: 'Card list' })
}
function backToList(): void {
  fireEvent.click(screen.getByRole('button', { name: '← カード一覧' }))
}

/** From anywhere: open card list, add a card, and enter its editor. */
function addAndEditCard(): void {
  fireEvent.click(screen.getByRole('button', { name: '編集' }))
  fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
  fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
}

/** In the card list: make a template (opens the template editor), add a field, apply, return. */
function createTemplateWithField(): void {
  fireEvent.click(within(templatesRegion()).getByRole('button', { name: 'テンプレートを追加' }))
  const editor = screen.getByRole('region', { name: 'Template editor' })
  fireEvent.click(within(editor).getByRole('button', { name: '項目を追加' }))
  fireEvent.click(within(editor).getByRole('button', { name: 'テンプレートの変更を適用' }))
  backToList()
}

describe('CreatorApp Stage 5 — image assets', () => {
  it('registers a selected PNG and shows its name with unsaved changes', async () => {
    renderCreator()
    addAndEditCard()

    fireEvent.change(screen.getByLabelText('画像'), { target: { files: [pngFile('hero.png')] } })

    await waitFor(() =>
      expect(screen.getByTestId('card-image-name').textContent).toBe('hero.png'),
    )
    expect(screen.getByRole('status').textContent).toBe('デッキライブラリに未保存')
  })

  it('rejects a non-image file with visible feedback', async () => {
    renderCreator()
    addAndEditCard()

    const notImage = new File([new Uint8Array([1, 2, 3, 4])], 'notes.png', { type: 'image/png' })
    fireEvent.change(screen.getByLabelText('画像'), { target: { files: [notImage] } })

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('UNSUPPORTED_IMAGE'),
    )
  })

  it('clears the image with Remove image', async () => {
    renderCreator()
    addAndEditCard()
    fireEvent.change(screen.getByLabelText('画像'), { target: { files: [pngFile()] } })
    await waitFor(() => screen.getByTestId('card-image-name'))

    fireEvent.click(screen.getByRole('button', { name: '画像を削除' }))
    expect(screen.queryByTestId('card-image-name')).toBeNull()
    expect(screen.getByText('画像なし')).toBeTruthy()
  })
})

describe('CreatorApp Stage 5 — templates and fields', () => {
  it('creates a template, adds a field, applies it, and edits the Card field', () => {
    renderCreator()
    addAndEditCard()
    backToList()
    createTemplateWithField()

    // Bind the template to the card from its editor.
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
    const editor = screen.getByRole('region', { name: 'Card editor' })
    const templateSelect = within(editor).getByLabelText('テンプレート') as HTMLSelectElement
    const option = within(templateSelect).getByRole('option', {
      name: 'Standard Card 2',
    }) as HTMLOptionElement
    fireEvent.change(templateSelect, { target: { value: option.value } })

    const cardFields = within(editor).getByRole('group', { name: 'Card fields' })
    const fieldInput = within(cardFields).getByLabelText('メモ1') as HTMLInputElement
    fireEvent.change(fieldInput, { target: { value: '5' } })
    expect(fieldInput.value).toBe('5')
    expect(screen.getByRole('status').textContent).toBe('デッキライブラリに未保存')
  })

  it('shows the preview canvas in the card editor', () => {
    renderCreator()
    addAndEditCard()
    expect(screen.getByTestId('creator-preview-canvas')).toBeTruthy()
  })
})

describe('CreatorApp Stage 5 — PNG export', () => {
  it('exports a PNG and reports success', async () => {
    const renderPng = vi.fn<CardPngRenderer>(async () => ({
      ok: true,
      blob: new Blob([new Uint8Array([1])], { type: 'image/png' }),
    }))
    renderCreator(renderPng)
    addAndEditCard()

    fireEvent.click(screen.getByRole('button', { name: 'PNGを出力' }))

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('画像を書き出しました'),
    )
    expect(renderPng).toHaveBeenCalledTimes(1)
  })

  it('surfaces a render failure', async () => {
    const renderPng = vi.fn<CardPngRenderer>(async () => ({
      ok: false,
      error: { code: 'RENDER_FAILED', message: 'no context' },
    }))
    renderCreator(renderPng)
    addAndEditCard()

    fireEvent.click(screen.getByRole('button', { name: 'PNGを出力' }))

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('RENDER_FAILED'),
    )
  })
})
