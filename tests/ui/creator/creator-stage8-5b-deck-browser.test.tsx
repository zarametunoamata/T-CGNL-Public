/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  applyCreatorOperation,
  createCreatorProject,
  type CardContentId,
  type CreatorProject,
  type CreatorRuntime,
} from '../../../src/creator'
import { freezeCreatorProject } from '../../../src/creator/model'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import { createCreatorAssetStore } from '../../../src/ui/creator/assetStore'
import {
  cardThumbnailImageCacheSize,
  clearCardThumbnailImageCache,
} from '../../../src/ui/creator/cardThumbnailCache'
import {
  createCreatorSession,
  type CreatorSession,
} from '../../../src/ui/creator/creatorSession'
import { useCommittableSession } from './sessionHarness'
import { pngFile } from './imageFixtures'

/**
 * Stage 8-5B — the read-only Deck view ("デッキを見る"). Most of it shipped in
 * Stage 8-3; this stage adds the finished-look image (the Deck view now passes
 * `assets` to CardThumbnail, so the shared Stage 8-4E decode cache is used) and
 * locks in the count / order / reflection / stale-selection contract.
 */

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
})

afterEach(() => {
  cleanup()
  clearCardThumbnailImageCache()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

let uuidSeq = 0
function queueRuntime(): Partial<CreatorRuntime> {
  return {
    createUuid: () => {
      const n = (uuidSeq++).toString(16).padStart(12, '0')
      return `05b05b05-0000-4000-8000-${n}`
    },
    now: () => new Date('2026-09-07T00:00:00.000Z'),
  }
}

function stubDecode() {
  let seq = 0
  const spy = vi.fn(async () => {
    seq += 1
    return { width: 4, height: 4, close: vi.fn(), __id: seq } as unknown as ImageBitmap
  })
  vi.stubGlobal('createImageBitmap', spy)
  vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:t'), revokeObjectURL: vi.fn() })
  return spy
}

/**
 * A minimal session with an explicit `projectId` and one count-1 Card whose
 * `cardContentId` is exactly `cardId` — so two seeds can deliberately collide on
 * the Card id while differing on the Project id.
 */
function seededSession(projectId: string, cardId: string, cardName: string): CreatorSession {
  const ids = [projectId, cardId]
  let i = 0
  const rt: Partial<CreatorRuntime> = {
    createUuid: () => ids[i++] ?? `05b0dead-0000-4000-8000-${i.toString(16).padStart(12, '0')}`,
    now: () => new Date('2026-09-07T00:00:00.000Z'),
  }
  let project = createCreatorProject({ creatorVersion: '0.8.5' }, rt)
  const added = applyCreatorOperation(project, { type: 'addCardContent' }, rt)
  if (!added.ok) throw new Error(`seed addCardContent: ${added.error.code}`)
  project = added.state
  const counted = applyCreatorOperation(
    project,
    { type: 'setDeckEntryCount', cardContentId: cardId as CardContentId, count: 1 },
    rt,
  )
  if (!counted.ok) throw new Error(`seed setDeckEntryCount: ${counted.error.code}`)
  project = freezeCreatorProject({
    ...counted.state,
    cardContents: {
      ...counted.state.cardContents,
      [cardId]: { ...counted.state.cardContents[cardId], name: cardName },
    },
  })
  return Object.freeze({ project, assets: createCreatorAssetStore(), dirty: false })
}

type ForceFn = (next: CreatorSession) => void

function Harness({
  seed,
  forceRef,
}: {
  seed?: () => CreatorSession
  forceRef?: { current: ForceFn | null }
}) {
  const { session, commitSession, forceSession } = useCommittableSession(seed ?? createCreatorSession)
  useEffect(() => {
    if (forceRef) forceRef.current = forceSession
  }, [forceSession, forceRef])
  return <CreatorApp session={session} commitSession={commitSession} runtime={queueRuntime()} />
}

// --- navigation / query helpers ----------------------------------------

// Stage 9B-5: the view selector is a radiogroup; back / edit links stay
// buttons. Resolve whichever role carries the name.
const nav = (name: string) =>
  fireEvent.click(screen.queryByRole('button', { name }) ?? screen.getByRole('radio', { name }))
const cardListRegion = () => screen.getByRole('region', { name: 'Card list' })
const cardEditorRegion = () => screen.getByRole('region', { name: 'Card editor' })
const deckViewRegion = () => screen.getByRole('region', { name: 'Deck view' })
const toolbar = () => within(cardListRegion()).getByRole('group', { name: 'カード操作' })
const openCardList = () => nav('編集')
const goDeckView = () => nav('デッキを見る')
function backToCardList(): void {
  // From the editor the control is a back link that points at the origin view —
  // the card list, or (Stage 9B-6) the deck view. From the deck view itself the
  // way to the list is the "カード一覧" half of the view toggle.
  const back = screen.queryByRole('button', { name: /^← (カード一覧|デッキを見る)$/ })
  if (back) {
    fireEvent.click(back)
    const toList = screen.queryByRole('radio', { name: 'カード一覧' })
    if (toList) fireEvent.click(toList) // landed on the deck view -> step across
    return
  }
  fireEvent.click(screen.getByRole('radio', { name: 'カード一覧' }))
}
const expandedPanel = () => deckViewRegion().querySelector('[aria-label="Expanded card"]')

function addCard(): void {
  fireEvent.click(within(toolbar()).getByRole('button', { name: 'カードを追加' }))
}
function selectRow(index: number): void {
  const rows = within(cardListRegion()).getAllByRole('row', { name: /を選択$/ })
  fireEvent.click(rows[index])
}
function bumpCount(rowIndex: number, times: number): void {
  const buttons = within(cardListRegion()).getAllByRole('button', { name: '枚数を増やす' })
  for (let i = 0; i < times; i += 1) fireEvent.click(buttons[rowIndex])
}
function editSelected(): void {
  fireEvent.click(within(toolbar()).getByRole('button', { name: '編集' }))
}
function deckCells(): HTMLElement[] {
  return within(deckViewRegion()).queryAllByRole('button', { name: /枚目）$/ })
}
function deckThumbs(): HTMLCanvasElement[] {
  return Array.from(
    deckViewRegion().querySelectorAll('canvas.creator-card-thumb'),
  ) as HTMLCanvasElement[]
}
const deckTotalText = () => within(deckViewRegion()).getByTestId('deck-view-total').textContent

// --- tests -----------------------------------------------------------

describe('Stage 8-5B — deck composition (count / order / total)', () => {
  it('count 0 hides a card; count 1 and count 4 show that many copies of one Card', () => {
    render(<Harness />)
    openCardList()
    addCard() // row 0
    addCard() // row 1
    addCard() // row 2 — stays at count 0

    selectRow(0)
    bumpCount(0, 1)
    selectRow(1)
    bumpCount(1, 4)

    goDeckView()
    const cells = deckCells()
    expect(cells).toHaveLength(5) // 1 + 4, the count-0 card is absent
    expect(deckTotalText()).toBe('合計 5 枚')
  })

  it('total is the sum of adopted copies, not the number of distinct Cards', () => {
    render(<Harness />)
    openCardList()
    addCard()
    addCard()
    selectRow(0)
    bumpCount(0, 4)
    selectRow(1)
    bumpCount(1, 2)

    goDeckView()
    expect(deckTotalText()).toBe('合計 6 枚')
    expect(deckCells()).toHaveLength(6)
  })

  it('cells follow deck.order and count-expansion, referencing one cardContentId per Card', () => {
    render(<Harness />)
    openCardList()
    addCard()
    addCard()
    // Name them so the order is observable.
    const nameInputs = within(cardListRegion()).getAllByLabelText(/^カード名 \d+$/)
    fireEvent.change(nameInputs[0], { target: { value: 'Alpha' } })
    fireEvent.change(nameInputs[1], { target: { value: 'Beta' } })
    selectRow(0)
    bumpCount(0, 2)
    selectRow(1)
    bumpCount(1, 1)

    goDeckView()
    const labels = deckCells().map((c) => c.getAttribute('aria-label'))
    expect(labels).toEqual([
      'Alpha（1枚目）',
      'Alpha（2枚目）',
      'Beta（3枚目）',
    ])
  })

  it('an empty deck shows a calm empty state and total 0', () => {
    render(<Harness />)
    openCardList()
    addCard() // count stays 0
    goDeckView()
    expect(deckTotalText()).toBe('合計 0 枚')
    expect(
      within(deckViewRegion()).getByText('デッキに入っているカードがありません。'),
    ).toBeTruthy()
    expect(deckCells()).toHaveLength(0)
  })

  it('reflects a later count change immediately (2 → 4, then 1 → 0)', () => {
    render(<Harness />)
    openCardList()
    addCard()
    selectRow(0)
    bumpCount(0, 2)
    goDeckView()
    expect(deckCells()).toHaveLength(2)

    backToCardList()
    selectRow(0)
    bumpCount(0, 2) // 2 -> 4
    goDeckView()
    expect(deckCells()).toHaveLength(4)
    expect(deckTotalText()).toBe('合計 4 枚')

    backToCardList()
    selectRow(0)
    const dec = within(cardListRegion()).getAllByRole('button', { name: '枚数を減らす' })[0]
    for (let i = 0; i < 4; i += 1) fireEvent.click(dec) // 4 -> 0
    goDeckView()
    expect(deckCells()).toHaveLength(0)
    expect(
      within(deckViewRegion()).getByText('デッキに入っているカードがありません。'),
    ).toBeTruthy()
  })
})

describe('Stage 8-5B — enlarged preview & editor jump', () => {
  it('clicking a Card opens an enlarged preview; 閉じる dismisses it', () => {
    render(<Harness />)
    openCardList()
    addCard()
    selectRow(0)
    bumpCount(0, 1)
    goDeckView()

    expect(expandedPanel()).toBeNull()
    fireEvent.click(deckCells()[0])
    expect(expandedPanel()).toBeTruthy()

    fireEvent.click(within(deckViewRegion()).getByRole('button', { name: '閉じる' }))
    expect(expandedPanel()).toBeNull()
  })

  it('jumps to the Card editor without changing the Card, its count or deck.order', () => {
    const commitSpy = vi.fn()
    function SpyHarness() {
      const { session, commitSession } = useCommittableSession()
      const commit = (e: CreatorSession, n: CreatorSession) => {
        commitSpy(e, n)
        return commitSession(e, n)
      }
      return <CreatorApp session={session} commitSession={commit} runtime={queueRuntime()} />
    }
    render(<SpyHarness />)
    openCardList()
    addCard()
    selectRow(0)
    bumpCount(0, 2)
    goDeckView()
    commitSpy.mockClear()

    fireEvent.click(deckCells()[0])
    fireEvent.click(within(deckViewRegion()).getByRole('button', { name: 'このカードを編集' }))

    expect(cardEditorRegion()).toBeTruthy()
    // Navigating + opening the editor commits nothing.
    expect(commitSpy).not.toHaveBeenCalled()
    expect(screen.getByTestId('creator-unsaved').getAttribute('data-session-dirty')).toBe('true') // from the earlier edits only

    backToCardList()
    goDeckView()
    expect(deckCells()).toHaveLength(2) // count + order intact
  })
})

describe('Stage 8-5B — finished-look reflection', () => {
  it('reflects a Card name change in the deck thumbnail plan', () => {
    render(<Harness />)
    openCardList()
    addCard()
    selectRow(0)
    bumpCount(0, 1)
    editSelected()
    fireEvent.change(within(cardEditorRegion()).getByLabelText('カード名'), {
      target: { value: 'Renamed Hero' },
    })
    // The card adopts the default Template (which draws the name).
    backToCardList()
    goDeckView()
    expect(deckThumbs()[0].getAttribute('data-plan-text')).toContain('Renamed Hero')
  })

  it('reflects a Project Field value change', () => {
    render(<Harness />)
    openCardList()
    // Place a Field on the default Template (this also creates the Project
    // Field), so the Card's value for it is drawn.
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Templates' })).getAllByRole('button', {
        name: '編集',
      })[0],
    )
    const tEditor = screen.getByRole('region', { name: 'Template editor' })
    fireEvent.click(within(tEditor).getByRole('button', { name: '項目を追加' }))
    fireEvent.change(within(tEditor).getByLabelText('ラベル'), { target: { value: 'コスト' } })
    fireEvent.click(within(tEditor).getByRole('button', { name: 'テンプレートの変更を適用' }))
    backToCardList()

    addCard()
    selectRow(0)
    bumpCount(0, 1)
    editSelected()
    fireEvent.change(within(cardEditorRegion()).getByLabelText('コスト'), { target: { value: '7' } })
    backToCardList()
    goDeckView()
    expect(deckThumbs()[0].getAttribute('data-plan-text')).toContain('7')
  })

  it('reflects a Template geometry change and a switch to no-template', () => {
    render(<Harness />)
    openCardList()
    addCard()
    selectRow(0)
    bumpCount(0, 1)
    goDeckView()
    const widthWithTemplate = deckThumbs()[0].getAttribute('data-plan-width')

    // Switch the Card to "no template" -> whole-canvas 744-wide plan.
    backToCardList()
    selectRow(0)
    editSelected()
    fireEvent.change(within(cardEditorRegion()).getByLabelText('テンプレート'), { target: { value: '' } })
    backToCardList()
    goDeckView()
    expect(deckThumbs()[0].getAttribute('data-plan-width')).toBe('744')
    expect(deckThumbs()[0].getAttribute('data-plan-has-image')).toBe('false') // no card image yet
    expect(widthWithTemplate).not.toBeNull()
  })

  it('renders a customLayout Card from its own layout', () => {
    uuidSeq = 0
    const base = createCreatorSession(queueRuntime())
    let project: CreatorProject = base.project
    const add = applyCreatorOperation(project, { type: 'addCardContent' }, queueRuntime())
    if (!add.ok) throw new Error('seed addCardContent failed')
    project = add.state
    const cardId = project.cardOrder[0]
    const counted = applyCreatorOperation(
      project,
      { type: 'setDeckEntryCount', cardContentId: cardId, count: 1 },
      queueRuntime(),
    )
    if (!counted.ok) throw new Error('seed setDeckEntryCount failed')
    project = counted.state
    const patched = freezeCreatorProject({
      ...project,
      cardContents: {
        ...project.cardContents,
        [cardId]: {
          ...project.cardContents[cardId],
          name: 'Custom',
          useTemplate: false,
          templateId: null,
          customLayout: {
            canvas: { width: 512, height: 640, backgroundColor: '#eeeeee' },
            imageSlot: { bounds: { x: 8, y: 8, width: 496, height: 400 }, fit: 'cover' },
            nameField: null,
            textFields: [],
          },
        },
      },
    })
    const seeded: CreatorSession = Object.freeze({
      project: patched,
      assets: base.assets,
      dirty: false,
    })

    render(<Harness seed={() => seeded} />)
    openCardList()
    goDeckView()
    expect(deckThumbs()[0].getAttribute('data-plan-width')).toBe('512')
    expect(deckThumbs()[0].getAttribute('data-plan-height')).toBe('640')
  })
})

