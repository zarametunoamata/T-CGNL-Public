import { describe, expect, it } from 'vitest'
import {
  applyOperation,
  asContentId,
  asInstanceId,
  createInitialTableState,
  inspectTableState,
  type CardContent,
  type CoreOperation,
  type OperationResult,
  type OperationSuccess,
  type RegisterDeckOperation,
  type TableState,
} from '../../src/core'

const contentId = asContentId('basic-play-content')
const firstId = asInstanceId('basic-play-instance-1')
const secondId = asInstanceId('basic-play-instance-2')
const thirdId = asInstanceId('basic-play-instance-3')
const fourthId = asInstanceId('basic-play-instance-4')
const fifthId = asInstanceId('basic-play-instance-5')
const sixthId = asInstanceId('basic-play-instance-6')
const missingId = asInstanceId('basic-play-instance-missing')

const allIds = [firstId, secondId, thirdId, fourthId, fifthId, sixthId]

const content: CardContent = {
  contentId,
  name: 'Basic play test card',
  notes: ['Stage 3 fixture'],
}

function registrationOperation(instanceIds = allIds): RegisterDeckOperation {
  return {
    type: 'registerDeck',
    cardContents: [content],
    cardInstances: instanceIds.map((instanceId) => ({ instanceId, contentId })),
    initialOrder: instanceIds,
    deckPosition: { x: 500, y: 300 },
    cardSize: { width: 126, height: 176 },
  }
}

function expectSuccess(result: OperationResult): OperationSuccess {
  expect(result.ok).toBe(true)
  if (!result.ok) {
    throw new Error(`${result.error.code}: ${result.error.message}`)
  }
  return result
}

function registeredState(instanceIds = allIds): TableState {
  return expectSuccess(
    applyOperation(createInitialTableState(), registrationOperation(instanceIds)),
  ).state
}

function draw(state: TableState, x: number): TableState {
  return expectSuccess(
    applyOperation(state, {
      type: 'drawTopCard',
      boardPosition: { x, y: 100 },
    }),
  ).state
}

function preparedState(): TableState {
  let state = registeredState()
  state = draw(state, 100)
  state = draw(state, 200)
  state = draw(state, 300)
  return expectSuccess(
    applyOperation(state, { type: 'removeBoardCard', instanceId: thirdId }),
  ).state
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

function expectAtomicFailure(
  state: TableState,
  operation: CoreOperation,
  expectedCode: string,
): void {
  const before = JSON.stringify(state)
  const result = applyOperation(state, operation)

  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.error.code).toBe(expectedCode)
  expect(result.state).toBe(state)
  expect(result.events).toEqual([])
  expect(JSON.stringify(state)).toBe(before)
}

