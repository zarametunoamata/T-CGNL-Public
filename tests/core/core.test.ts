import { readdirSync, readFileSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  applyOperation,
  asContentId,
  asInstanceId,
  createInitialTableState,
  inspectTableState,
  type CardContent,
  type CardInstance,
  type CoreOperation,
  type TableState,
} from '../../src/core'

const contentId = asContentId('content-1')
const firstId = asInstanceId('instance-1')
const secondId = asInstanceId('instance-2')
const thirdId = asInstanceId('instance-3')
const unknownId = asInstanceId('instance-unknown')

const content: CardContent = {
  contentId,
  name: 'Test card',
  notes: ['Core foundation fixture'],
}

const firstInstance: CardInstance = { instanceId: firstId, contentId }
const secondInstance: CardInstance = { instanceId: secondId, contentId }

function registrationOperation(instanceIds = [firstId, secondId]): CoreOperation {
  const instances = instanceIds.map((instanceId) => ({ instanceId, contentId }))
  return {
    type: 'registerDeck',
    cardContents: [content],
    cardInstances: instances,
    initialOrder: instanceIds,
    deckPosition: { x: 500, y: 300 },
    cardSize: { width: 126, height: 176 },
  }
}

function registeredState(instanceIds = [firstId, secondId]): TableState {
  const result = applyOperation(createInitialTableState(), registrationOperation(instanceIds))
  expect(result.ok).toBe(true)
  if (!result.ok) {
    throw new Error(result.error.message)
  }
  return result.state
}

function drawnState(): TableState {
  const result = applyOperation(registeredState(), {
    type: 'drawTopCard',
    boardPosition: { x: 240, y: 180 },
  })
  expect(result.ok).toBe(true)
  if (!result.ok) {
    throw new Error(result.error.message)
  }
  return result.state
}

function violationCodes(state: TableState): string[] {
  return inspectTableState(state).map((violation) => violation.code)
}

function locatedCardCount(state: TableState): number {
  return (
    (state.deck?.instanceIds.length ?? 0) +
    Object.keys(state.boardCards).length +
    state.removedInstanceIds.length
  )
}

function expectDeepFrozen(value: unknown, seen = new Set<object>()): void {
  if (value === null || typeof value !== 'object' || seen.has(value)) return

  seen.add(value)
  expect(Object.isFrozen(value)).toBe(true)
  for (const nested of Object.values(value as Record<string, unknown>)) {
    expectDeepFrozen(nested, seen)
  }
}

