/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import { useCommittableSession } from './sessionHarness'
import { pngFile } from './imageFixtures'

beforeAll(() => {
  // jsdom has no 2D context; CardThumbnail guards a null context. The small
  // preview is still exercised through its canvas-free plan attributes.
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function Harness() {
  const { session, commitSession } = useCommittableSession()
  return <CreatorApp session={session} commitSession={commitSession} />
}

function renderCreator(): void {
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn(() => 'blob:thumb'),
    revokeObjectURL: vi.fn(),
  })
  render(<Harness />)
}

const cardListRegion = (): HTMLElement => screen.getByRole('region', { name: 'Card list' })
const templatesRegion = (): HTMLElement => screen.getByRole('region', { name: 'Templates' })
function backToList(): void {
  fireEvent.click(screen.getByRole('button', { name: '← カード一覧' }))
}

function openCardList(): void {
  fireEvent.click(screen.getByRole('button', { name: '編集' }))
}

/** Every `.creator-card-thumb` inside a card-list row, in row order. */
function rowThumbs(): HTMLCanvasElement[] {
  return Array.from(
    cardListRegion().querySelectorAll('tbody tr.creator-card-row canvas.creator-card-thumb'),
  )
}

function toolbar(): HTMLElement {
  return within(cardListRegion()).getByRole('group', { name: 'カード操作' })
}

