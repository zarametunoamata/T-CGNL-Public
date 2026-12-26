/** @vitest-environment jsdom */
/// <reference types="node" />

import { Blob as NodeBlob } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import App from '../../src/App'
import { applyCreatorOperation, createCreatorProject, type CreatorRuntime } from '../../src/creator'
import { buildPlayableDeck, type PlayableCardRuntime } from '../../src/creator-playable'
import { serializePlayableDeck } from '../../src/creator-cgnld'
import { createCreatorAssetStore } from '../../src/ui/creator/assetStore'
import { readCgnldImageDimensions, type CgnldImageDecoder } from '../../src/import'
import { prepareMainImport } from '../../src/ui/mainImportCgnld'

/**
 * Stage 8A — the app opens on the α ver.1 Formal Play UI; Ctrl+Shift+D toggles
 * to the former Developer Mode / Core play table and back, reading the same
 * App-owned session. The chord is ignored inside text fields and on key repeat.
 */

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn(() => `blob:s8a-${Math.random().toString(16).slice(2)}`),
    revokeObjectURL: vi.fn(),
  })
})
afterEach(() => {
  cleanup()
  document.body.querySelectorAll('[data-s8a-scratch]').forEach((n) => n.remove())
})

const toggleSurface = (target: Window | HTMLElement = window, extra: Record<string, unknown> = {}) =>
  fireEvent.keyDown(target, { key: 'D', ctrlKey: true, shiftKey: true, ...extra })

const onFormal = () => screen.queryByTestId('formal-play') !== null
const onDeveloper = () => screen.queryByTestId('board') !== null
const deckCount = () => screen.getByTestId('deck-count').textContent

// --- fixture (real Creator -> Playable -> .cgnld) ---------------------------

const runtime = (...ids: string[]): Partial<CreatorRuntime> => {
  let i = 0
  return { createUuid: () => ids[i++]!, now: () => new Date('2026-09-10T00:00:00.000Z') }
}
function fakePlayableRuntime(): Partial<PlayableCardRuntime> {
  const realPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )
  const undecodable = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 8,
    0, 0, 0, 8, 8, 2, 0, 0, 0, 1, 2, 3, 4,
  ])
  return {
    renderCard: async () => ({
      ok: true,
      blob: new Blob([undecodableModeRef.value ? undecodable : realPng], { type: 'image/png' }),
    }),
    createAssetId: () => `s8a-asset-${(assetSeq += 1)}`,
  }
}
let assetSeq = 0
const undecodableModeRef = { value: false }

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
async function makeCgnldFile(prefix: string, count: number, undecodable = false): Promise<File> {
  undecodableModeRef.value = undecodable
  const batch = fixtureSeq++
  const id = (n: number) => `7a7a0000-0000-4000-8000-${(batch * 100 + n).toString(16).padStart(12, '0')}`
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
  return new File([bytes.slice().buffer as ArrayBuffer], fileName, { type: 'application/octet-stream' })
}
const headerDecoder: CgnldImageDecoder = async (b, m) => {
  const d = readCgnldImageDimensions(b, m)
  if (!d) throw new Error('no dims')
  const realPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )
  const buf = Buffer.from(b)
  if (!(buf.length === realPng.length && buf.equals(realPng))) throw new Error('decode fail')
  return d
}
const jsdomPrepare = (file: Blob) => prepareMainImport(file, { decodeImage: headerDecoder })

function loadFormalDeck(file: File): void {
  fireEvent.change(screen.getByLabelText('デッキを読み込む'), { target: { files: [file] } })
}

// --- tests ----------------------------------------------------------------