describe('setBoardCardFace', () => {
  it('changes only the target Board card face and MRU and emits the completed change', () => {
    const state = preparedState()
    const before = JSON.stringify(state)
    const otherBoardCard = state.boardCards[secondId]
    const result = expectSuccess(
      applyOperation(state, {
        type: 'setBoardCardFace',
        instanceId: firstId,
        face: 'front',
      }),
    )

    expect(result.state.boardCards[firstId]).toEqual({
      ...state.boardCards[firstId],
      face: 'front',
      mru: state.nextMru,
    })
    expect(result.state.boardCards[secondId]).toEqual(otherBoardCard)
    expect(result.state.deck).toEqual(state.deck)
    expect(result.state.removedInstanceIds).toEqual(state.removedInstanceIds)
    expect(result.state.nextMru).toBe(state.nextMru + 1)
    expect(result.events).toEqual([
      {
        type: 'boardCardFaceChanged',
        instanceId: firstId,
        from: 'back',
        to: 'front',
      },
    ])
    expect(inspectTableState(result.state)).toEqual([])
    expect(locatedCardCount(result.state)).toBe(allIds.length)
    expect(JSON.stringify(state)).toBe(before)
    expectDeepFrozen(result.state)
  })

  it('treats an already-applied face as NO_STATE_CHANGE without updating MRU', () => {
    const state = preparedState()
    expectAtomicFailure(
      state,
      { type: 'setBoardCardFace', instanceId: firstId, face: 'back' },
      'NO_STATE_CHANGE',
    )
  })

  it('can change a front-facing Board card back to its back face', () => {
    const initial = preparedState()
    const front = expectSuccess(
      applyOperation(initial, {
        type: 'setBoardCardFace',
        instanceId: firstId,
        face: 'front',
      }),
    )
    const back = expectSuccess(
      applyOperation(front.state, {
        type: 'setBoardCardFace',
        instanceId: firstId,
        face: 'back',
      }),
    )

    expect(back.state.boardCards[firstId].face).toBe('back')
    expect(back.events).toEqual([
      {
        type: 'boardCardFaceChanged',
        instanceId: firstId,
        from: 'front',
        to: 'back',
      },
    ])
    expect(inspectTableState(back.state)).toEqual([])
  })

  it.each([
    { location: 'missing', instanceId: missingId },
    { location: 'Deck', instanceId: fourthId },
    { location: 'Removed', instanceId: thirdId },
  ])('rejects a $location instance without changing State', ({ instanceId }) => {
    expectAtomicFailure(
      preparedState(),
      { type: 'setBoardCardFace', instanceId, face: 'front' },
      'BOARD_CARD_NOT_FOUND',
    )
  })

  it.each(['sideways', '', null])('rejects invalid runtime face %s atomically', (face) => {
    expectAtomicFailure(
      preparedState(),
      {
        type: 'setBoardCardFace',
        instanceId: firstId,
        face,
      } as unknown as CoreOperation,
      'INVALID_CARD_FACE',
    )
  })
})

describe('rotateBoardCard', () => {
  it('changes only the target Board card rotation and MRU and emits the completed change', () => {
    const state = preparedState()
    const before = JSON.stringify(state)
    const otherBoardCard = state.boardCards[secondId]
    const result = expectSuccess(
      applyOperation(state, {
        type: 'rotateBoardCard',
        instanceId: firstId,
        rotation: 270,
      }),
    )

    expect(result.state.boardCards[firstId]).toEqual({
      ...state.boardCards[firstId],
      rotation: 270,
      mru: state.nextMru,
    })
    expect(result.state.boardCards[secondId]).toEqual(otherBoardCard)
    expect(result.state.deck).toEqual(state.deck)
    expect(result.state.removedInstanceIds).toEqual(state.removedInstanceIds)
    expect(result.state.nextMru).toBe(state.nextMru + 1)
    expect(result.events).toEqual([
      {
        type: 'boardCardRotated',
        instanceId: firstId,
        from: 0,
        to: 270,
      },
    ])
    expect(inspectTableState(result.state)).toEqual([])
    expect(locatedCardCount(result.state)).toBe(allIds.length)
    expect(JSON.stringify(state)).toBe(before)
    expectDeepFrozen(result.state)
  })

  it('treats an already-applied rotation as NO_STATE_CHANGE without updating MRU', () => {
    const state = preparedState()
    expectAtomicFailure(
      state,
      { type: 'rotateBoardCard', instanceId: firstId, rotation: 0 },
      'NO_STATE_CHANGE',
    )
  })

  it.each([0, 90, 180, 270] as const)(
    'accepts the confirmed rotation value %s as a successful change',
    (rotation) => {
      let state = preparedState()
      if (rotation === 0) {
        state = expectSuccess(
          applyOperation(state, {
            type: 'rotateBoardCard',
            instanceId: firstId,
            rotation: 90,
          }),
        ).state
      }

      const result = expectSuccess(
        applyOperation(state, {
          type: 'rotateBoardCard',
          instanceId: firstId,
          rotation,
        }),
      )

      expect(result.state.boardCards[firstId].rotation).toBe(rotation)
      expect(result.events[0]).toMatchObject({
        type: 'boardCardRotated',
        instanceId: firstId,
        to: rotation,
      })
      expect(inspectTableState(result.state)).toEqual([])
    },
  )

  it.each([
    { location: 'missing', instanceId: missingId },
    { location: 'Deck', instanceId: fourthId },
    { location: 'Removed', instanceId: thirdId },
  ])('rejects a $location instance without changing State', ({ instanceId }) => {
    expectAtomicFailure(
      preparedState(),
      { type: 'rotateBoardCard', instanceId, rotation: 90 },
      'BOARD_CARD_NOT_FOUND',
    )
  })

  it.each([45, 360, Number.NaN, '90'])('rejects invalid runtime rotation %s atomically', (rotation) => {
    expectAtomicFailure(
      preparedState(),
      {
        type: 'rotateBoardCard',
        instanceId: firstId,
        rotation,
      } as unknown as CoreOperation,
      'INVALID_CARD_ROTATION',
    )
  })
})

