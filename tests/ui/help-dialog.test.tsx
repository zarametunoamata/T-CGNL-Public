/** @vitest-environment jsdom */
/// <reference types="node" />

import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../src/App'
import { applyOperation, type CoreOperation, type InstanceId } from '../../src/core'
import { createDemoSession, reduceDemoSession, type DemoSessionState } from '../../src/ui/demoSession'
import { FormalPlaySurface } from '../../src/ui/FormalPlaySurface'
import { createDefaultFormalDeckView } from '../../src/ui/formalDeckView'
import { createDefaultFormalSettings } from '../../src/ui/formalSettings'
import { createDefaultFormalView } from '../../src/ui/formalView'

/**
 * The in-app user guide. It must open from both surfaces, leave everything
 * underneath exactly as it was, and only name controls that really exist.
 */

const onSettingsOpenChange = vi.fn()

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 1280, height: 720, left: 0, top: 0, right: 1280, bottom: 720, x: 0, y: 0,
  } as DOMRect)
  onSettingsOpenChange.mockClear()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const button = (name: string): HTMLButtonElement => screen.getByRole('button', { name })
const press = (name: string): void => void fireEvent.click(button(name))
const guide = (): HTMLElement => screen.getByRole('dialog', { name: '使い方' })
const guideOpen = (): boolean => screen.queryByRole('dialog', { name: '使い方' }) !== null
const closeGuide = (): void => press('✕ 閉じる')

// --- play table --------------------------------------------------------------

let latest: DemoSessionState

function Table({ importPending = false }: { readonly importPending?: boolean }) {
  const [session, setSession] = useState(latest)
  const [deckView, setDeckView] = useState(createDefaultFormalDeckView())
  const [view, setView] = useState(createDefaultFormalView())
  const [slots, setSlots] = useState<Readonly<Record<string, number>>>({})
  const [stack, setStack] = useState<readonly InstanceId[]>([])
  const [settings, setSettings] = useState(createDefaultFormalSettings())
  return (
    <FormalPlaySurface
      session={session}
      run={(operation: CoreOperation) =>
        setSession((current) => (latest = reduceDemoSession(current, operation)))
      }
      deckLoaded
      deckView={deckView}
      onDeckViewChange={setDeckView}
      boardCardSlots={slots}
      onBoardCardSlotsChange={setSlots}
      drawSpawnStack={stack}
      onDrawSpawnStackChange={setStack}
      onDeckBrowserOpenChange={() => {}}
      settings={settings}
      onSettingsChange={setSettings}
      onSettingsOpenChange={onSettingsOpenChange}
      view={view}
      onViewChange={setView}
      onOpenCreator={() => {}}
      importPending={importPending}
      importFeedback={null}
      importFileName={null}
      importConfirm={null}
      onImportFile={() => {}}
      onImportContinue={() => {}}
      onImportCancel={() => {}}
    />
  )
}

function renderTable(importPending = false): string {
  const drawn = applyOperation(createDemoSession().table, {
    type: 'drawTopCard',
    boardPosition: { x: 300, y: 200 },
  })
  if (!drawn.ok) throw new Error(drawn.error.code)
  latest = { ...createDemoSession(), table: drawn.state }
  render(<Table importPending={importPending} />)
  return Object.keys(latest.table.boardCards)[0]
}
function openFromMenu(): void {
  press('メニュー')
  fireEvent.click(screen.getByRole('menuitem', { name: '使い方' }))
}

describe('play table', () => {
  it('opens from the menu and leaves the board, selection and view untouched', () => {
    const id = renderTable()
    const card = screen.getByTestId(`formal-board-card-${id}`)
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 300, clientY: 200 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: 300, clientY: 200 })
    press('ズームイン')
    // Everything drawn on the board: positions, sizes, selection and the camera.
    const board = screen.getByTestId('formal-view-transform')
    const before = { table: latest.table, board: board.outerHTML }

    openFromMenu()
    expect(guideOpen()).toBe(true)
    expect(screen.queryByTestId('formal-menu-panel')).toBeNull()
    closeGuide()

    expect(guideOpen()).toBe(false)
    expect({ table: latest.table, board: board.outerHTML }).toEqual(before)
    expect(screen.getByTestId(`formal-board-card-${id}`)).toBe(card)
    expect(document.activeElement).toBe(button('メニュー'))
  })

  it('blocks play input behind it, and play works again after closing', () => {
    const id = renderTable()
    const { table } = latest
    openFromMenu()

    expect(button('1枚引く').disabled).toBe(true)
    fireEvent.doubleClick(screen.getByTestId('formal-deck-object'))
    fireEvent.doubleClick(screen.getByTestId(`formal-board-card-${id}`))
    fireEvent.pointerDown(screen.getByTestId(`formal-board-card-${id}`), { button: 0, pointerId: 1 })
    expect(latest.table).toBe(table)
    expect(screen.queryByTestId('formal-card-detail')).toBeNull()

    closeGuide()
    press('1枚引く')
    expect(Object.keys(latest.table.boardCards)).toHaveLength(2)
  })

  it('keeps its keys to itself: Escape closes only the guide, Space is not taken for panning', () => {
    renderTable()
    openFromMenu()
    const seen = vi.fn()
    window.addEventListener('keydown', seen)
    // `fireEvent` returns false when something cancelled the key's own action (scrolling here).
    expect(fireEvent.keyDown(document.activeElement!, { key: ' ', code: 'Space' })).toBe(true)
    fireEvent.keyDown(document.activeElement!, { key: 'D', ctrlKey: true, shiftKey: true })
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(guideOpen()).toBe(false)
    expect(seen).not.toHaveBeenCalled()

    fireEvent.keyDown(document.body, { key: 'a' })
    expect(seen).toHaveBeenCalledTimes(1)
    window.removeEventListener('keydown', seen)
  })

  it('tells App a modal is open, and cannot be opened while a deck is being imported', () => {
    renderTable()
    openFromMenu()
    expect(onSettingsOpenChange).toHaveBeenLastCalledWith(true)
    closeGuide()
    expect(onSettingsOpenChange).toHaveBeenLastCalledWith(false)
    cleanup()

    renderTable(true)
    press('メニュー')
    expect(screen.getByRole<HTMLButtonElement>('menuitem', { name: '使い方' }).disabled).toBe(true)
  })

  it('is offered on the first screen, before any deck is loaded', () => {
    render(<App />)
    press('使い方')
    expect(guideOpen()).toBe(true)
    closeGuide()
    expect(document.activeElement).toBe(button('使い方'))
    expect(button('デッキを読み込む')).toBeTruthy()
  })
})