describe('Card list — small live preview per row (Stage 8-4C)', () => {
  it('renders one small preview canvas in every card row (§8-1)', () => {
    renderCreator()
    openCardList()
    fireEvent.click(within(toolbar()).getByRole('button', { name: 'カードを追加' }))
    fireEvent.click(within(toolbar()).getByRole('button', { name: 'カードを追加' }))

    const thumbs = rowThumbs()
    expect(thumbs).toHaveLength(2)
    for (const thumb of thumbs) expect(thumb.tagName).toBe('CANVAS')
  })

  it('"カードを追加" adopts the default Template, so the row preview has a layout (§8-3)', () => {
    renderCreator()
    openCardList()
    fireEvent.click(within(toolbar()).getByRole('button', { name: 'カードを追加' }))

    // A fresh Project is seeded with a default Template; the new Card adopts it.
    expect(rowThumbs()[0].getAttribute('data-has-layout')).toBe('true')
  })

  it('"このテンプレートでカード作成" shows that Template in the row preview (§8-2)', () => {
    renderCreator()
    openCardList()
    fireEvent.click(
      within(templatesRegion()).getByRole('button', { name: 'このテンプレートでカード作成' }),
    )

    const thumb = rowThumbs()[0]
    expect(thumb.getAttribute('data-has-layout')).toBe('true')
    // Rendered through the seeded Standard Card's canvas (744×1039).
    expect(thumb.getAttribute('data-plan-width')).toBe('744')
    expect(thumb.getAttribute('data-plan-height')).toBe('1039')
  })

  it('reflects a card-name edit made inline on the card list (§8-4)', () => {
    renderCreator()
    openCardList()
    fireEvent.click(within(toolbar()).getByRole('button', { name: 'カードを追加' }))

    fireEvent.change(within(cardListRegion()).getByLabelText('カード名 1'), {
      target: { value: 'Ignis' },
    })

    expect(rowThumbs()[0].getAttribute('data-plan-text')).toContain('Ignis')
  })

  it('reflects a Field-value edit made inline on the card list (§8-5)', () => {
    renderCreator()
    openCardList()

    // Give the seeded default Template a field placement (also promotes a
    // Project Field column), so a value has somewhere to render.
    fireEvent.click(within(templatesRegion()).getAllByRole('button', { name: '編集' })[0])
    const editor = screen.getByRole('region', { name: 'Template editor' })
    fireEvent.click(within(editor).getByRole('button', { name: '項目を追加' }))
    fireEvent.click(within(editor).getByRole('button', { name: 'テンプレートの変更を適用' }))
    backToList()

    fireEvent.click(within(toolbar()).getByRole('button', { name: 'カードを追加' }))
    fireEvent.change(within(cardListRegion()).getByLabelText('メモ1 1'), {
      target: { value: '99' },
    })

    expect(rowThumbs()[0].getAttribute('data-plan-text')).toContain('99')
  })

  it('updates the row preview after the applied Template layout changes (§8-6)', () => {
    renderCreator()
    openCardList()
    fireEvent.click(within(toolbar()).getByRole('button', { name: 'カードを追加' }))
    expect(rowThumbs()[0].getAttribute('data-plan-width')).toBe('744')

    // Edit the seeded default Template: shrink the canvas, re-apply.
    fireEvent.click(within(templatesRegion()).getAllByRole('button', { name: '編集' })[0])
    const editor = screen.getByRole('region', { name: 'Template editor' })
    fireEvent.change(within(editor).getByLabelText('幅'), { target: { value: '500' } })
    fireEvent.blur(within(editor).getByLabelText('幅'))
    fireEvent.click(within(editor).getByRole('button', { name: 'テンプレートの変更を適用' }))
    backToList()

    expect(rowThumbs()[0].getAttribute('data-plan-width')).toBe('500')
  })

  it('reflects an attached image and never breaks the row when it cannot decode (§8-7)', async () => {
    renderCreator()
    openCardList()
    fireEvent.click(within(toolbar()).getByRole('button', { name: 'カードを追加' }))
    fireEvent.click(within(toolbar()).getByRole('button', { name: '編集' }))

    fireEvent.change(screen.getByLabelText('画像'), { target: { files: [pngFile('art.png')] } })
    await waitFor(() =>
      expect(screen.getByTestId('card-image-name').textContent).toBe('art.png'),
    )
    backToList()

    const thumb = rowThumbs()[0]
    expect(thumb.getAttribute('data-plan-has-image')).toBe('true')
    // jsdom has no createImageBitmap → best-effort decode yields nothing, but the
    // row still renders its canvas rather than throwing.
    expect(thumb.getAttribute('data-image-decoded')).toBe('false')
    expect(thumb.tagName).toBe('CANVAS')
  })

  it('falls back safely for a Card with no Template applied (§8-7)', () => {
    renderCreator()
    openCardList()
    fireEvent.click(within(toolbar()).getByRole('button', { name: 'カードを追加' }))
    fireEvent.click(within(toolbar()).getByRole('button', { name: '編集' }))

    // Remove the layout: pick "no template" in the card editor.
    const select = within(screen.getByRole('region', { name: 'Card editor' })).getByLabelText(
      'テンプレート',
    ) as HTMLSelectElement
    const none = within(select).getByRole('option', {
      name: 'テンプレートを使用しない（画像をそのまま表示）',
    }) as HTMLOptionElement
    fireEvent.change(select, { target: { value: none.value } })
    backToList()

    const thumb = rowThumbs()[0]
    expect(thumb.getAttribute('data-has-layout')).toBe('false')
    expect(thumb.tagName).toBe('CANVAS')
  })

  it('leaves row selection / edit / duplicate / delete controls working (§8-8)', () => {
    renderCreator()
    openCardList()
    fireEvent.click(within(toolbar()).getByRole('button', { name: 'カードを追加' }))

    const row = within(cardListRegion()).getByLabelText(/^カード名 1$/).closest('tr') as HTMLElement
    expect(row.getAttribute('data-selected')).toBe('true')
    fireEvent.click(within(toolbar()).getByRole('button', { name: '複製' }))
    expect(rowThumbs()).toHaveLength(2)

    vi.stubGlobal('confirm', vi.fn(() => true))
    fireEvent.click(within(toolbar()).getByRole('button', { name: '削除' }))
    expect(rowThumbs()).toHaveLength(1)

    fireEvent.click(within(cardListRegion()).getByLabelText(/^カード名 1$/).closest('tr') as HTMLElement)
    fireEvent.click(within(toolbar()).getByRole('button', { name: '編集' }))
    expect(screen.getByRole('region', { name: 'Card editor' })).toBeTruthy()
  })
})