describe('bringBoardCardToFront', () => {
  it('bumps only the target Board card MRU, touching no other field, and emits the completed change', () => {
    const state = preparedState()
    const before = JSON.stringify(state)
    const otherBoardCard = state.boardCards[secondId]
    // firstId (mru 0) is not frontmost — secondId (mru 1) is.
    const result = expectSuccess(
      applyOperation(state, { type: 'bringBoardCardToFront', instanceId: firstId }),
    )

    expect(result.state.boardCards[firstId]).toEqual({
      ...state.boardCards[firstId],
      mru: state.nextMru,
    })
    expect(result.state.boardCards[secondId]).toEqual(otherBoardCard)
    expect(result.state.deck).toEqual(state.deck)
    expect(result.state.removedInstanceIds).toEqual(state.removedInstanceIds)
    expect(result.state.nextMru).toBe(state.nextMru + 1)
    expect(result.events).toEqual([{ type: 'boardCardBroughtToFront', instanceId: firstId }])
    expect(inspectTableState(result.state)).toEqual([])
    expect(locatedCardCount(result.state)).toBe(allIds.length)
    expect(JSON.stringify(state)).toBe(before)
    expectDeepFrozen(result.state)
  })

  it('treats an already-frontmost Board card as NO_STATE_CHANGE without updating MRU', () => {
    const state = preparedState()
    // secondId (mru 1) is already the highest MRU on the board.
    expectAtomicFailure(
      state,
      { type: 'bringBoardCardToFront', instanceId: secondId },
      'NO_STATE_CHANGE',
    )
  })

  it('treats the only Board card on the board as trivially already-frontmost', () => {
    let state = registeredState()
    state = draw(state, 100)
    expectAtomicFailure(
      state,
      { type: 'bringBoardCardToFront', instanceId: firstId },
      'NO_STATE_CHANGE',
    )
  })

  it('a later bring-to-front reverses a previous one (order is always by MRU, never sticky)', () => {
    const state = preparedState()
    const front = expectSuccess(
      applyOperation(state, { type: 'bringBoardCardToFront', instanceId: firstId }),
    )
    const backToSecond = expectSuccess(
      applyOperation(front.state, { type: 'bringBoardCardToFront', instanceId: secondId }),
    )
    expect(backToSecond.state.boardCards[secondId].mru).toBeGreaterThan(
      backToSecond.state.boardCards[firstId].mru,
    )
  })

  it.each([
    { location: 'missing', instanceId: missingId },
    { location: 'Deck', instanceId: fourthId },
    { location: 'Removed', instanceId: thirdId },
  ])('rejects a $location instance without changing State', ({ instanceId }) => {
    expectAtomicFailure(
      preparedState(),
      { type: 'bringBoardCardToFront', instanceId },
      'BOARD_CARD_NOT_FOUND',
    )
  })
})

