/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from '../../src/App'
import { asInstanceId } from '../../src/core'
import {
  createDemoSession,
  reduceDemoSession,
  shuffleInstanceIds,
} from '../../src/ui/demoSession'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function renderApp(): void {
  render(<App initialSurface="developer" />)
}

function draw(): void {
  fireEvent.click(screen.getByRole('button', { name: 'Draw' }))
}

function card(instanceId: string): HTMLElement {
  return screen.getByTestId(`board-card-${instanceId}`)
}

describe('Stage 4 minimal UI integration', () => {
  it('renders the locally registered Deck and its Core count', () => {
    renderApp()

    expect(screen.getByLabelText('Deck')).toBeTruthy()
    expect(screen.getByTestId('deck-count').textContent).toBe('4 cards')
    expect(screen.queryAllByLabelText(/^Board card /)).toHaveLength(0)
  })

  it('draws through the Core operation and follows the resulting State', () => {
    renderApp()

    draw()

    expect(screen.getByTestId('deck-count').textContent).toBe('3 cards')
    expect(card('card-01').getAttribute('data-face')).toBe('back')
    expect(card('card-01').getAttribute('data-rotation')).toBe('0')
    expect(screen.getByRole('status').textContent).toContain('cardDrawn')
  })

  it('keeps pointer movement transient and discards its preview on cancellation', () => {
    renderApp()
    draw()
    const boardCard = card('card-01')
    const board = screen.getByTestId('board')

    fireEvent.pointerDown(boardCard, {
      button: 0,
      pointerId: 7,
      clientX: 300,
      clientY: 190,
    })
    fireEvent.pointerMove(board, {
      pointerId: 7,
      clientX: 420,
      clientY: 280,
    })

    expect(card('card-01').getAttribute('data-position-x')).toBe('420')
    expect(card('card-01').getAttribute('data-position-y')).toBe('280')

    fireEvent.pointerCancel(board, { pointerId: 7 })

    expect(card('card-01').getAttribute('data-position-x')).toBe('300')
    expect(card('card-01').getAttribute('data-position-y')).toBe('190')
    expect(screen.getByRole('status').textContent).toContain('cardDrawn')
  })

  it('commits a drag release through moveBoardCard and preserves it after redraw', () => {
    renderApp()
    draw()
    const board = screen.getByTestId('board')

    fireEvent.pointerDown(card('card-01'), {
      button: 0,
      pointerId: 9,
      clientX: 300,
      clientY: 190,
    })
    fireEvent.pointerMove(board, {
      pointerId: 9,
      clientX: 450,
      clientY: 300,
    })
    fireEvent.pointerUp(board, {
      pointerId: 9,
      clientX: 450,
      clientY: 300,
    })

    expect(card('card-01').getAttribute('data-position-x')).toBe('450')
    expect(card('card-01').getAttribute('data-position-y')).toBe('300')
    expect(screen.getByRole('status').textContent).toContain('boardCardMoved')

    fireEvent.click(screen.getByRole('button', { name: 'Flip' }))
    expect(card('card-01').getAttribute('data-position-x')).toBe('450')
    expect(card('card-01').getAttribute('data-position-y')).toBe('300')
  })

  it('flips a Board card through setBoardCardFace', () => {
    renderApp()
    draw()

    fireEvent.click(screen.getByRole('button', { name: 'Flip' }))

    expect(card('card-01').getAttribute('data-face')).toBe('front')
    expect(screen.getByRole('status').textContent).toContain('boardCardFaceChanged')
  })

  it('rotates a Board card through rotateBoardCard', () => {
    renderApp()
    draw()

    fireEvent.click(screen.getByRole('button', { name: 'Rotate' }))

    expect(card('card-01').getAttribute('data-rotation')).toBe('90')
    expect(screen.getByRole('status').textContent).toContain('boardCardRotated')
  })

  it('returns a Board card to Deck top and makes it the next draw', () => {
    renderApp()
    draw()

    fireEvent.click(screen.getByRole('button', { name: 'Return top' }))

    expect(screen.queryByTestId('board-card-card-01')).toBeNull()
    expect(screen.getByTestId('deck-count').textContent).toBe('4 cards')
    expect(screen.getByRole('status').textContent).toContain('boardCardReturnedToDeck')

    draw()
    expect(card('card-01')).toBeTruthy()
  })

  it('returns a Board card to Deck bottom behind the existing order', () => {
    renderApp()
    draw()

    fireEvent.click(screen.getByRole('button', { name: 'Return bottom' }))
    draw()

    expect(screen.queryByTestId('board-card-card-01')).toBeNull()
    expect(card('card-02')).toBeTruthy()
    expect(screen.getByTestId('deck-count').textContent).toBe('3 cards')
  })

  it('uses an application-side Fisher-Yates permutation for shuffle', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    renderApp()

    fireEvent.click(screen.getByRole('button', { name: 'Shuffle' }))

    expect(screen.getByTestId('deck-count').textContent).toBe('4 cards')
    expect(screen.getByRole('status').textContent).toContain('deckShuffled')

    draw()
    expect(card('card-02')).toBeTruthy()
    expect(screen.getByTestId('deck-count').textContent).toBe('3 cards')
  })

  it('accepts an unchanged random order as a visible Core no-op without retrying', () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.999_999)
    renderApp()

    fireEvent.click(screen.getByRole('button', { name: 'Shuffle' }))

    expect(random).toHaveBeenCalledTimes(3)
    expect(screen.getByRole('status').getAttribute('data-status-kind')).toBe('no-op')
    expect(screen.getByRole('status').textContent).toContain('NO_STATE_CHANGE')
    expect(screen.getByTestId('deck-count').textContent).toBe('4 cards')
  })

  it('shows a Core failure while keeping the rendered cards unchanged', () => {
    renderApp()
    draw()
    draw()
    draw()
    draw()
    const before = screen
      .getAllByLabelText(/^Board card /)
      .map((element) => element.getAttribute('data-instance-id'))

    draw()

    const after = screen
      .getAllByLabelText(/^Board card /)
      .map((element) => element.getAttribute('data-instance-id'))
    expect(after).toEqual(before)
    expect(screen.getByTestId('deck-count').textContent).toBe('0 cards')
    expect(screen.getByRole('status').getAttribute('data-status-kind')).toBe('failure')
    expect(screen.getByRole('status').textContent).toContain('EMPTY_DECK')
  })
})

describe('UI application boundary', () => {
  it('retains the exact Core State reference for failures and no-ops', () => {
    const session = createDemoSession()
    const failure = reduceDemoSession(session, {
      type: 'moveBoardCard',
      instanceId: asInstanceId('missing'),
      position: { x: 10, y: 20 },
    })
    const noOp = reduceDemoSession(session, {
      type: 'shuffleDeck',
      instanceIds: session.table.deck?.instanceIds ?? [],
    })

    expect(failure.table).toBe(session.table)
    expect(failure.status.kind).toBe('failure')
    expect(noOp.table).toBe(session.table)
    expect(noOp.status.kind).toBe('no-op')
  })

  it('creates a complete new permutation without mutating the current Deck order', () => {
    const session = createDemoSession()
    const current = session.table.deck?.instanceIds ?? []
    const before = [...current]
    const shuffled = shuffleInstanceIds(current, () => 0)

    expect(current).toEqual(before)
    expect(shuffled).not.toEqual(current)
    expect(new Set(shuffled)).toEqual(new Set(current))
  })
})
