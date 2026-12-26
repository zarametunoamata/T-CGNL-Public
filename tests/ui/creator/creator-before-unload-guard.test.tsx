/** @vitest-environment jsdom */
/// <reference types="node" />

import { Blob as NodeBlob } from 'node:buffer'
import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor as rtlWaitFor,
  within,
} from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { CreatorRuntime } from '../../../src/creator'
import App from '../../../src/App'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import { useBeforeUnloadGuard } from '../../../src/ui/creator/useBeforeUnloadGuard'
import { useCommittableSession } from './sessionHarness'
import { createFakeDeckLibrary, makeLibraryRecord } from './fakeDeckLibrary'

// These specs drive real `.cgnlp` serialisation / import through the Library, so
// the async settle can be slow under a loaded full-suite run — use a generous
// default everywhere.
const waitFor: typeof rtlWaitFor = (cb, options) =>
  rtlWaitFor(cb, { timeout: 8000, ...options })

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

/** Fire a cancelable beforeunload and report whether a listener blocked it. */
function dispatchBeforeUnload(): { prevented: boolean } {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return { prevented: event.defaultPrevented }
}

// ---------------------------------------------------------------------------
// The hook in isolation (mechanism: §10 §11 §12 §13 §28 §29 §36 §37)
// ---------------------------------------------------------------------------

describe('useBeforeUnloadGuard — listener mechanism', () => {
  it('§28 — inactive: no listener, a beforeunload is not prevented', () => {
    renderHook(({ active }) => useBeforeUnloadGuard(active), {
      initialProps: { active: false },
    })
    expect(dispatchBeforeUnload().prevented).toBe(false)
  })

  it('§29 §12 — active: prevents the event and sets the legacy returnValue', () => {
    renderHook(({ active }) => useBeforeUnloadGuard(active), {
      initialProps: { active: true },
    })
    // Capture returnValue with a plain accessor (jsdom's legacy one coerces).
    const event = new Event('beforeunload', { cancelable: true })
    let returnValueSet: unknown
    Object.defineProperty(event, 'returnValue', {
      configurable: true,
      get: () => returnValueSet,
      set: (value) => {
        returnValueSet = value
      },
    })
    const preventSpy = vi.spyOn(event, 'preventDefault')
    window.dispatchEvent(event)

    expect(preventSpy).toHaveBeenCalledTimes(1)
    expect(returnValueSet).toBe('')
  })

  it('§10 — detaches as soon as active goes false', () => {
    const { rerender } = renderHook(({ active }) => useBeforeUnloadGuard(active), {
      initialProps: { active: true },
    })
    expect(dispatchBeforeUnload().prevented).toBe(true)

    rerender({ active: false })
    expect(dispatchBeforeUnload().prevented).toBe(false)
  })

  it('§11 §36 — removes the listener on unmount', () => {
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const { unmount } = renderHook(({ active }) => useBeforeUnloadGuard(active), {
      initialProps: { active: true },
    })
    unmount()
    expect(removeSpy).toHaveBeenCalledWith('beforeunload', expect.any(Function))
    expect(dispatchBeforeUnload().prevented).toBe(false)
  })

  it('§37 — toggling active many times never stacks duplicate listeners', () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const { rerender } = renderHook(({ active }) => useBeforeUnloadGuard(active), {
      initialProps: { active: false },
    })
    for (const active of [true, false, true, false, true]) rerender({ active })

    const added = addSpy.mock.calls.filter(([type]) => type === 'beforeunload').length
    const removed = removeSpy.mock.calls.filter(([type]) => type === 'beforeunload').length
    expect(added - removed).toBe(1) // exactly one live listener

    // And it still only cancels once.
    let cancels = 0
    const event = new Event('beforeunload', { cancelable: true })
    Object.defineProperty(event, 'preventDefault', {
      value: () => {
        cancels += 1
      },
    })
    window.dispatchEvent(event)
    expect(cancels).toBe(1)
  })
})

function queueRuntime(): Partial<CreatorRuntime> {
  let index = 0
  return {
    createUuid: () => {
      const n = (index++).toString(16).padStart(12, '0')
      return `0b0b0b0b-0000-4000-8000-${n}`
    },
    now: () => new Date('2026-09-07T09:00:00.000Z'),
  }
}

const deckListRegion = () => screen.getByRole('region', { name: 'Deck list' })
const cardListRegion = () => screen.getByRole('region', { name: 'Card list' })

/**
 * Poll a fresh beforeunload until the guard reaches the expected state. The
 * `beforeunload` listener is added/removed in a passive effect, so it can lag one
 * commit behind, and the flows under test have async (`.cgnlp`) tails; retrying
 * absorbs both.
 */
async function expectGuard(armed: boolean): Promise<void> {
  await waitFor(() => expect(dispatchBeforeUnload().prevented).toBe(armed))
}

function libraryRow(name: string): HTMLElement {
  const row = within(deckListRegion()).getByText(name).closest('li')
  if (!row) throw new Error(`no library row for ${name}`)
  return row
}

// ---------------------------------------------------------------------------
// Standalone CreatorApp keeps a self-owned fallback guard (§26)
// ---------------------------------------------------------------------------