describe('shuffleDeck', () => {
  it('applies a complete different permutation without exposing the order in its Event', () => {
    const state = preparedState()
    const before = JSON.stringify(state)
    const boardBefore = state.boardCards
    const removedBefore = state.removedInstanceIds
    const result = expectSuccess(
      applyOperation(state, {
        type: 'shuffleDeck',
        instanceIds: [sixthId, fourthId, fifthId],
      }),
    )

    expect(result.state.deck?.instanceIds).toEqual([sixthId, fourthId, fifthId])
    expect(new Set(result.state.deck?.instanceIds)).toEqual(
      new Set([fourthId, fifthId, sixthId]),
    )
    expect(result.state.boardCards).toEqual(boardBefore)
    expect(result.state.removedInstanceIds).toEqual(removedBefore)
    expect(result.state.cardContents).toEqual(state.cardContents)
    expect(result.state.cardInstances).toEqual(state.cardInstances)
    expect(result.state.registeredDeckBaseline).toEqual(state.registeredDeckBaseline)
    expect(result.state.nextMru).toBe(state.nextMru)
    expect(result.events).toEqual([{ type: 'deckShuffled' }])
    expect(Object.keys(result.events[0])).toEqual(['type'])
    expect(inspectTableState(result.state)).toEqual([])
    expect(locatedCardCount(result.state)).toBe(allIds.length)
    expect(JSON.stringify(state)).toBe(before)
    expectDeepFrozen(result.state)
  })

  it.each([
    { problem: 'duplicate', instanceIds: [fourthId, fourthId, fifthId] },
    { problem: 'missing', instanceIds: [fourthId, fifthId] },
    { problem: 'unknown', instanceIds: [fourthId, fifthId, missingId] },
    { problem: 'extra', instanceIds: [fourthId, fifthId, sixthId, missingId] },
    { problem: 'Board member substitution', instanceIds: [fourthId, fifthId, firstId] },
    { problem: 'Removed member substitution', instanceIds: [fourthId, fifthId, thirdId] },
  ])('rejects a $problem deck order atomically', ({ instanceIds }) => {
    expectAtomicFailure(
      preparedState(),
      { type: 'shuffleDeck', instanceIds },
      'INVALID_DECK_ORDER',
    )
  })

  it('rejects a non-array runtime deck order atomically', () => {
    expectAtomicFailure(
      preparedState(),
      { type: 'shuffleDeck', instanceIds: null } as unknown as CoreOperation,
      'INVALID_DECK_ORDER',
    )
  })

  it('treats the current order as NO_STATE_CHANGE', () => {
    const state = preparedState()
    expectAtomicFailure(
      state,
      { type: 'shuffleDeck', instanceIds: [...(state.deck?.instanceIds ?? [])] },
      'NO_STATE_CHANGE',
    )
  })

  it('fails safely when no Deck is registered', () => {
    expectAtomicFailure(
      createInitialTableState(),
      { type: 'shuffleDeck', instanceIds: [] },
      'EMPTY_DECK',
    )
  })

  it('treats the only complete permutation of an empty registered Deck as NO_STATE_CHANGE', () => {
    const state = registeredState([])
    expectAtomicFailure(state, { type: 'shuffleDeck', instanceIds: [] }, 'NO_STATE_CHANGE')
  })
})