describe('8A — surface toggle', () => {
  it('§1 the app opens on the Formal Play UI with a central "デッキを読み込む"', () => {
    render(<App />)
    expect(onFormal()).toBe(true)
    expect(onDeveloper()).toBe(false)
    expect(screen.getByRole('button', { name: 'デッキを読み込む' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Draw' })).toBeNull()
  })

  it('§2 §3 Ctrl+Shift+D toggles Formal ⇄ Developer', () => {
    render(<App />)
    expect(onFormal()).toBe(true)

    toggleSurface()
    expect(onDeveloper()).toBe(true)
    expect(screen.getByRole('button', { name: 'Draw' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Core play table' })).toBeTruthy()

    toggleSurface()
    expect(onFormal()).toBe(true)
    expect(onDeveloper()).toBe(false)
  })

  it('§4 the chord is ignored while an <input> is focused', () => {
    render(<App />)
    const input = screen.getByLabelText('デッキを読み込む') as HTMLInputElement
    input.focus()
    toggleSurface(input)
    expect(onFormal()).toBe(true)
  })

  it('§5a the chord is ignored while a <textarea> is focused', () => {
    render(<App />)
    const textarea = document.createElement('textarea')
    textarea.setAttribute('data-s8a-scratch', '')
    document.body.appendChild(textarea)
    textarea.focus()
    toggleSurface(textarea)
    expect(onFormal()).toBe(true)
  })

  it('§5b the chord is ignored while a contenteditable element is focused', () => {
    render(<App />)
    const editable = document.createElement('div')
    editable.setAttribute('data-s8a-scratch', '')
    editable.setAttribute('contenteditable', 'true')
    document.body.appendChild(editable)
    editable.focus()
    toggleSurface(editable)
    expect(onFormal()).toBe(true)
  })

  it('§6 a key auto-repeat does not toggle', () => {
    render(<App />)
    toggleSurface(window, { repeat: true })
    expect(onFormal()).toBe(true)
    // a real (non-repeat) press still works right after
    toggleSurface()
    expect(onDeveloper()).toBe(true)
  })
})

describe('8A — shared session across the toggle', () => {
  it('§7 a deck imported on the Formal surface is the same deck in Developer Mode', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('Shared', 3))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Imported .cgnld'))
    expect(deckCount()).toBe('3枚') // formal deck-count

    toggleSurface()
    expect(onDeveloper()).toBe(true)
    expect(deckCount()).toBe('3 cards') // same session — not re-created (Developer's own wording, unchanged by Stage 8L)
  })

  it('§8 a Draw in Developer Mode survives the round trip back to Formal', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('Trip', 4))
    await waitFor(() => expect(deckCount()).toBe('4枚'))

    toggleSurface()
    fireEvent.click(screen.getByRole('button', { name: 'Draw' }))
    expect(deckCount()).toBe('3 cards') // Developer's own wording, unchanged by Stage 8L

    toggleSurface()
    expect(onFormal()).toBe(true)
    expect(deckCount()).toBe('3枚') // Draw not lost
  })
})

describe('8A — Stage 7 import pipeline reused on the Formal surface', () => {
  it('§9 a warning-free .cgnld imports straight away', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    expect(screen.queryByTestId('formal-deck-loaded')).toBeNull()
    loadFormalDeck(await makeCgnldFile('Valid', 5))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Imported .cgnld'))
    expect(screen.getByTestId('formal-deck-loaded')).toBeTruthy()
    expect(deckCount()).toBe('5枚')
    expect(screen.queryByTestId('import-warning-confirm')).toBeNull()
  })

  it('§10 a .cgnld with recoverable warnings shows the confirmation, then Continue seats it', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('Warn', 2, /* undecodable */ true))
    const panel = await screen.findByTestId('import-warning-confirm')
    expect(within(panel).getByTestId('import-warning-count').textContent).toContain('警告 2 件')
    expect(screen.queryByTestId('formal-deck-loaded')).toBeNull() // not auto-committed

    fireEvent.click(within(panel).getByRole('button', { name: 'このまま続行' }))
    await waitFor(() => expect(deckCount()).toBe('2枚'))
    expect(screen.queryByTestId('import-warning-confirm')).toBeNull()

    // Cancel path leaves the table untouched.
    // (fresh render)
    cleanup()
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('WarnCxl', 3, true))
    const panel2 = await screen.findByTestId('import-warning-confirm')
    fireEvent.click(within(panel2).getByRole('button', { name: 'キャンセル' }))
    expect(screen.queryByTestId('import-warning-confirm')).toBeNull()
    expect(screen.queryByTestId('formal-deck-loaded')).toBeNull()
    expect(screen.getByRole('button', { name: 'デッキを読み込む' })).toBeTruthy()
  })
})