// --- Deck Creator --------------------------------------------------------------

function openCreatorCard(): void {
  render(<App />)
  press('Deck Creator')
  press('新しいデッキ')
  press('カードを追加')
}

describe('Deck Creator', () => {
  it('leaves the deck, the unconfirmed deck name and the current screen untouched', () => {
    openCreatorCard()
    fireEvent.change(screen.getByLabelText('カード名 1'), { target: { value: '火の竜' } })
    fireEvent.change(screen.getByLabelText('デッキ名'), { target: { value: '未確定の名前' } })
    press('使い方')
    expect(guideOpen()).toBe(true)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(guideOpen()).toBe(false)

    expect(screen.getByLabelText<HTMLInputElement>('カード名 1').value).toBe('火の竜')
    expect(screen.getByLabelText<HTMLInputElement>('デッキ名').value).toBe('未確定の名前')
    expect(document.activeElement).toBe(button('使い方'))
  })

  it('keeps a template edit that has not been applied yet', () => {
    openCreatorCard()
    press('テンプレートを追加')
    // Adding may stay on the list; the editor opens from the row's own 編集.
    if (!screen.queryByLabelText('テンプレート名')) {
      fireEvent.click(
        within(document.querySelector<HTMLElement>('.creator-template-table')!).getByRole('button', { name: '編集' }),
      )
    }
    const name = screen.getByLabelText<HTMLInputElement>('テンプレート名')
    fireEvent.change(name, { target: { value: '適用前' } })
    expect(screen.getByTestId('creator-unsaved').dataset.templateDraftDirty).toBe('true')

    press('使い方')
    closeGuide()
    expect(screen.getByLabelText('テンプレート名')).toBe(name)
    expect(name.value).toBe('適用前')
    expect(screen.getByTestId('creator-unsaved').dataset.templateDraftDirty).toBe('true')
  })
})

// --- the guide itself ------------------------------------------------------------

describe('guide', () => {
  beforeEach(() => {
    render(<App />)
    press('使い方')
  })

  it('has the nine sections, each reachable from the contents and back', () => {
    const titles = [
      'TCGNLとは',
      'はじめての手順',
      'PC版の操作一覧',
      'スマートフォン版の操作一覧',
      'Deck Creatorの使い方',
      'ファイル形式の違い',
      'データの保存場所とバックアップ',
      '対応端末と既知の制約',
      'GitHubリポジトリ',
    ]
    const contents = within(guide()).getByRole('navigation', { name: '目次' })
    expect(within(contents).getAllByRole('button').map((item) => item.textContent)).toEqual(titles)
    titles.forEach((title, index) => {
      fireEvent.click(within(contents).getByRole('button', { name: title }))
      const section = document.activeElement as HTMLElement
      expect(within(section).getByRole('heading', { level: 3 }).textContent).toBe(`${index + 1}. ${title}`)
      fireEvent.click(within(section).getByRole('button', { name: '↑ 目次へ戻る' }))
      expect(document.activeElement).toBe(contents)
    })
  })

  it('states what is not supported, not saved and not verified', () => {
    const text = guide().textContent ?? ''
    expect(text).toContain('オンライン対戦には対応していません。')
    expect(text).toContain('対戦卓の盤面は自動保存されません。')
    expect(text).toMatch(/Android実機では未検証/)
  })

  it('links to the repository in a new tab, so the page itself is never left', () => {
    const links = within(guide()).getAllByRole<HTMLAnchorElement>('link')
    expect(links.map((link) => link.href)).toEqual(['https://github.com/zarametunoamata/T-CGNL-Public'])
    expect(links[0].target).toBe('_blank')
    expect(links[0].rel).toBe('noreferrer')
  })

  it('keeps Tab inside', () => {
    const close = button('✕ 閉じる')
    const last = within(guide()).getAllByRole('button', { name: '↑ 目次へ戻る' }).at(-1)!
    last.focus()
    fireEvent.keyDown(last, { key: 'Tab' })
    expect(document.activeElement).toBe(close)
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(last)
  })

  it('only quotes labels that exist in the app', () => {
    const root = resolve(import.meta.dirname, '../../src/ui')
    const source = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.tsx?$/.test(file) && !file.startsWith('help'))
      .map((file) => readFileSync(join(root, file), 'utf8').replace(/^\s*(\/\/|\/?\*).*$/gm, ''))
      .join('\n')
    const quoted = new Set([...(guide().textContent ?? '').matchAll(/「([^」]+)」/g)].map((match) => match[1]))
    expect(quoted.size).toBeGreaterThan(25)
    expect([...quoted].filter((label) => !source.includes(label))).toEqual([])
  })
})