describe('takeCardFromDeck', () => {
  it('takes a NAMED Deck member from the middle, preserving the relative order of the rest', () => {
    const state = preparedState()
    const before = JSON.stringify(state)
    const otherBoardCard = state.boardCards[firstId]
    expect(state.deck?.instanceIds).toEqual([fourthId, fifthId, sixthId])

    const result = expectSuccess(
      applyOperation(state, {
        type: 'takeCardFromDeck',
        instanceId: fifthId,
        boardPosition: { x: 400, y: 400 },
      }),
    )

    expect(result.state.deck?.instanceIds).toEqual([fourthId, sixthId])
    expect(result.state.boardCards[fifthId]).toEqual({
      instanceId: fifthId,
      position: { x: 400, y: 400 },
      face: 'back',
      rotation: 0,
      mru: state.nextMru,
    })
    expect(result.state.boardCards[firstId]).toEqual(otherBoardCard)
    expect(result.state.nextMru).toBe(state.nextMru + 1)
    expect(result.events).toEqual([
      { type: 'cardTakenFromDeck', instanceId: fifthId, position: { x: 400, y: 400 } },
    ])
    expect(inspectTableState(result.state)).toEqual([])
    expect(locatedCardCount(result.state)).toBe(allIds.length)
    expect(JSON.stringify(state)).toBe(before)
    expectDeepFrozen(result.state)
  })

  it('takes the top card, behaving exactly like drawTopCard', () => {
    const state = preparedState()
    const result = expectSuccess(
      applyOperation(state, {
        type: 'takeCardFromDeck',
        instanceId: fourthId,
        boardPosition: { x: 1, y: 2 },
      }),
    )
    expect(result.state.deck?.instanceIds).toEqual([fifthId, sixthId])
    expect(result.state.boardCards[fourthId]).toMatchObject({ face: 'back', rotation: 0 })
  })

  it('takes the bottom card, leaving the remaining order unchanged', () => {
    const state = preparedState()
    const result = expectSuccess(
      applyOperation(state, {
        type: 'takeCardFromDeck',
        instanceId: sixthId,
        boardPosition: { x: 1, y: 2 },
      }),
    )
    expect(result.state.deck?.instanceIds).toEqual([fourthId, fifthId])
  })

  it('empties the Deck cleanly when the last remaining card is taken', () => {
    const state = registeredState([firstId])
    const result = expectSuccess(
      applyOperation(state, {
        type: 'takeCardFromDeck',
        instanceId: firstId,
        boardPosition: { x: 0, y: 0 },
      }),
    )
    expect(result.state.deck?.instanceIds).toEqual([])
    expect(result.state.boardCards[firstId]).toBeTruthy()
    expect(inspectTableState(result.state)).toEqual([])
  })

  it('never mutates other Board Cards, the removed list, or the registries', () => {
    const state = preparedState()
    const result = expectSuccess(
      applyOperation(state, {
        type: 'takeCardFromDeck',
        instanceId: fifthId,
        boardPosition: { x: 10, y: 10 },
      }),
    )
    expect(result.state.removedInstanceIds).toEqual(state.removedInstanceIds)
    expect(result.state.cardContents).toEqual(state.cardContents)
    expect(result.state.cardInstances).toEqual(state.cardInstances)
    expect(result.state.registeredDeckBaseline).toEqual(state.registeredDeckBaseline)
  })

  it('fails atomically when no Deck is registered', () => {
    expectAtomicFailure(
      createInitialTableState(),
      { type: 'takeCardFromDeck', instanceId: firstId, boardPosition: { x: 0, y: 0 } },
      'EMPTY_DECK',
    )
  })

  it.each([
    { location: 'missing', instanceId: missingId },
    { location: 'Board', instanceId: firstId },
    { location: 'Removed', instanceId: thirdId },
  ])('rejects a $location instance without changing State', ({ instanceId }) => {
    expectAtomicFailure(
      preparedState(),
      { type: 'takeCardFromDeck', instanceId, boardPosition: { x: 0, y: 0 } },
      'DECK_CARD_NOT_FOUND',
    )
  })

  it.each(['__proto__', 'constructor', 'prototype', 'toString', 'valueOf'])(
    'takes a registered reserved ID %s onto the Board without prototype pollution',
    (rawId) => {
      const reservedId = asInstanceId(rawId)
      const registration = expectSuccess(
        applyOperation(createInitialTableState(), {
          type: 'registerDeck',
          cardContents: [content],
          cardInstances: [{ instanceId: reservedId, contentId }],
          initialOrder: [reservedId],
          deckPosition: { x: 0, y: 0 },
          cardSize: { width: 63, height: 88 },
        }),
      )
      const taken = expectSuccess(
        applyOperation(registration.state, {
          type: 'takeCardFromDeck',
          instanceId: reservedId,
          boardPosition: { x: 10, y: 20 },
        }),
      )

      expect(Object.hasOwn(taken.state.boardCards, reservedId)).toBe(true)
      expect(Object.getPrototypeOf(taken.state.boardCards)).toBe(Object.prototype)
      expect(taken.state.boardCards[reservedId]).toMatchObject({ face: 'back', rotation: 0 })
      expect(inspectTableState(taken.state)).toEqual([])
    },
  )
})