describe('Stage 8-5B — image + Stage 8-4E cache', () => {
  it('shows the Card image (decode via the shared cache) and re-decodes after a replace', async () => {
    const decode = stubDecode()
    render(<Harness />)
    openCardList()
    addCard()
    selectRow(0)
    bumpCount(0, 3)
    editSelected()
    fireEvent.change(screen.getByLabelText('画像'), { target: { files: [pngFile('first.png')] } })
    await waitFor(() => expect(screen.getByTestId('card-image-name').textContent).toBe('first.png'))
    backToCardList()
    goDeckView()

    // All three copies draw the image; the decode cache holds exactly one entry.
    await waitFor(() =>
      expect(deckThumbs().every((c) => c.getAttribute('data-image-decoded') === 'true')).toBe(true),
    )
    expect(deckThumbs()).toHaveLength(3)
    expect(cardThumbnailImageCacheSize()).toBe(1)
    const decodeCallsAfterFirst = decode.mock.calls.length

    // Replace the image with different bytes -> new hash -> a fresh decode, and
    // the old entry is not reused for the new content.
    backToCardList()
    selectRow(0)
    editSelected()
    fireEvent.change(screen.getByLabelText('画像'), { target: { files: [pngFile('second.png')] } })
    await waitFor(() => expect(screen.getByTestId('card-image-name').textContent).toBe('second.png'))
    backToCardList()
    goDeckView()

    await waitFor(() => expect(cardThumbnailImageCacheSize()).toBe(2))
    expect(decode.mock.calls.length).toBeGreaterThan(decodeCallsAfterFirst)
    expect(deckThumbs().every((c) => c.getAttribute('data-image-decoded') === 'true')).toBe(true)
  })
})