describe('TableState invariants', () => {
  it('accepts a normal initial state', () => {
    const state = createInitialTableState()

    expect(inspectTableState(state)).toEqual([])
    expect(Object.isFrozen(state)).toBe(true)
  })

  it('detects the same instance in Deck and Board', () => {
    const state = registeredState()
    const invalid: TableState = {
      ...state,
      boardCards: {
        [firstId]: {
          instanceId: firstId,
          position: { x: 10, y: 20 },
          face: 'back',
          rotation: 0,
          mru: 1,
        },
      },
      nextMru: 2,
    }

    expect(violationCodes(invalid)).toContain('INSTANCE_MULTIPLE_LOCATIONS')
  })

  it('detects duplicate IDs inside Deck', () => {
    const state = registeredState()
    const invalid: TableState = {
      ...state,
      deck: state.deck && { ...state.deck, instanceIds: [firstId, firstId, secondId] },
    }

    expect(violationCodes(invalid)).toContain('DUPLICATE_DECK_INSTANCE')
  })

  it('detects duplicate instance references inside Board', () => {
    const state = drawnState()
    const invalid: TableState = {
      ...state,
      boardCards: {
        ...state.boardCards,
        duplicateKey: { ...state.boardCards[firstId] },
      },
    }

    expect(violationCodes(invalid)).toContain('DUPLICATE_BOARD_INSTANCE')
  })

  it('detects duplicate IDs inside Removed', () => {
    const state = registeredState()
    const invalid: TableState = {
      ...state,
      deck: state.deck && { ...state.deck, instanceIds: [secondId] },
      removedInstanceIds: [firstId, firstId],
    }

    expect(violationCodes(invalid)).toContain('DUPLICATE_REMOVED_INSTANCE')
  })

  it('detects an unregistered instance referenced by Board', () => {
    const state = createInitialTableState()
    const invalid: TableState = {
      ...state,
      boardCards: {
        [unknownId]: {
          instanceId: unknownId,
          position: { x: 10, y: 20 },
          face: 'front',
          rotation: 0,
          mru: 1,
        },
      },
      nextMru: 2,
    }

    expect(violationCodes(invalid)).toContain('UNREGISTERED_BOARD_INSTANCE')
  })

  it('detects a registered instance that disappeared from every location', () => {
    const state = registeredState()
    const invalid: TableState = {
      ...state,
      deck: state.deck && { ...state.deck, instanceIds: [secondId] },
    }

    expect(violationCodes(invalid)).toContain('INSTANCE_MISSING_LOCATION')
  })

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5])(
    'detects an invalid Board MRU value: %s',
    (mru) => {
      const state = drawnState()
      const invalid: TableState = {
        ...state,
        boardCards: {
          ...state.boardCards,
          [firstId]: { ...state.boardCards[firstId], mru },
        },
      }

      expect(violationCodes(invalid)).toContain('INVALID_MRU_SEQUENCE')
    },
  )
})