describe('8A B-1 (Import overlay) — feedback / warning never sit in the outer normal flow', () => {
  it('the warning confirmation renders inside the board, and the board is the outer flow’s only child', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('OverlayStruct', 2, /* undecodable */ true))
    const panel = await screen.findByTestId('import-warning-confirm')
    const board = screen.getByTestId('formal-board')
    expect(board.contains(panel)).toBe(true)

    const formalPlay = screen.getByTestId('formal-play')
    expect(Array.from(formalPlay.children)).toEqual([board])

    // still fully operable after the move
    fireEvent.click(within(panel).getByRole('button', { name: 'このまま続行' }))
    await waitFor(() => expect(deckCount()).toBe('2枚'))
  })

  it('shows import success feedback overlaid on the board while the loaded deck is displayed', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('SuccessOverlay', 2))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Imported .cgnld'))

    const board = screen.getByTestId('formal-board')
    const feedback = screen.getByRole('alert')
    expect(board.contains(feedback)).toBe(true)
    expect(screen.getByTestId('formal-deck-loaded')).toBeTruthy()
    expect(screen.getAllByTestId('formal-board')).toHaveLength(1)
  })

  it('shows a hard-failure feedback overlaid on the board and keeps the Import entry usable for retry', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    const garbage = new File([new Uint8Array([1, 2, 3]).buffer], 'broken.cgnld', {
      type: 'application/octet-stream',
    })
    loadFormalDeck(garbage)
    const feedback = await screen.findByRole('alert')
    expect(feedback.textContent).toContain('INVALID_ARCHIVE')

    const board = screen.getByTestId('formal-board')
    expect(board.contains(feedback)).toBe(true)
    const loadButton = screen.getByRole('button', { name: 'デッキを読み込む' }) as HTMLButtonElement
    expect(loadButton.disabled).toBe(false)

    // retry with a valid file still works
    loadFormalDeck(await makeCgnldFile('RetryAfterFailure', 1))
    await waitFor(() => expect(screen.getByTestId('formal-deck-loaded')).toBeTruthy())
  })

  it('the Cancel path leaves the board structure intact and the Import entry usable', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('CancelOverlay', 1, true))
    const panel = await screen.findByTestId('import-warning-confirm')
    fireEvent.click(within(panel).getByRole('button', { name: 'キャンセル' }))
    expect(screen.queryByTestId('import-warning-confirm')).toBeNull()

    const board = screen.getByTestId('formal-board')
    const formalPlay = screen.getByTestId('formal-play')
    expect(Array.from(formalPlay.children)).toEqual([board])
    expect(screen.getByRole('button', { name: 'デッキを読み込む' })).toBeTruthy()
  })
})

describe('8A B-2 (Menu / Import overlay collision) — the overlay drops below the menu panel while it is open', () => {
  const overlay = () => screen.getByTestId('formal-import-overlay')
  const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'メニュー' }))

  it('A — menu open + warning: the overlay carries the menu-open class', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('MenuWarn', 1, /* undecodable */ true))
    await screen.findByTestId('import-warning-confirm')
    openMenu()
    expect(screen.getByTestId('formal-menu-panel')).toBeTruthy()
    expect(overlay().className).toContain('menu-open')
  })

  it('B — menu closed + warning: default positioning (no menu-open class)', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('NoMenuWarn', 1, /* undecodable */ true))
    await screen.findByTestId('import-warning-confirm')
    expect(screen.queryByTestId('formal-menu-panel')).toBeNull()
    expect(overlay().className).not.toContain('menu-open')
  })

  it('C — menu open + success feedback: the overlay carries the menu-open class', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    openMenu()
    loadFormalDeck(await makeCgnldFile('MenuSuccess', 1))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Imported .cgnld'))
    expect(screen.getByTestId('formal-menu-panel')).toBeTruthy()
    expect(overlay().className).toContain('menu-open')
  })

  it('D — menu open + hard failure: the overlay carries the menu-open class and retry still works', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    openMenu()
    const garbage = new File([new Uint8Array([1, 2, 3]).buffer], 'broken.cgnld', {
      type: 'application/octet-stream',
    })
    loadFormalDeck(garbage)
    await screen.findByRole('alert')
    expect(screen.getByTestId('formal-menu-panel')).toBeTruthy()
    expect(overlay().className).toContain('menu-open')

    loadFormalDeck(await makeCgnldFile('MenuRetry', 1))
    await waitFor(() => expect(screen.getByTestId('formal-deck-loaded')).toBeTruthy())
  })
})

