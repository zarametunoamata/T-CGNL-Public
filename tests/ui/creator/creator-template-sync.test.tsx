/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { CreatorRuntime } from '../../../src/creator'
import {
  CreatorApp,
  type CreatorImportHandler,
} from '../../../src/ui/creator/CreatorApp'
import {
  addSessionTemplate,
  applySessionOperation,
  confirmSessionProjectName,
  createCreatorSession,
} from '../../../src/ui/creator/creatorSession'
import { useCommittableSession } from './sessionHarness'

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** Deterministic ids first, then valid unique UUID v4s so the queue never runs dry. */
function queueRuntime(...ids: string[]): Partial<CreatorRuntime> {
  let index = 0
  return {
    createUuid: () => {
      if (index < ids.length) return ids[index++]
      const n = (index++).toString(16).padStart(12, '0')
      return `0f0f0f0f-0000-4000-8000-${n}`
    },
    now: () => new Date('2026-09-04T00:00:00.000Z'),
  }
}

const F1 = 'aaaaaaaa-1111-4000-8000-000000000001'
const F2 = 'aaaaaaaa-1111-4000-8000-000000000002'
const TPL = 'aaaaaaaa-2222-4000-8000-000000000001'
const CARD = 'aaaaaaaa-3333-4000-8000-000000000001'

function Harness({
  runtime,
  runImport,
}: {
  runtime: Partial<CreatorRuntime>
  runImport?: CreatorImportHandler
}) {
  const { session, commitSession } = useCommittableSession()
  return (
    <CreatorApp
      session={session}
      commitSession={commitSession}
      runtime={runtime}
      runImport={runImport}
    />
  )
}

function cardListRegion(): HTMLElement {
  return screen.getByRole('region', { name: 'Card list' })
}
function templateEditorRegion(): HTMLElement {
  return screen.getByRole('region', { name: 'Template editor' })
}
function cardEditorRegion(): HTMLElement {
  return screen.getByRole('region', { name: 'Card editor' })
}
function openCardList(): void {
  fireEvent.click(screen.getByRole('button', { name: '編集' }))
}
function backToList(): void {
  fireEvent.click(screen.getByRole('button', { name: '← カード一覧' }))
}

/**
 * The scratch Template this suite creates via "テンプレートを追加". A new Project is
 * already seeded with one default "Standard Card", so the button-added one is
 * "Standard Card 2" — that is the Template these tests bind and re-Apply.
 */
const SCRATCH_TEMPLATE_NAME = 'Standard Card 2'

/** The "編集" button of the scratch Template row (row 2; row 1 is the seed). */
function editScratchTemplate(): void {
  fireEvent.click(
    within(screen.getByRole('region', { name: 'Templates' })).getAllByRole('button', {
      name: '編集',
    })[1],
  )
}

/** Card list → new card (stays on the list); new template (→ template editor) with one field applied → back. */
function setUpCardAndTemplate(): void {
  openCardList()
  fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
  fireEvent.click(
    within(screen.getByRole('region', { name: 'Templates' })).getByRole('button', {
      name: 'テンプレートを追加',
    }),
  )
  fireEvent.click(within(templateEditorRegion()).getByRole('button', { name: '項目を追加' }))
  fireEvent.click(within(templateEditorRegion()).getByRole('button', { name: 'テンプレートの変更を適用' }))
  backToList()
}

/** From the card list, open the card editor and bind the scratch template. */
function bindTemplateToCard(): void {
  fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
  const select = within(cardEditorRegion()).getByLabelText('テンプレート') as HTMLSelectElement
  const option = within(select).getByRole('option', {
    name: SCRATCH_TEMPLATE_NAME,
  }) as HTMLOptionElement
  fireEvent.change(select, { target: { value: option.value } })
}

function cardFieldInput(name: string): HTMLInputElement {
  return within(within(cardEditorRegion()).getByRole('group', { name: 'Card fields' })).getByLabelText(
    name,
  ) as HTMLInputElement
}

/** From the card editor: back to list, open the template editor, click Apply, return to the card editor. */
function reApplyTemplate(): void {
  backToList()
  editScratchTemplate()
  fireEvent.click(within(templateEditorRegion()).getByRole('button', { name: 'テンプレートの変更を適用' }))
  backToList()
  fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))
}