describe('Core operations', () => {
  it('registers a deck and its baseline atomically', () => {
    const result = applyOperation(createInitialTableState(), registrationOperation())

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.state.deck?.instanceIds).toEqual([firstId, secondId])
    expect(result.state.registeredDeckBaseline?.initialInstanceIds).toEqual([
      firstId,
      secondId,
    ])
    expect(result.events).toEqual([
      { type: 'deckRegistered', initialOrder: [firstId, secondId] },
    ])
  })

  it('draws index 0 from Deck to Board and emits an event', () => {
    const result = applyOperation(registeredState(), {
      type: 'drawTopCard',
      boardPosition: { x: 200, y: 160 },
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.state.deck?.instanceIds).toEqual([secondId])
    expect(result.state.boardCards[firstId]).toMatchObject({
      instanceId: firstId,
      position: { x: 200, y: 160 },
      face: 'back',
      rotation: 0,
    })
    expect(result.events).toEqual([
      {
        type: 'cardDrawn',
        instanceId: firstId,
        position: { x: 200, y: 160 },
      },
    ])
  })

  it('fails to draw from a zero-card deck without changing the input', () => {
    const oneCardState = registeredState([firstId])
    const firstDraw = applyOperation(oneCardState, {
      type: 'drawTopCard',
      boardPosition: { x: 100, y: 100 },
    })
    expect(firstDraw.ok).toBe(true)
    if (!firstDraw.ok) return
    const before = JSON.stringify(firstDraw.state)

    const failedDraw = applyOperation(firstDraw.state, {
      type: 'drawTopCard',
      boardPosition: { x: 200, y: 200 },
    })

    expect(failedDraw.ok).toBe(false)
    if (failedDraw.ok) return
    expect(failedDraw.error.code).toBe('EMPTY_DECK')
    expect(failedDraw.state).toBe(firstDraw.state)
    expect(failedDraw.events).toEqual([])
    expect(JSON.stringify(firstDraw.state)).toBe(before)
  })

  it('moves a board card and emits its previous and next positions', () => {
    const state = drawnState()
    const result = applyOperation(state, {
      type: 'moveBoardCard',
      instanceId: firstId,
      position: { x: 320, y: 260 },
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.state.boardCards[firstId].position).toEqual({ x: 320, y: 260 })
    expect(result.events).toEqual([
      {
        type: 'boardCardMoved',
        instanceId: firstId,
        from: { x: 240, y: 180 },
        to: { x: 320, y: 260 },
      },
    ])
  })

  it('fails to move a missing card and preserves the exact input state', () => {
    const state = drawnState()
    const before = JSON.stringify(state)

    const result = applyOperation(state, {
      type: 'moveBoardCard',
      instanceId: unknownId,
      position: { x: 300, y: 300 },
    })

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('BOARD_CARD_NOT_FOUND')
    expect(result.state).toBe(state)
    expect(result.events).toEqual([])
    expect(JSON.stringify(state)).toBe(before)
  })

  it.each(['__proto__', 'constructor', 'prototype', 'toString', 'valueOf'])(
    'safely rejects an inherited-property ID: %s',
    (rawInstanceId) => {
      const state = drawnState()
      const instanceId = asInstanceId(rawInstanceId)

      const result = applyOperation(state, {
        type: 'moveBoardCard',
        instanceId,
        position: { x: 300, y: 300 },
      })

      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.error.code).toBe('BOARD_CARD_NOT_FOUND')
      expect(result.state).toBe(state)
      expect(result.events).toEqual([])
    },
  )

  it('rejects an invalid registration without leaking a partial state', () => {
    const state = createInitialTableState()
    const before = JSON.stringify(state)
    const operation: CoreOperation = {
      type: 'registerDeck',
      cardContents: [content],
      cardInstances: [firstInstance, secondInstance],
      initialOrder: [firstId],
      deckPosition: { x: 500, y: 300 },
      cardSize: { width: 126, height: 176 },
    }

    const result = applyOperation(state, operation)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('INVARIANT_VIOLATION')
    expect(result.state).toBe(state)
    expect(JSON.stringify(state)).toBe(before)
  })

  it('rejects duplicate instance IDs during registration atomically', () => {
    const state = createInitialTableState()
    const result = applyOperation(state, {
      type: 'registerDeck',
      cardContents: [content],
      cardInstances: [firstInstance, firstInstance],
      initialOrder: [firstId],
      deckPosition: { x: 500, y: 300 },
      cardSize: { width: 126, height: 176 },
    })

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('INVALID_DECK_REGISTRATION')
    expect(result.state).toBe(state)
    expect(result.events).toEqual([])
  })

  it('rejects registration when a deck is already registered', () => {
    const state = registeredState()
    const result = applyOperation(state, registrationOperation([firstId]))

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('DECK_ALREADY_REGISTERED')
    expect(result.state).toBe(state)
    expect(result.events).toEqual([])
  })

  it('draws repeatedly from index 0 and preserves the remaining order', () => {
    const state = registeredState([firstId, secondId, thirdId])
    const firstDraw = applyOperation(state, {
      type: 'drawTopCard',
      boardPosition: { x: 100, y: 100 },
    })
    expect(firstDraw.ok).toBe(true)
    if (!firstDraw.ok) return

    const secondDraw = applyOperation(firstDraw.state, {
      type: 'drawTopCard',
      boardPosition: { x: 200, y: 200 },
    })
    expect(secondDraw.ok).toBe(true)
    if (!secondDraw.ok) return

    expect(firstDraw.events[0]).toMatchObject({ type: 'cardDrawn', instanceId: firstId })
    expect(secondDraw.events[0]).toMatchObject({ type: 'cardDrawn', instanceId: secondId })
    expect(secondDraw.state.deck?.instanceIds).toEqual([thirdId])
    expect(Object.keys(secondDraw.state.boardCards)).toEqual([firstId, secondId])
    expect(locatedCardCount(secondDraw.state)).toBe(3)
    expect(Object.keys(secondDraw.state.cardInstances)).toHaveLength(3)
  })

  it('preserves invariants and registered count through register, draw, and move', () => {
    const initial = createInitialTableState()
    const registration = applyOperation(
      initial,
      registrationOperation([firstId, secondId, thirdId]),
    )
    expect(registration.ok).toBe(true)
    if (!registration.ok) return

    const draw = applyOperation(registration.state, {
      type: 'drawTopCard',
      boardPosition: { x: 110, y: 120 },
    })
    expect(draw.ok).toBe(true)
    if (!draw.ok) return

    const move = applyOperation(draw.state, {
      type: 'moveBoardCard',
      instanceId: firstId,
      position: { x: 210, y: 220 },
    })
    expect(move.ok).toBe(true)
    if (!move.ok) return

    for (const state of [registration.state, draw.state, move.state]) {
      expect(inspectTableState(state)).toEqual([])
      expect(Object.keys(state.cardInstances)).toHaveLength(3)
      expect(locatedCardCount(state)).toBe(3)
    }

    expect(registration.events[0]).toEqual({
      type: 'deckRegistered',
      initialOrder: registration.state.registeredDeckBaseline?.initialInstanceIds,
    })
    expect(draw.events[0]).toEqual({
      type: 'cardDrawn',
      instanceId: firstId,
      position: draw.state.boardCards[firstId].position,
    })
    expect(move.events[0]).toEqual({
      type: 'boardCardMoved',
      instanceId: firstId,
      from: draw.state.boardCards[firstId].position,
      to: move.state.boardCards[firstId].position,
    })
  })

  it('returns the exact input state and no events for every defined failure path', () => {
    const initial = createInitialTableState()
    const registered = registeredState()
    const drawn = drawnState()
    const oneCardRegistered = registeredState([firstId])
    const oneCardDraw = applyOperation(oneCardRegistered, {
      type: 'drawTopCard',
      boardPosition: { x: 10, y: 10 },
    })
    expect(oneCardDraw.ok).toBe(true)
    if (!oneCardDraw.ok) return

    const invalidInput: TableState = {
      ...registered,
      deck: registered.deck && { ...registered.deck, instanceIds: [secondId] },
    }
    const duplicateRegistration: CoreOperation = {
      type: 'registerDeck',
      cardContents: [content],
      cardInstances: [firstInstance, firstInstance],
      initialOrder: [firstId],
      deckPosition: { x: 500, y: 300 },
      cardSize: { width: 126, height: 176 },
    }

    const cases = [
      {
        name: 'INVALID_INPUT_STATE',
        input: invalidInput,
        result: applyOperation(invalidInput, {
          type: 'drawTopCard',
          boardPosition: { x: 1, y: 1 },
        }),
      },
      {
        name: 'DECK_ALREADY_REGISTERED',
        input: registered,
        result: applyOperation(registered, registrationOperation([firstId])),
      },
      {
        name: 'INVALID_DECK_REGISTRATION',
        input: initial,
        result: applyOperation(initial, duplicateRegistration),
      },
      {
        name: 'EMPTY_DECK',
        input: oneCardDraw.state,
        result: applyOperation(oneCardDraw.state, {
          type: 'drawTopCard',
          boardPosition: { x: 20, y: 20 },
        }),
      },
      {
        name: 'BOARD_CARD_NOT_FOUND',
        input: drawn,
        result: applyOperation(drawn, {
          type: 'moveBoardCard',
          instanceId: unknownId,
          position: { x: 20, y: 20 },
        }),
      },
      {
        name: 'INVALID_DECK_PLACEMENT',
        input: drawn,
        result: applyOperation(drawn, {
          type: 'returnBoardCardToDeck',
          instanceId: firstId,
          placement: 'middle',
        } as unknown as CoreOperation),
      },
      {
        name: 'INVALID_CARD_FACE',
        input: drawn,
        result: applyOperation(drawn, {
          type: 'setBoardCardFace',
          instanceId: firstId,
          face: 'sideways',
        } as unknown as CoreOperation),
      },
      {
        name: 'INVALID_CARD_ROTATION',
        input: drawn,
        result: applyOperation(drawn, {
          type: 'rotateBoardCard',
          instanceId: firstId,
          rotation: 45,
        } as unknown as CoreOperation),
      },
      {
        name: 'INVALID_DECK_ORDER',
        input: drawn,
        result: applyOperation(drawn, {
          type: 'shuffleDeck',
          instanceIds: [unknownId],
        }),
      },
      {
        name: 'NO_STATE_CHANGE',
        input: drawn,
        result: applyOperation(drawn, {
          type: 'moveBoardCard',
          instanceId: firstId,
          position: drawn.boardCards[firstId].position,
        }),
      },
      {
        name: 'INVARIANT_VIOLATION',
        input: registered,
        result: applyOperation(registered, {
          type: 'drawTopCard',
          boardPosition: { x: Number.NaN, y: 20 },
        }),
      },
    ]

    for (const testCase of cases) {
      expect(testCase.result.ok, testCase.name).toBe(false)
      if (testCase.result.ok) continue
      expect(testCase.result.error.code).toBe(testCase.name)
      expect(testCase.result.state).toBe(testCase.input)
      expect(testCase.result.events).toEqual([])
    }
  })

  it('deep-freezes every successful State snapshot', () => {
    const initial = createInitialTableState()
    const registration = applyOperation(initial, registrationOperation())
    expect(registration.ok).toBe(true)
    if (!registration.ok) return

    const draw = applyOperation(registration.state, {
      type: 'drawTopCard',
      boardPosition: { x: 100, y: 100 },
    })
    expect(draw.ok).toBe(true)
    if (!draw.ok) return

    const move = applyOperation(draw.state, {
      type: 'moveBoardCard',
      instanceId: firstId,
      position: { x: 200, y: 200 },
    })
    expect(move.ok).toBe(true)
    if (!move.ok) return

    expectDeepFrozen(registration.state)
    expectDeepFrozen(draw.state)
    expectDeepFrozen(move.state)
  })

  it('does not mutate input State during successful operations', () => {
    const initial = createInitialTableState()
    const initialBefore = JSON.stringify(initial)
    const registration = applyOperation(initial, registrationOperation())
    expect(registration.ok).toBe(true)
    if (!registration.ok) return
    expect(JSON.stringify(initial)).toBe(initialBefore)

    const registeredBefore = JSON.stringify(registration.state)
    const draw = applyOperation(registration.state, {
      type: 'drawTopCard',
      boardPosition: { x: 100, y: 100 },
    })
    expect(draw.ok).toBe(true)
    if (!draw.ok) return
    expect(JSON.stringify(registration.state)).toBe(registeredBefore)

    const drawnBefore = JSON.stringify(draw.state)
    const move = applyOperation(draw.state, {
      type: 'moveBoardCard',
      instanceId: firstId,
      position: { x: 200, y: 200 },
    })
    expect(move.ok).toBe(true)
    if (!move.ok) return
    expect(JSON.stringify(draw.state)).toBe(drawnBefore)
  })
})

describe('Core dependency boundary', () => {
  it('does not import React or use DOM and browser globals', () => {
    const testDirectory = dirname(fileURLToPath(import.meta.url))
    const coreDirectory = join(testDirectory, '..', '..', 'src', 'core')
    const files = readdirSync(coreDirectory)
      .filter((name) => extname(name) === '.ts')
      .map((name) => join(coreDirectory, name))

    const forbidden = [
      /from\s+['"]react(?:-dom)?(?:\/[^'"]*)?['"]/u,
      /\b(?:window|document|HTMLElement|localStorage|navigator)\b/u,
    ]

    for (const file of files) {
      const source = readFileSync(file, 'utf8')
      for (const pattern of forbidden) {
        expect(source, `${file} matched ${String(pattern)}`).not.toMatch(pattern)
      }
    }
  })
})