describe('8A — Creator entry from the Formal surface', () => {
  it('§11 the Formal surface can open the Deck Creator and return', () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Deck Creator' }))
    fireEvent.click(screen.getByRole('button', { name: '新しいデッキ' }))
    expect(screen.getByRole('region', { name: 'Card list' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Core play table' }))
    expect(onFormal()).toBe(true)
  })
})

describe('8A hands-on UX fix — no dedicated header, Play-Area-overlay menu', () => {
  it('renders no dedicated app header above the board', () => {
    render(<App />)
    expect(screen.queryByText('T-CGNL α ver.1')).toBeNull()
  })

  it('shows a menu button overlaid on the board, top-left, and it is not a dead button', () => {
    render(<App />)
    const board = screen.getByTestId('formal-board')
    const menuButton = within(board).getByRole('button', { name: 'メニュー' })
    expect(menuButton).toBeTruthy()
    expect(screen.queryByTestId('formal-menu-panel')).toBeNull()

    fireEvent.click(menuButton)
    expect(screen.getByTestId('formal-menu-panel')).toBeTruthy()

    fireEvent.click(menuButton)
    expect(screen.queryByTestId('formal-menu-panel')).toBeNull()
  })

  it('keeps the menu button visible after a deck is loaded', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('MenuAfterLoad', 2))
    await waitFor(() => expect(screen.getByTestId('formal-deck-loaded')).toBeTruthy())
    expect(
      within(screen.getByTestId('formal-board')).getByRole('button', { name: 'メニュー' }),
    ).toBeTruthy()
  })
})

describe('8A hands-on UX fix — empty state wording and actions', () => {
  it('shows the "デッキが読み込まれていません" heading, hint, and both actions', () => {
    render(<App />)
    expect(screen.getByRole('heading', { name: 'デッキが読み込まれていません' })).toBeTruthy()
    expect(screen.getByText('デッキを読み込むか、Deck Creatorで作成してください')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'デッキを読み込む' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Deck Creator' })).toBeTruthy()
  })

  it('hides the empty state once a deck is loaded', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('EmptyGone', 1))
    await waitFor(() => expect(screen.getByTestId('formal-deck-loaded')).toBeTruthy())
    expect(screen.queryByRole('heading', { name: 'デッキが読み込まれていません' })).toBeNull()
  })
})

/**
 * B-1 — the 16:9 board must keep its ratio on wide/short viewports too. jsdom
 * can't compute layout, so this pins the CSS contract that makes it hold; the
 * real-pixel ratio is checked in the browser hands-on.
 */
describe('8A B-1 — .formal-board keeps 16:9 under a viewport-height budget', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')
  const rule = (css.match(/\.formal-board\s*\{([^}]*)\}/)?.[1] ?? '').replace(/\s+/g, ' ').trim()

  it('declares aspect-ratio: 16 / 9', () => {
    expect(rule).toMatch(/aspect-ratio:\s*16\s*\/\s*9/)
  })

  it('clamps the WIDTH by a viewport-height budget (not a height-only clamp)', () => {
    // width is min()'d against a vh * 16 / 9 term so height derives from width.
    expect(rule).toMatch(/width:\s*min\([^;]*vh[^;]*\*\s*16\s*\/\s*9/)
    expect(rule).not.toMatch(/max-height\s*:/)
  })
})

