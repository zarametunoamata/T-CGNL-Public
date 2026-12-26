/** @vitest-environment jsdom */

import { StrictMode, useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { asAssetId } from '../../src/core'
import type { CgnldRuntimeAsset } from '../../src/import'
import { FormalSettingsModal } from '../../src/ui/FormalSettingsModal'
import { createDefaultFormalSettings, type FormalSettings } from '../../src/ui/formalSettings'

/**
 * Stage 8E B-1 — async image completions used to spread the `settings` prop
 * captured before their `await`, silently reverting anything that changed
 * meanwhile (another field, the other image slot, or a whole Close→reopen).
 * These tests drive `loadSettingsImage` through a mock with fully
 * controllable, independently-resolvable promises — the exact "controlled
 * promise test as SSOT" §16 allows for races a real browser can't reliably
 * reproduce on demand.
 */
vi.mock('../../src/ui/formalSettings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/formalSettings')>()
  return { ...actual, loadSettingsImage: vi.fn() }
})

import { loadSettingsImage } from '../../src/ui/formalSettings'
const mockedLoad = vi.mocked(loadSettingsImage)

beforeAll(() => {
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn(() => `blob:b1-${Math.random().toString(16).slice(2)}`),
    revokeObjectURL: vi.fn(),
  })
})
afterEach(() => {
  cleanup()
  mockedLoad.mockReset()
})

function fakeAsset(id: string): CgnldRuntimeAsset {
  return Object.freeze({
    assetId: asAssetId(id),
    mimeType: 'image/png',
    width: 1,
    height: 1,
    bytes: new Uint8Array([1]),
  })
}

function dummyFile(name = 'x.png'): File {
  return new File([], name, { type: 'image/png' })
}

/** A promise this test can resolve/reject on demand, from outside the component under test. */
function controlledLoad(): {
  readonly promise: Promise<{ readonly ok: true; readonly asset: CgnldRuntimeAsset }>
  readonly resolve: (asset: CgnldRuntimeAsset) => void
} {
  let resolve!: (value: { readonly ok: true; readonly asset: CgnldRuntimeAsset }) => void
  const promise = new Promise<{ readonly ok: true; readonly asset: CgnldRuntimeAsset }>((res) => {
    resolve = res
  })
  return { promise, resolve: (asset) => resolve({ ok: true, asset }) }
}

/**
 * A minimal host: owns Settings state and open/closed like `FormalPlaySurface`
 * does, but without the Board/Deck machinery this suite has no need for.
 * `formal-settings-state` dumps just enough of the committed state (as JSON)
 * to assert on directly, decoupled from any particular presentation.
 */
function Harness() {
  const [open, setOpen] = useState(true)
  const [settings, setSettings] = useState<FormalSettings>(createDefaultFormalSettings())

  return (
    <div>
      <button type="button" data-testid="harness-reopen" onClick={() => setOpen(true)}>
        reopen
      </button>
      {open ? (
        <FormalSettingsModal settings={settings} onSettingsChange={setSettings} onClose={() => setOpen(false)} />
      ) : null}
      <pre data-testid="formal-settings-state">
        {JSON.stringify({
          frontDisplayMode: settings.frontDisplayMode,
          cardBorderMode: settings.cardBorderMode,
          cardBackColor: settings.cardBackColor,
          backgroundAssetId: settings.backgroundImage?.assetId ?? null,
          cardBackAssetId: settings.cardBackImage?.assetId ?? null,
        })}
      </pre>
    </div>
  )
}

function readState(): {
  frontDisplayMode: string
  cardBorderMode: string
  cardBackColor: string
  backgroundAssetId: string | null
  cardBackAssetId: string | null
} {
  return JSON.parse(screen.getByTestId('formal-settings-state').textContent ?? '{}')
}

function backgroundInput(): HTMLInputElement {
  return screen.getByLabelText('背景画像を選択') as HTMLInputElement
}
function cardBackInput(): HTMLInputElement {
  return screen.getByLabelText('裏面画像を選択') as HTMLInputElement
}