describe('Stage 3 invariant and prototype safety', () => {
  it('detects an invalid Board face in an externally constructed State', () => {
    const state = preparedState()
    const invalid: TableState = {
      ...state,
      boardCards: {
        ...state.boardCards,
        [firstId]: { ...state.boardCards[firstId], face: 'sideways' },
      } as unknown as TableState['boardCards'],
    }

    expect(inspectTableState(invalid).map((violation) => violation.code)).toContain(
      'INVALID_BOARD_FACE',
    )
  })

  it('detects an invalid Board rotation in an externally constructed State', () => {
    const state = preparedState()
    const invalid: TableState = {
      ...state,
      boardCards: {
        ...state.boardCards,
        [firstId]: { ...state.boardCards[firstId], rotation: 45 },
      } as unknown as TableState['boardCards'],
    }

    expect(inspectTableState(invalid).map((violation) => violation.code)).toContain(
      'INVALID_BOARD_ROTATION',
    )
  })

  const reservedIds = ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf']
  const reservedMissingCases = reservedIds.flatMap((rawInstanceId) => [
    {
      name: `face ${rawInstanceId}`,
      operation: {
        type: 'setBoardCardFace',
        instanceId: asInstanceId(rawInstanceId),
        face: 'front',
      } as CoreOperation,
    },
    {
      name: `rotation ${rawInstanceId}`,
      operation: {
        type: 'rotateBoardCard',
        instanceId: asInstanceId(rawInstanceId),
        rotation: 90,
      } as CoreOperation,
    },
  ])

  it.each(reservedMissingCases)('$name safely rejects a missing reserved ID', ({ operation }) => {
    expectAtomicFailure(preparedState(), operation, 'BOARD_CARD_NOT_FOUND')
  })

  it.each(reservedIds)(
    'changes face and rotation for registered reserved ID %s without prototype pollution',
    (rawId) => {
      const reservedId = asInstanceId(rawId)
      const registration = expectSuccess(
        applyOperation(createInitialTableState(), {
          type: 'registerDeck',
          cardContents: [content],
          cardInstances: [{ instanceId: reservedId, contentId }],
          initialOrder: [reservedId],
          deckPosition: { x: 0, y: 0 },
          cardSize: { width: 63, height: 88 },
        }),
      )
      const drawn = expectSuccess(
        applyOperation(registration.state, {
          type: 'drawTopCard',
          boardPosition: { x: 10, y: 20 },
        }),
      )
      const faced = expectSuccess(
        applyOperation(drawn.state, {
          type: 'setBoardCardFace',
          instanceId: reservedId,
          face: 'front',
        }),
      )
      const rotated = expectSuccess(
        applyOperation(faced.state, {
          type: 'rotateBoardCard',
          instanceId: reservedId,
          rotation: 90,
        }),
      )

      expect(Object.hasOwn(rotated.state.boardCards, reservedId)).toBe(true)
      expect(Object.getPrototypeOf(rotated.state.boardCards)).toBe(Object.prototype)
      expect(rotated.state.boardCards[reservedId]).toMatchObject({
        face: 'front',
        rotation: 90,
      })
      expect(inspectTableState(rotated.state)).toEqual([])
    },
  )

  it('shuffles registered reserved IDs without changing registry prototypes', () => {
    const reservedInstanceIds = reservedIds.map(asInstanceId)
    const state = registeredState(reservedInstanceIds)
    const reversed = [...reservedInstanceIds].reverse()
    const result = expectSuccess(
      applyOperation(state, { type: 'shuffleDeck', instanceIds: reversed }),
    )

    expect(result.state.deck?.instanceIds).toEqual(reversed)
    expect(Object.getPrototypeOf(result.state.cardInstances)).toBe(Object.prototype)
    expect(inspectTableState(result.state)).toEqual([])
  })
})