/**
 * Final hands-on polish — no reserved safety margin: the board's height budget
 * is the full viewport (100vh, not 92vh), and the outer `.formal-play`
 * container reserves no padding, so the board can reach the true maximum size
 * for the current window. Overlay UI (the menu) must not shrink the budget.
 */
describe('8A final polish — no 92vh safety margin, no outer padding', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')
  const boardRule = (css.match(/\.formal-board\s*\{([^}]*)\}/)?.[1] ?? '').replace(/\s+/g, ' ').trim()
  const playRule = (css.match(/\.formal-play\s*\{([^}]*)\}/)?.[1] ?? '').replace(/\s+/g, ' ').trim()

  it('the board height budget is 100vh, not a smaller reserved margin', () => {
    expect(boardRule).toMatch(/width:\s*min\([^;]*calc\(100vh\s*\*\s*16\s*\/\s*9\)/)
    expect(boardRule).not.toMatch(/92vh/)
    expect(boardRule).toMatch(/aspect-ratio:\s*16\s*\/\s*9/)
  })

  it('the Formal container reserves no outer padding', () => {
    expect(playRule).toMatch(/padding:\s*0\b/)
  })
})

/**
 * Final hands-on polish — the Import and Deck Creator empty-state buttons must
 * share one sizing rule (height / padding / font-size), so only color tells
 * Primary from Secondary apart, not physical size.
 */
describe('8A final polish — empty-state buttons share one size rule', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')

  it('.formal-load-deck and .formal-creator-entry are declared together in one rule', () => {
    const shared = css.match(/\.formal-load-deck,\s*\n?\s*\.formal-creator-entry\s*\{([^}]*)\}/)
    expect(shared).toBeTruthy()
    const declarations = (shared?.[1] ?? '').replace(/\s+/g, ' ').trim()
    expect(declarations).toMatch(/height:/)
    expect(declarations).toMatch(/padding:/)
    expect(declarations).toMatch(/font-size:/)
  })

  it('renders both empty-state buttons with the shared sizing class', () => {
    render(<App />)
    const loadButton = screen.getByRole('button', { name: 'デッキを読み込む' })
    const creatorButton = screen.getByRole('button', { name: 'Deck Creator' })
    expect(loadButton.className).toContain('formal-load-deck')
    expect(creatorButton.className).toContain('formal-creator-entry')
  })
})

/**
 * B-2 — real separation, not a z-index cover-up: while the menu panel is
 * open the import overlay moves to a distinct, lower region instead of
 * sharing the menu panel's — both stay reachable at once.
 */
describe('8A B-2 — .formal-import-overlay.menu-open moves to a distinct region', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')
  const defaultRule = (
    css.match(/\.formal-import-overlay\s*\{([^}]*)\}/)?.[1] ?? ''
  )
    .replace(/\s+/g, ' ')
    .trim()
  const menuOpenRule = (
    css.match(/\.formal-import-overlay\.menu-open\s*\{([^}]*)\}/)?.[1] ?? ''
  )
    .replace(/\s+/g, ' ')
    .trim()

  it('declares a .menu-open variant with a different top offset than the default', () => {
    expect(menuOpenRule).toMatch(/top:\s*\d/)
    expect(defaultRule).toMatch(/top:\s*\d/)
    const defaultTop = defaultRule.match(/top:\s*(\d+)px/)?.[1]
    const menuOpenTop = menuOpenRule.match(/top:\s*(\d+)px/)?.[1]
    expect(defaultTop).toBeTruthy()
    expect(menuOpenTop).toBeTruthy()
    expect(Number(menuOpenTop)).toBeGreaterThan(Number(defaultTop))
  })

  it('does not rely on z-index alone (no z-index override in the .menu-open rule)', () => {
    expect(menuOpenRule).not.toMatch(/z-index/)
  })
})
