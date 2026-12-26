/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from '../../src/App'
import { asAssetId } from '../../src/core'
import type { CgnldRuntimeAsset, CgnldRuntimeAssetRegistry } from '../../src/import'
import { RuntimeAssetImage } from '../../src/ui/RuntimeAssetImage'
import { createDemoSession } from '../../src/ui/demoSession'

const bytes = new Uint8Array([137, 80, 78, 71])

function runtimeAsset(assetId = 'asset-sun'): CgnldRuntimeAsset {
  return Object.freeze({
    assetId: asAssetId(assetId),
    mimeType: 'image/png',
    width: 1,
    height: 1,
    bytes,
  })
}

function registry(...assets: readonly CgnldRuntimeAsset[]): CgnldRuntimeAssetRegistry {
  const value = Object.create(null) as Record<string, CgnldRuntimeAsset>
  for (const asset of assets) {
    Object.defineProperty(value, asset.assetId, { value: asset, enumerable: true })
  }
  return Object.freeze(value)
}

function mockObjectUrls(): {
  readonly createObjectURL: ReturnType<typeof vi.fn>
  readonly revokeObjectURL: ReturnType<typeof vi.fn>
} {
  let nextUrl = 0
  const createObjectURL = vi.fn(() => `blob:stage6-${(nextUrl += 1)}`)
  const revokeObjectURL = vi.fn()
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
  return { createObjectURL, revokeObjectURL }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Stage 6 runtime Asset image display', () => {
  it('creates one Object URL for a usable primary image and reuses it across visible Core operations', async () => {
    const urls = mockObjectUrls()
    render(<App initialSurface="developer" />)

    fireEvent.click(screen.getByRole('button', { name: 'Draw' }))
    expect(screen.queryByRole('img', { name: 'Sunlit Vanguard' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Flip' }))
    const image = await screen.findByRole('img', { name: 'Sunlit Vanguard' })
    expect(image.getAttribute('src')).toBe('blob:stage6-1')
    expect(urls.createObjectURL).toHaveBeenCalledOnce()
    expect(urls.createObjectURL.mock.calls[0][0]).toBeInstanceOf(Blob)

    fireEvent.click(screen.getByRole('button', { name: 'Rotate' }))
    expect(await screen.findByRole('img', { name: 'Sunlit Vanguard' })).toBe(image)
    expect(urls.createObjectURL).toHaveBeenCalledOnce()
    expect(urls.revokeObjectURL).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Return top' }))
    await waitFor(() => expect(urls.revokeObjectURL).toHaveBeenCalledWith('blob:stage6-1'))

    fireEvent.click(screen.getByRole('button', { name: 'Draw' }))
    expect(screen.queryByRole('img', { name: 'Sunlit Vanguard' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Flip' }))
    expect(await screen.findByRole('img', { name: 'Sunlit Vanguard' })).toBeTruthy()
    expect(urls.createObjectURL).toHaveBeenCalledTimes(2)
  })

  it('removes the front image while face-down and restores it with a fresh Object URL', async () => {
    const urls = mockObjectUrls()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const view = render(<App initialSurface="developer" />)

    fireEvent.click(screen.getByRole('button', { name: 'Draw' }))
    expect(screen.getByTestId('board-card-card-01').getAttribute('data-face')).toBe('back')
    expect(screen.queryByRole('img', { name: 'Sunlit Vanguard' })).toBeNull()
    expect(urls.createObjectURL).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Flip' }))
    expect(screen.getByTestId('board-card-card-01').getAttribute('data-face')).toBe('front')
    expect(await screen.findByRole('img', { name: 'Sunlit Vanguard' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Flip' }))
    await waitFor(() => {
      expect(screen.queryByRole('img', { name: 'Sunlit Vanguard' })).toBeNull()
      expect(urls.revokeObjectURL).toHaveBeenCalledWith('blob:stage6-1')
    })
    expect(screen.getByTestId('board-card-card-01').getAttribute('data-face')).toBe('back')
    expect(screen.getByText('Sunlit Vanguard')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Flip' }))
    expect(screen.getByTestId('board-card-card-01').getAttribute('data-face')).toBe('front')
    expect((await screen.findByRole('img', { name: 'Sunlit Vanguard' })).getAttribute('src')).toBe(
      'blob:stage6-2',
    )
    expect(urls.createObjectURL).toHaveBeenCalledTimes(2)
    expect(urls.revokeObjectURL).toHaveBeenCalledTimes(1)

    view.unmount()
    expect(urls.revokeObjectURL).toHaveBeenCalledWith('blob:stage6-2')
    expect(consoleError).not.toHaveBeenCalled()
  })

  it('revokes the current Object URL on component unmount and Asset replacement', async () => {
    const urls = mockObjectUrls()
    const first = runtimeAsset('first')
    const second = runtimeAsset('second')
    const view = render(
      <RuntimeAssetImage asset={first} alt="First" fallback={<strong>First</strong>} />,
    )
    expect((await screen.findByRole('img', { name: 'First' })).getAttribute('src')).toBe(
      'blob:stage6-1',
    )

    view.rerender(
      <RuntimeAssetImage asset={second} alt="Second" fallback={<strong>Second</strong>} />,
    )
    expect((await screen.findByRole('img', { name: 'Second' })).getAttribute('src')).toBe(
      'blob:stage6-2',
    )
    expect(urls.revokeObjectURL).toHaveBeenCalledWith('blob:stage6-1')

    view.unmount()
    expect(urls.revokeObjectURL).toHaveBeenCalledWith('blob:stage6-2')
  })

  it('shares one Object URL across simultaneous cards using the same runtime Asset', async () => {
    const urls = mockObjectUrls()
    const shared = runtimeAsset('shared')
    const first = render(
      <RuntimeAssetImage asset={shared} alt="First copy" fallback={<strong>First</strong>} />,
    )
    const second = render(
      <RuntimeAssetImage asset={shared} alt="Second copy" fallback={<strong>Second</strong>} />,
    )

    expect(await screen.findByRole('img', { name: 'First copy' })).toBeTruthy()
    expect(await screen.findByRole('img', { name: 'Second copy' })).toBeTruthy()
    expect(urls.createObjectURL).toHaveBeenCalledOnce()

    first.unmount()
    expect(urls.revokeObjectURL).not.toHaveBeenCalled()
    second.unmount()
    expect(urls.revokeObjectURL).toHaveBeenCalledOnce()
  })

  it('uses card-name fallback and creates no URL for an unusable primary Asset', () => {
    const urls = mockObjectUrls()
    const session = createDemoSession()
    render(<App initialSurface="developer" createSession={() => ({ ...session, runtimeAssets: registry() })} />)

    fireEvent.click(screen.getByRole('button', { name: 'Draw' }))
    fireEvent.click(
      within(screen.getByTestId('board-card-card-01')).getByRole('button', { name: 'Flip' }),
    )
    expect(screen.getByText('Sunlit Vanguard')).toBeTruthy()
    expect(screen.queryByRole('img', { name: 'Sunlit Vanguard' })).toBeNull()
    expect(urls.createObjectURL).not.toHaveBeenCalled()
  })

  it('does not treat an inherited runtime registry property as a usable Asset', () => {
    const urls = mockObjectUrls()
    const session = createDemoSession()
    const inherited = Object.create({ 'asset-sun': runtimeAsset() }) as CgnldRuntimeAssetRegistry
    render(<App initialSurface="developer" createSession={() => ({ ...session, runtimeAssets: inherited })} />)

    fireEvent.click(screen.getByRole('button', { name: 'Draw' }))
    fireEvent.click(
      within(screen.getByTestId('board-card-card-01')).getByRole('button', { name: 'Flip' }),
    )
    expect(screen.getByText('Sunlit Vanguard')).toBeTruthy()
    expect(urls.createObjectURL).not.toHaveBeenCalled()
  })

  it('keeps an image-less card on name fallback without creating another URL', async () => {
    const urls = mockObjectUrls()
    render(<App initialSurface="developer" />)
    fireEvent.click(screen.getByRole('button', { name: 'Draw' }))
    fireEvent.click(screen.getByRole('button', { name: 'Flip' }))
    await screen.findByRole('img', { name: 'Sunlit Vanguard' })

    fireEvent.click(screen.getByRole('button', { name: 'Draw' }))
    fireEvent.click(
      within(screen.getByTestId('board-card-card-02')).getByRole('button', { name: 'Flip' }),
    )
    expect(screen.getByText('Moonlit Archivist')).toBeTruthy()
    expect(screen.queryByRole('img', { name: 'Moonlit Archivist' })).toBeNull()
    expect(urls.createObjectURL).toHaveBeenCalledOnce()
  })

  it('does not create a display URL for an unreferenced non-primary runtime Asset', async () => {
    const urls = mockObjectUrls()
    const session = createDemoSession()
    const primary = session.runtimeAssets['asset-sun']
    const secondary = runtimeAsset('secondary')
    render(
      <App
        initialSurface="developer"
        createSession={() => ({
          ...session,
          runtimeAssets: registry(primary, secondary),
        })}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Draw' }))
    fireEvent.click(screen.getByRole('button', { name: 'Flip' }))
    await screen.findByRole('img', { name: 'Sunlit Vanguard' })
    expect(urls.createObjectURL).toHaveBeenCalledOnce()
  })
})