describe('Blocking 3 — Template draft synchronises to the canonical fieldId', () => {
  it('keeps the generated fieldId and Card value across a re-Apply', () => {
    render(<Harness runtime={queueRuntime(CARD, TPL, F1)} />)
    setUpCardAndTemplate()
    bindTemplateToCard()
    fireEvent.change(cardFieldInput('メモ1'), { target: { value: 'Cost 5' } })

    reApplyTemplate()

    expect(cardFieldInput('メモ1').value).toBe('Cost 5')
  })

  it('keeps the fieldId when only a label/geometry changes', () => {
    render(<Harness runtime={queueRuntime(CARD, TPL, F1)} />)
    setUpCardAndTemplate()
    bindTemplateToCard()
    fireEvent.change(cardFieldInput('メモ1'), { target: { value: '7' } })

    backToList()
    editScratchTemplate()
    fireEvent.change(within(templateEditorRegion()).getByLabelText('ラベル'), {
      target: { value: 'Power' },
    })
    fireEvent.click(within(templateEditorRegion()).getByRole('button', { name: 'テンプレートの変更を適用' }))
    backToList()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))

    expect(cardFieldInput('Power').value).toBe('7')
  })

  it('adds a second field without disturbing the first fieldId or its Card value', () => {
    render(<Harness runtime={queueRuntime(CARD, TPL, F1, F2)} />)
    setUpCardAndTemplate()
    bindTemplateToCard()
    fireEvent.change(cardFieldInput('メモ1'), { target: { value: 'keep me' } })

    backToList()
    editScratchTemplate()
    fireEvent.click(within(templateEditorRegion()).getByRole('button', { name: '項目を追加' }))
    fireEvent.click(within(templateEditorRegion()).getByRole('button', { name: 'テンプレートの変更を適用' }))
    backToList()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '編集' }))

    expect(cardFieldInput('メモ1').value).toBe('keep me')
    expect(cardFieldInput('メモ2')).toBeTruthy()
  })

  it('re-seeds the draft from an imported Template that reuses the same templateId', async () => {
    let imported = createCreatorSession(queueRuntime())
    const withTemplate = addSessionTemplate(
      imported,
      {
        name: 'Imported Layout',
        canvas: { width: 700, height: 1000, backgroundColor: '#eeeeee' },
        imageSlot: null,
        nameField: null,
        textFields: [],
      },
      queueRuntime(TPL),
    )
    imported = withTemplate.ok ? withTemplate.session : imported
    const withCard = applySessionOperation(imported, { type: 'addCardContent' }, queueRuntime(CARD))
    imported = withCard.ok ? withCard.session : imported
    const named = confirmSessionProjectName(imported, 'Imported Deck')
    imported = named.ok ? named.session : imported
    imported = Object.freeze({ ...imported, dirty: false })

    const runImport: CreatorImportHandler = vi.fn(async () => ({
      ok: true as const,
      session: imported,
    }))
    render(<Harness runtime={queueRuntime(CARD, TPL, F1)} runImport={runImport} />)

    // Start a local scratch template and edit its name.
    openCardList()
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Templates' })).getByRole('button', {
        name: 'テンプレートを追加',
      }),
    )
    fireEvent.change(within(templateEditorRegion()).getByLabelText('テンプレート名'), {
      target: { value: 'Local scratch name' },
    })

    // Reading a file in is a Deck Library action now: leave the editor (the
    // un-applied draft prompts; accept), then Load from the Library. The dirty
    // session still makes Load prompt; choose "保存しない" to switch.
    vi.stubGlobal('confirm', vi.fn(() => true))
    fireEvent.click(screen.getByRole('button', { name: '← カード一覧' }))
    fireEvent.click(screen.getByRole('button', { name: '← デッキ一覧' }))
    fireEvent.change(screen.getByLabelText('編集用ファイルを読み込む'), {
      target: { files: [new File([new Uint8Array([1])], 'x.cgnlp')] },
    })
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: '保存しない' }))
    await waitFor(() => expect(screen.getByTestId('creator-unsaved').getAttribute('data-project-name')).toBe('Imported Deck'))

    // The imported session lists the seed "Standard Card" then "Imported Layout";
    // open the second row and confirm the draft re-seeded from canonical.
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Templates' })).getAllByRole('button', {
        name: '編集',
      })[1],
    )
    expect(
      (within(templateEditorRegion()).getByLabelText('テンプレート名') as HTMLInputElement).value,
    ).toBe('Imported Layout')
  })
})