describe('8E B-1 — async settings merge safety', () => {
  it('A — a front-mode change during a pending background load survives the load', async () => {
    const { promise, resolve } = controlledLoad()
    mockedLoad.mockImplementationOnce(() => promise)
    render(<Harness />)

    fireEvent.change(backgroundInput(), { target: { files: [dummyFile()] } })
    fireEvent.click(screen.getByTestId('formal-settings-front-name'))
    expect(readState().frontDisplayMode).toBe('NAME') // applied immediately, not blocked by the pending load

    resolve(fakeAsset('bg-a'))
    await waitFor(() => expect(readState().backgroundAssetId).toBe('bg-a'))
    expect(readState().frontDisplayMode).toBe('NAME') // still NAME — not reverted by the completion
  })

  it('B — a border change during a pending background load survives the load', async () => {
    const { promise, resolve } = controlledLoad()
    mockedLoad.mockImplementationOnce(() => promise)
    render(<Harness />)

    fireEvent.change(backgroundInput(), { target: { files: [dummyFile()] } })
    fireEvent.click(screen.getByTestId('formal-settings-border-white'))

    resolve(fakeAsset('bg-b'))
    await waitFor(() => expect(readState().backgroundAssetId).toBe('bg-b'))
    expect(readState().cardBorderMode).toBe('WHITE')
  })

  it('C — concurrent background + card-back loads both survive, background resolving first', async () => {
    const bg = controlledLoad()
    const back = controlledLoad()
    mockedLoad.mockImplementationOnce(() => bg.promise)
    mockedLoad.mockImplementationOnce(() => back.promise)
    render(<Harness />)

    fireEvent.change(backgroundInput(), { target: { files: [dummyFile('bg.png')] } })
    fireEvent.change(cardBackInput(), { target: { files: [dummyFile('back.png')] } })

    bg.resolve(fakeAsset('bg-c1'))
    await waitFor(() => expect(readState().backgroundAssetId).toBe('bg-c1'))
    back.resolve(fakeAsset('back-c1'))
    await waitFor(() => expect(readState().cardBackAssetId).toBe('back-c1'))

    expect(readState().backgroundAssetId).toBe('bg-c1') // background survived the later back-image commit
  })

  it('C2 — concurrent background + card-back loads both survive, card-back resolving first', async () => {
    const bg = controlledLoad()
    const back = controlledLoad()
    mockedLoad.mockImplementationOnce(() => bg.promise)
    mockedLoad.mockImplementationOnce(() => back.promise)
    render(<Harness />)

    fireEvent.change(backgroundInput(), { target: { files: [dummyFile('bg.png')] } })
    fireEvent.change(cardBackInput(), { target: { files: [dummyFile('back.png')] } })

    back.resolve(fakeAsset('back-c2'))
    await waitFor(() => expect(readState().cardBackAssetId).toBe('back-c2'))
    bg.resolve(fakeAsset('bg-c2'))
    await waitFor(() => expect(readState().backgroundAssetId).toBe('bg-c2'))

    expect(readState().cardBackAssetId).toBe('back-c2') // card back survived the later background commit
  })

  it('D — a back-color change during a pending card-back load survives the load', async () => {
    const { promise, resolve } = controlledLoad()
    mockedLoad.mockImplementationOnce(() => promise)
    render(<Harness />)

    fireEvent.change(cardBackInput(), { target: { files: [dummyFile()] } })
    fireEvent.change(screen.getByTestId('formal-settings-back-color'), { target: { value: '#123456' } })
    expect(readState().cardBackColor).toBe('#123456')

    resolve(fakeAsset('back-d'))
    await waitFor(() => expect(readState().cardBackAssetId).toBe('back-d'))
    expect(readState().cardBackColor).toBe('#123456') // still the new color — untouched by the image commit
  })

  it('E — a stale background completion cannot overwrite what was set after Close→reopen', async () => {
    const stale = controlledLoad()
    mockedLoad.mockImplementationOnce(() => stale.promise)
    render(<Harness />)

    fireEvent.change(backgroundInput(), { target: { files: [dummyFile('a.png')] } })
    fireEvent.click(screen.getByTestId('formal-settings-close')) // unmounts the pending instance

    fireEvent.click(screen.getByTestId('harness-reopen')) // a brand-new FormalSettingsModal instance
    mockedLoad.mockImplementationOnce(async () => ({ ok: true, asset: fakeAsset('bg-b') }))
    fireEvent.change(backgroundInput(), { target: { files: [dummyFile('b.png')] } })
    await waitFor(() => expect(readState().backgroundAssetId).toBe('bg-b'))

    stale.resolve(fakeAsset('bg-a')) // the OLD (unmounted) instance's request finally settles
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(readState().backgroundAssetId).toBe('bg-b') // unchanged — the stale A was dropped
  })

  it('F — a stale card-back completion cannot overwrite what was set after Close→reopen', async () => {
    const stale = controlledLoad()
    mockedLoad.mockImplementationOnce(() => stale.promise)
    render(<Harness />)

    fireEvent.change(cardBackInput(), { target: { files: [dummyFile('a.png')] } })
    fireEvent.click(screen.getByTestId('formal-settings-close'))

    fireEvent.click(screen.getByTestId('harness-reopen'))
    mockedLoad.mockImplementationOnce(async () => ({ ok: true, asset: fakeAsset('back-b') }))
    fireEvent.change(cardBackInput(), { target: { files: [dummyFile('b.png')] } })
    await waitFor(() => expect(readState().cardBackAssetId).toBe('back-b'))

    stale.resolve(fakeAsset('back-a'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(readState().cardBackAssetId).toBe('back-b')
  })

  it('G — Remove stays disabled while a pick is pending (the fixed busy contract)', () => {
    const { promise } = controlledLoad()
    mockedLoad.mockImplementationOnce(() => promise)
    render(<Harness />)

    fireEvent.change(backgroundInput(), { target: { files: [dummyFile()] } })
    expect((screen.getByTestId('formal-settings-background-remove') as HTMLInputElement).disabled).toBe(true)
  })

  it('H — a dropped stale result never acquires (or leaks/double-revokes) an Object URL', async () => {
    const createObjectURL = vi.mocked(URL.createObjectURL)
    createObjectURL.mockClear()

    const stale = controlledLoad()
    mockedLoad.mockImplementationOnce(() => stale.promise)
    render(<Harness />)

    fireEvent.change(backgroundInput(), { target: { files: [dummyFile('a.png')] } })
    fireEvent.click(screen.getByTestId('formal-settings-close'))
    fireEvent.click(screen.getByTestId('harness-reopen'))
    mockedLoad.mockImplementationOnce(async () => ({ ok: true, asset: fakeAsset('bg-h') }))
    fireEvent.change(backgroundInput(), { target: { files: [dummyFile('b.png')] } })
    await waitFor(() => expect(readState().backgroundAssetId).toBe('bg-h'))
    expect(createObjectURL).toHaveBeenCalledTimes(1) // only B ever reached `RuntimeAssetImage`

    stale.resolve(fakeAsset('bg-a-stale'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    // A never got adopted, so it never acquired a URL in the first place —
    // nothing new to create, and nothing to (double-)revoke either.
    expect(createObjectURL).toHaveBeenCalledTimes(1)
  })

  /**
   * Regression guard for a real bug hands-on browser verification caught
   * (never reachable from a plain `render()`, since RTL doesn't wrap in
   * `StrictMode` by default, but the real app — `src/main.tsx` — does):
   * `aliveRef` was only ever set to `true` once, by `useRef(true)`. In dev
   * StrictMode, React deliberately mounts, cleans up, and re-mounts a
   * component once; that synthetic cleanup flipped `aliveRef.current` to
   * `false` immediately, and NOTHING ever set it back — every completion for
   * the rest of the component's real lifetime then looked "stale" and was
   * silently dropped (input stuck `disabled`, no preview, forever). Fixed by
   * reaffirming `aliveRef.current = true` at the top of the effect body
   * itself, not only in the initial `useRef`.
   */
  it('I — a normal (non-stale) image pick still completes under StrictMode', async () => {
    mockedLoad.mockImplementationOnce(async () => ({ ok: true, asset: fakeAsset('bg-strict') }))
    render(
      <StrictMode>
        <Harness />
      </StrictMode>,
    )

    fireEvent.change(backgroundInput(), { target: { files: [dummyFile()] } })
    await waitFor(() => expect(readState().backgroundAssetId).toBe('bg-strict'))
    expect((backgroundInput() as HTMLInputElement).disabled).toBe(false)
  })
})
