/** @vitest-environment jsdom */

import { useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CoreOperation, InstanceId } from '../../src/core'
import { FormalPlaySurface } from '../../src/ui/FormalPlaySurface'
import { createDemoSession, reduceDemoSession, type DemoSessionState } from '../../src/ui/demoSession'
import { createDefaultFormalDeckView } from '../../src/ui/formalDeckView'
import { createDefaultFormalSettings } from '../../src/ui/formalSettings'
import { createDefaultFormalView } from '../../src/ui/formalView'

/** 設定「ドロー時のカードの向き」 — every way to draw must obey it, and nothing else may change. */

let touch = false
let latest: DemoSessionState

beforeEach(() => {
  touch = false
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 800, height: 450, left: 0, top: 0, right: 800, bottom: 450, x: 0, y: 0,
  } as DOMRect)
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return touch
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function Harness() {
  const [session, setSession] = useState(latest)
  const [deckView, setDeckView] = useState(createDefaultFormalDeckView())
  const [view, setView] = useState(createDefaultFormalView())
  const [slots, setSlots] = useState<Readonly<Record<string, number>>>({})
  const [stack, setStack] = useState<readonly InstanceId[]>([])
  const [settings, setSettings] = useState(createDefaultFormalSettings())
  return (
    <FormalPlaySurface
      session={session}
      run={(operation: CoreOperation) => {
        setSession((current) => {
          latest = reduceDemoSession(current, operation)
          return latest
        })
      }}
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
      onSettingsOpenChange={() => {}}
      view={view}
      onViewChange={setView}
      onOpenCreator={() => {}}
      importPending={false}
      importFeedback={null}
      importFileName={null}
      importConfirm={null}
      onImportFile={() => {}}
      onImportContinue={() => {}}
      onImportCancel={() => {}}
    />
  )
}

function renderPlay(): void {
  latest = createDemoSession()
  render(<Harness />)
}

const deckIds = (): readonly InstanceId[] => latest.table.deck?.instanceIds ?? []
const deckObject = (): HTMLElement => screen.getByTestId('formal-deck-object')

function openSettings(): void {
  fireEvent.click(screen.getByRole('button', { name: 'メニュー' }))
  fireEvent.click(screen.getByTestId('formal-menu-settings'))
}
function chooseFace(label: '裏向き' | '表向き'): void {
  openSettings()
  fireEvent.click(screen.getByRole('radio', { name: label }))
  fireEvent.click(screen.getByTestId('formal-settings-close'))
}
/** Runs one draw and returns the drawn card, after checking it was the old top and the rest kept their order. */
function drawnBy(action: () => void) {
  const before = deckIds()
  action()
  expect(deckIds()).toEqual(before.slice(1))
  return latest.table.boardCards[before[0]]
}

const byButton = (): void => void fireEvent.click(screen.getByTestId('formal-draw-button'))
const byDoubleClick = (): void => void fireEvent.doubleClick(deckObject())
function byDeckMenu(): void {
  fireEvent.click(screen.getByTestId('formal-touch-deck-button'))
  fireEvent.click(within(screen.getByTestId('formal-deck-context-menu')).getByRole('menuitem', { name: '1枚引く' }))
}
function byLongPressMenu(): void {
  fireEvent.contextMenu(deckObject())
  fireEvent.click(within(screen.getByTestId('formal-deck-context-menu')).getByRole('menuitem', { name: '1枚引く' }))
}

const paths = [
  ['PC: 1枚引く button', false, byButton],
  ['PC: Deck double-click', false, byDoubleClick],
  ['touch: 1枚引く button', true, byButton],
  ['touch: Deck double-tap', true, byDoubleClick],
  ['touch: 山札操作 menu', true, byDeckMenu],
  ['touch: menu opened on the Deck', true, byLongPressMenu],
] as const

describe('ドロー時のカードの向き', () => {
  it('offers 裏向き and 表向き, and starts at 裏向き', () => {
    renderPlay()
    openSettings()
    expect(screen.getByRole('heading', { name: 'ドロー時のカードの向き' })).toBeTruthy()
    expect((screen.getByRole('radio', { name: '裏向き' }) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByRole('radio', { name: '表向き' }) as HTMLInputElement).checked).toBe(false)
  })

  it.each(paths)('%s follows the setting both ways', (_, isTouch, draw) => {
    touch = isTouch
    renderPlay()
    expect(drawnBy(draw)).toMatchObject({ face: 'back', rotation: 0 })
    chooseFace('表向き')
    expect(drawnBy(draw)).toMatchObject({ face: 'front', rotation: 0 })
    chooseFace('裏向き')
    expect(drawnBy(draw)).toMatchObject({ face: 'back', rotation: 0 })
  })

  it('changing it leaves the board, the Deck order and the Deck itself alone', () => {
    renderPlay()
    byButton()
    const table = latest.table
    const deckHtml = deckObject().outerHTML
    chooseFace('表向き')
    expect(latest.table).toBe(table)
    expect(deckObject().outerHTML).toBe(deckHtml)
  })

  it('a face-up draw shows the card front and can still be flipped', () => {
    renderPlay()
    chooseFace('表向き')
    const drawn = drawnBy(byButton)
    const name = latest.table.cardContents[latest.table.cardInstances[drawn.instanceId].contentId].name
    const element = screen.getByTestId(`formal-board-card-${drawn.instanceId}`)
    expect(within(element).queryByText(name) ?? within(element).queryByRole('img', { name })).toBeTruthy()
    fireEvent.contextMenu(element)
    fireEvent.click(screen.getByRole('menuitem', { name: '表裏を切り替える' }))
    expect(latest.table.boardCards[drawn.instanceId].face).toBe('back')
  })

  it('does not affect 取り出す from 山札を見る', () => {
    touch = true
    renderPlay()
    chooseFace('表向き')
    const target = deckIds()[1]
    fireEvent.click(screen.getByTestId('formal-touch-deck-button'))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札を見る' }))
    fireEvent.click(screen.getByRole('button', { name: '見る' }))
    fireEvent.click(screen.getByTestId(`formal-deck-browser-card-${target}`))
    fireEvent.click(screen.getByRole('button', { name: '取り出す' }))
    expect(latest.table.boardCards[target].face).toBe('back')
  })
})