describe('Stage 8-5B — stale selection cleanup', () => {
  it('drops the enlarged preview (no crash) when its Card is deleted from the card list', () => {
    render(<Harness />)
    openCardList()
    addCard()
    addCard()
    selectRow(0)
    bumpCount(0, 1)
    selectRow(1)
    bumpCount(1, 1)
    goDeckView()

    fireEvent.click(deckCells()[0])
    expect(expandedPanel()).toBeTruthy()

    // Delete that Card from the card list, then come back.
    backToCardList()
    selectRow(0)
    vi.stubGlobal('confirm', vi.fn(() => true))
    fireEvent.click(within(toolbar()).getByRole('button', { name: '削除' }))
    goDeckView()

    // No crash, no stale preview, the remaining Card still shows.
    expect(expandedPanel()).toBeNull()
    expect(deckCells()).toHaveLength(1)
  })

  it('drops the enlarged preview when a different Project is loaded while mounted', () => {
    const forceRef: { current: ForceFn | null } = { current: null }
    render(<Harness forceRef={forceRef} />)
    openCardList()
    addCard()
    selectRow(0)
    bumpCount(0, 1)
    goDeckView()
    fireEvent.click(deckCells()[0])
    expect(expandedPanel()).toBeTruthy()

    // Simulate a Library Open / .cgnlp Load: a brand-new Project session.
    act(() => {
      forceRef.current?.(createCreatorSession(queueRuntime()))
    })

    expect(expandedPanel()).toBeNull()
    expect(deckTotalText()).toBe('合計 0 枚')
  })

  it('resets the selection when a DIFFERENT Project with the SAME cardContentId is loaded', () => {
    const SHARED_CARD_ID = '05b0aaaa-0000-4000-8000-0000000000ff'
    const projectA = seededSession(
      '05b0aaaa-0000-4000-8000-000000000001',
      SHARED_CARD_ID,
      'A-card',
    )
    const projectB = seededSession(
      '05b0bbbb-0000-4000-8000-000000000001', // different projectId
      SHARED_CARD_ID, // deliberately the same cardContentId
      'B-card',
    )
    expect(projectA.project.projectId).not.toBe(projectB.project.projectId)

    const forceRef: { current: ForceFn | null } = { current: null }
    render(<Harness seed={() => projectA} forceRef={forceRef} />)
    openCardList()
    goDeckView()
    fireEvent.click(deckCells()[0])
    expect(expandedPanel()).toBeTruthy()

    act(() => {
      forceRef.current?.(projectB)
    })

    // The selection is owned by "Card X in Project A" — a new Project drops it
    // even though Project B has a Card with the same id.
    expect(expandedPanel()).toBeNull()
    // Project B's own deck still renders normally.
    expect(deckCells()).toHaveLength(1)
    expect(deckCells()[0].getAttribute('aria-label')).toBe('B-card（1枚目）')
  })

  it('keeps the selection (and refreshes the preview) on a same-Project content update', () => {
    const CARD_ID = '05b0cccc-0000-4000-8000-0000000000ff'
    const before = seededSession('05b0cccc-0000-4000-8000-000000000001', CARD_ID, 'Before')

    const forceRef: { current: ForceFn | null } = { current: null }
    render(<Harness seed={() => before} forceRef={forceRef} />)
    openCardList()
    goDeckView()
    fireEvent.click(deckCells()[0])
    expect(expandedPanel()).toBeTruthy()

    // Same projectId, Card X renamed — a plain re-render, not a replacement.
    const renamed: CreatorSession = Object.freeze({
      project: freezeCreatorProject({
        ...before.project,
        cardContents: {
          ...before.project.cardContents,
          [CARD_ID]: { ...before.project.cardContents[CARD_ID], name: 'After' },
        },
      }),
      assets: before.assets,
      dirty: false,
    })
    act(() => {
      forceRef.current?.(renamed)
    })

    expect(expandedPanel()).toBeTruthy() // selection kept
    expect(deckCells()[0].getAttribute('aria-label')).toBe('After（1枚目）') // content refreshed
  })
})
