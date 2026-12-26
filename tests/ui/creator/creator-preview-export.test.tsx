/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import { checkExportImages, type DecodeState } from '../../../src/ui/creator/previewExport'
import type { CardPngRenderer } from '../../../src/ui/creator/renderer'
import { useCommittableSession } from './sessionHarness'
import { pngFile } from './imageFixtures'

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
})

function fakeBitmap(): ImageBitmap & { close: ReturnType<typeof vi.fn> } {
  return { width: 8, height: 8, close: vi.fn() } as unknown as ImageBitmap & {
    close: ReturnType<typeof vi.fn>
  }
}

let bitmapBehaviour: () => Promise<ImageBitmap>

beforeEach(() => {
  bitmapBehaviour = () => Promise.resolve(fakeBitmap())
  vi.stubGlobal('createImageBitmap', () => bitmapBehaviour())
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn(() => 'blob:export'),
    revokeObjectURL: vi.fn(),
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function okRenderer() {
  return vi.fn<CardPngRenderer>(async () => ({
    ok: true,
    blob: new Blob([new Uint8Array([1])], { type: 'image/png' }),
  }))
}

function Harness({ renderPng }: { renderPng: CardPngRenderer }) {
  const { session, commitSession } = useCommittableSession()
  return <CreatorApp session={session} commitSession={commitSession} renderPng={renderPng} />
}

function cardEditorRegion(): HTMLElement {
  return screen.getByRole('region', { name: 'Card editor' })
}
function backToList(): void {
  fireEvent.click(screen.getByRole('button', { name: '← カード一覧' }))
}

/** Open the card list and add a card, landing in its editor (which holds the preview). */
function newCard(): void {
  fireEvent.click(screen.getByRole('button', { name: '編集' }))
  fireEvent.click(screen.getByRole('button', { name: 'カードを追加' }))
  fireEvent.click(
    within(screen.getByRole('region', { name: 'Card list' })).getByRole('button', { name: '編集' }),
  )
}

/** New card + the default template (which has an image slot) bound in the card editor. */
function newCardWithImageSlot(): void {
  newCard()
  backToList()
  const templates = screen.getByRole('region', { name: 'Templates' })
  fireEvent.click(within(templates).getByRole('button', { name: 'テンプレートを追加' }))
  fireEvent.click(
    within(screen.getByRole('region', { name: 'Template editor' })).getByRole('button', {
      name: 'テンプレートの変更を適用',
    }),
  )
  backToList()
  fireEvent.click(within(screen.getByRole('region', { name: 'Card list' })).getByRole('button', { name: '編集' }))
  const templateSelect = within(cardEditorRegion()).getByLabelText('テンプレート') as HTMLSelectElement
  const option = within(templateSelect).getByRole('option', {
    name: 'Standard Card 2',
  }) as HTMLOptionElement
  fireEvent.change(templateSelect, { target: { value: option.value } })
}

function attachImage(name = 'art.png'): void {
  fireEvent.change(within(cardEditorRegion()).getByLabelText('画像'), {
    target: { files: [pngFile(name)] },
  })
}

const previewCanvas = () => screen.getByTestId('creator-preview-canvas')
const exportButton = () => screen.getByRole('button', { name: 'PNGを出力' }) as HTMLButtonElement

describe('checkExportImages contract', () => {
  const required = ['asset-1']
  const ready = (ids: string[]): DecodeState => ({
    status: 'ready',
    images: new Map(ids.map((id) => [id, {} as ImageBitmap])),
  })

  it('allows export when the plan needs no images', () => {
    expect(checkExportImages([], { status: 'pending' })).toEqual({ ok: true })
    expect(checkExportImages([], { status: 'error', message: 'x' })).toEqual({ ok: true })
  })

  it('blocks while decode is idle or pending (Case A)', () => {
    expect(checkExportImages(required, { status: 'idle' })).toMatchObject({
      ok: false,
      code: 'IMAGE_DECODE_PENDING',
    })
    expect(checkExportImages(required, { status: 'pending' })).toMatchObject({
      ok: false,
      code: 'IMAGE_DECODE_PENDING',
    })
  })

  it('blocks on decode failure (Case B)', () => {
    expect(checkExportImages(required, { status: 'error', message: 'boom' })).toMatchObject({
      ok: false,
      code: 'IMAGE_DECODE_FAILED',
      message: 'boom',
    })
  })

  it('allows export when every required image is ready (Case C)', () => {
    expect(checkExportImages(required, ready(['asset-1']))).toEqual({ ok: true })
  })

  it('blocks when a required image is missing from a ready decode (Case F)', () => {
    expect(checkExportImages(required, ready(['asset-2']))).toMatchObject({
      ok: false,
      code: 'REQUIRED_IMAGE_UNAVAILABLE',
    })
  })
})

describe('CardPreview export gating', () => {
  it('Case D — a Card with no image exports regardless of decode state', async () => {
    const renderPng = okRenderer()
    render(<Harness renderPng={renderPng} />)
    newCard()

    expect(previewCanvas().getAttribute('data-images-ready')).toBe('true')
    expect(exportButton().disabled).toBe(false)

    fireEvent.click(exportButton())
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('画像を書き出しました'))
    expect(renderPng).toHaveBeenCalledTimes(1)
  })

  it('Case C — export succeeds only once the required image is decoded', async () => {
    const renderPng = okRenderer()
    render(<Harness renderPng={renderPng} />)
    newCardWithImageSlot()
    attachImage('hero.png')

    await waitFor(() => expect(previewCanvas().getAttribute('data-decode-status')).toBe('ready'))
    expect(previewCanvas().getAttribute('data-images-ready')).toBe('true')

    fireEvent.click(exportButton())
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('画像を書き出しました'))

    const input = renderPng.mock.calls[0][0]
    expect(input.requireAllImages).toBe(true)
    const imageOp = input.plan.ops.find((op) => op.kind === 'image')
    expect(imageOp).toBeDefined()
    expect(imageOp && input.images.has((imageOp as { assetId: string }).assetId)).toBe(true)
  })

  it('Case A — export is blocked while decode is pending', async () => {
    bitmapBehaviour = () => new Promise<ImageBitmap>(() => undefined)
    const renderPng = okRenderer()
    render(<Harness renderPng={renderPng} />)
    newCardWithImageSlot()
    attachImage()

    await waitFor(() => expect(previewCanvas().getAttribute('data-decode-status')).toBe('pending'))
    expect(previewCanvas().getAttribute('data-images-ready')).toBe('false')
    expect(exportButton().disabled).toBe(true)

    fireEvent.click(exportButton())
    expect(renderPng).not.toHaveBeenCalled()
    expect(screen.queryByText(/書き出しました/)).toBeNull()
  })

  it('Case B — decode failure keeps the preview alive but blocks export with feedback', async () => {
    bitmapBehaviour = () => Promise.reject(new Error('decode blew up'))
    const renderPng = okRenderer()
    render(<Harness renderPng={renderPng} />)
    newCardWithImageSlot()
    attachImage()

    await waitFor(() => expect(previewCanvas().getAttribute('data-decode-status')).toBe('error'))
    expect(previewCanvas()).toBeTruthy()
    expect(screen.getByTestId('preview-decode-error')).toBeTruthy()
    expect(exportButton().disabled).toBe(true)

    fireEvent.click(exportButton())
    expect(renderPng).not.toHaveBeenCalled()
  })

  it('Case E — a stale decode is closed and never adopted; a fresh image still exports', async () => {
    let resolveStale: (bitmap: ImageBitmap) => void = () => undefined
    const staleBitmap = fakeBitmap()
    bitmapBehaviour = () =>
      new Promise<ImageBitmap>((resolve) => {
        resolveStale = resolve
      })

    const renderPng = okRenderer()
    render(<Harness renderPng={renderPng} />)
    newCardWithImageSlot()
    attachImage('stale.png')
    await waitFor(() => expect(previewCanvas().getAttribute('data-decode-status')).toBe('pending'))

    // Switch away before the first decode settles.
    fireEvent.click(screen.getByRole('button', { name: '画像を削除' }))
    await waitFor(() => expect(previewCanvas().getAttribute('data-decode-status')).toBe('idle'))

    // The late result must be discarded and its bitmap closed.
    resolveStale(staleBitmap)
    await waitFor(() => expect(staleBitmap.close).toHaveBeenCalledTimes(1))
    expect(previewCanvas().getAttribute('data-decode-status')).toBe('idle')

    // A brand-new image decodes normally and export works.
    bitmapBehaviour = () => Promise.resolve(fakeBitmap())
    attachImage('fresh.png')
    await waitFor(() => expect(previewCanvas().getAttribute('data-decode-status')).toBe('ready'))
    fireEvent.click(exportButton())
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('画像を書き出しました'))
  })

  it('does not touch session state when export is blocked', async () => {
    bitmapBehaviour = () => Promise.reject(new Error('no'))
    const renderPng = okRenderer()
    render(<Harness renderPng={renderPng} />)
    newCardWithImageSlot()
    attachImage()
    await waitFor(() => expect(previewCanvas().getAttribute('data-decode-status')).toBe('error'))

    const region = cardEditorRegion()
    const imageName = within(region).getByTestId('card-image-name').textContent
    const status = screen.getByRole('status').textContent

    fireEvent.click(exportButton())

    expect(within(region).getByTestId('card-image-name').textContent).toBe(imageName)
    expect(screen.getByRole('status').textContent).toBe(status)
    expect(renderPng).not.toHaveBeenCalled()
  })
})