describe('CreatorApp standalone — owns its own leave guard with no persistent owner', () => {
  it('arms the native guard while the (unregistered) session is unsaved', () => {
    function Standalone() {
      const { session, commitSession } = useCommittableSession()
      return (
        <CreatorApp session={session} commitSession={commitSession} runtime={queueRuntime()} />
      )
    }
    render(<Standalone />)
    // No `onActiveLibraryIdChange` prop → CreatorApp owns the guard; a fresh
    // session is unregistered → unsaved → armed.
    expect(dispatchBeforeUnload().prevented).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Owned by App: the guard outlives a Creator/Play surface switch (Blocking 2)
// §27–§34
// ---------------------------------------------------------------------------

const enterCreator = () => fireEvent.click(screen.getByRole('button', { name: 'Deck Creator' }))
const backToPlay = () => fireEvent.click(screen.getByRole('button', { name: 'Core play table' }))
const onPlayTable = () => screen.queryByRole('button', { name: 'Draw' }) !== null

async function awaitLibraryReadyApp(): Promise<void> {
  await waitFor(() => {
    const region = deckListRegion()
    const settled =
      within(region).queryByTestId('deck-library-empty') !== null ||
      region.querySelector('.creator-library-rows') !== null
    expect(settled).toBe(true)
  }, { timeout: 4000 })
}

async function openStoredDeckApp(name: string): Promise<void> {
  await waitFor(() => expect(within(deckListRegion()).getByText(name)).toBeTruthy(), { timeout: 4000 })
  fireEvent.click(within(libraryRow(name)).getByRole('button', { name: '編集' }))
  // A workspace with unsaved work prompts first; a fresh start opens straight in.
  await waitFor(
    () =>
      expect(
        screen.queryByRole('dialog') !== null ||
          screen.queryByRole('region', { name: 'Card list' }) !== null,
      ).toBe(true),
    { timeout: 4000 },
  )
  if (screen.queryByRole('dialog')) {
    fireEvent.click(screen.getByRole('button', { name: '保存しない' }))
  }
  await waitFor(() => expect(cardListRegion()).toBeTruthy(), { timeout: 4000 })
}

describe('App — beforeunload guard survives Creator ⇄ Play (Blocking 2)', () => {
  it('§27 — a dirty Creator session still prompts after moving to the Play Table', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A' }))
    render(<App initialSurface="developer" deckLibraryRepository={repo} />)

    enterCreator()
    await awaitLibraryReadyApp()
    await openStoredDeckApp('Deck A')
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))

    backToPlay()
    expect(onPlayTable()).toBe(true)
    await expectGuard(true)
  })

  it('§28 — a freshly created unregistered deck prompts from the Play Table', async () => {
    render(<App initialSurface="developer" deckLibraryRepository={createFakeDeckLibrary()} />)
    enterCreator()
    await awaitLibraryReadyApp()
    // No workspace yet -> no prompt. Start one explicitly.
    backToPlay()
    await expectGuard(false)

    enterCreator()
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '新しいデッキ' }))
    await waitFor(() => expect(cardListRegion()).toBeTruthy(), { timeout: 4000 })
    backToPlay()

    expect(onPlayTable()).toBe(true)
    await expectGuard(true)
  })

  it('§29 — a clean, registered deck does not prompt from the Play Table', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A' }))
    render(<App initialSurface="developer" deckLibraryRepository={repo} />)

    enterCreator()
    await awaitLibraryReadyApp()
    await openStoredDeckApp('Deck A')
    backToPlay()

    expect(onPlayTable()).toBe(true)
    await expectGuard(false)
  })

  it('§30 — saving an unregistered deck to the Library clears the Play-Table prompt', async () => {
    const repo = createFakeDeckLibrary()
    render(<App initialSurface="developer" deckLibraryRepository={repo} />)

    enterCreator()
    await awaitLibraryReadyApp()
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '新しいデッキ' }))
    await waitFor(() => expect(cardListRegion()).toBeTruthy(), { timeout: 4000 })
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    fireEvent.click(within(screen.getByRole('region', { name: 'Actions' })).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(repo.records()).toHaveLength(1))

    backToPlay()
    expect(onPlayTable()).toBe(true)
    await expectGuard(false)
  })

  it('§31 — a failed Library save keeps the Play-Table prompt', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A' }))
    render(<App initialSurface="developer" deckLibraryRepository={repo} />)

    enterCreator()
    await awaitLibraryReadyApp()
    await openStoredDeckApp('Deck A')
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))

    repo.setFail('put', 'LIBRARY_WRITE_FAILED')
    fireEvent.click(within(screen.getByRole('region', { name: 'Actions' })).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('保存に失敗'))

    backToPlay()
    expect(onPlayTable()).toBe(true)
    await expectGuard(true)
  })

  it('§33 — repeated Creator ⇄ Play round-trips never stack beforeunload listeners', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    render(<App initialSurface="developer" deckLibraryRepository={createFakeDeckLibrary()} />)

    enterCreator()
    await awaitLibraryReadyApp()
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '新しいデッキ' }))
    await waitFor(() => expect(cardListRegion()).toBeTruthy(), { timeout: 4000 })

    for (let i = 0; i < 4; i += 1) {
      backToPlay()
      expect(onPlayTable()).toBe(true)
      enterCreator()
      await awaitLibraryReadyApp() // CreatorApp remounts on the Library each trip
    }
    backToPlay()

    const added = addSpy.mock.calls.filter(([type]) => type === 'beforeunload').length
    const removed = removeSpy.mock.calls.filter(([type]) => type === 'beforeunload').length
    expect(added - removed).toBe(1) // exactly one live listener throughout
    await expectGuard(true) // the unregistered workspace persists across every trip
  })

  it('§34 — unmounting the whole App removes the beforeunload listener', async () => {
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const { unmount } = render(<App initialSurface="developer" deckLibraryRepository={createFakeDeckLibrary()} />)
    enterCreator()
    await awaitLibraryReadyApp()
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '新しいデッキ' }))
    await waitFor(() => expect(cardListRegion()).toBeTruthy(), { timeout: 4000 })
    await expectGuard(true) // unregistered workspace → guard armed

    unmount()
    expect(removeSpy).toHaveBeenCalledWith('beforeunload', expect.any(Function))
    expect(dispatchBeforeUnload().prevented).toBe(false)
  })
})
