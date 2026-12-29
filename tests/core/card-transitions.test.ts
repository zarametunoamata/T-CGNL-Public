import { describe, expect, it } from 'vitest'
import {
  applyOperation,
  asAssetId,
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

const contentId = asContentId('transition-content')
const firstId = asInstanceId('transition-instance-1')
const secondId = asInstanceId('transition-instance-2')
const thirdId = asInstanceId('transition-instance-3')
const missingId = asInstanceId('transition-instance-missing')

const content: CardContent = {
  contentId,
  name: 'Transition test card',
  notes: ['Board transition fixture'],
}

function registrationOperation(
  instanceIds = [firstId, secondId, thirdId],
): RegisterDeckOperation {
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

function registeredState(instanceIds = [firstId, secondId, thirdId]): TableState {
  return expectSuccess(
    applyOperation(createInitialTableState(), registrationOperation(instanceIds)),
  ).state
}

function drawnState(instanceIds = [firstId, secondId, thirdId]): TableState {
  return expectSuccess(
    applyOperation(registeredState(instanceIds), {
      type: 'drawTopCard',
      boardPosition: { x: 120, y: 140 },
    }),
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

function expectRegistrationAndLocationCounts(state: TableState, count: number): void {
  expect(Object.keys(state.cardInstances)).toHaveLength(count)
  expect(locatedCardCount(state)).toBe(count)
}

describe('Board card transitions', () => {
  it('returns a Board card to Deck top atomically and emits matching placement', () => {
    const state = drawnState()
    const before = JSON.stringify(state)
    const result = expectSuccess(
      applyOperation(state, {
        type: 'returnBoardCardToDeck',
        instanceId: firstId,
        placement: 'top',
      }),
    )

    expect(Object.hasOwn(result.state.boardCards, firstId)).toBe(false)
    expect(result.state.deck?.instanceIds).toEqual([firstId, secondId, thirdId])
    expect(result.state.removedInstanceIds).toEqual([])
    expect(result.state.cardContents).toEqual(state.cardContents)
    expect(result.state.cardInstances).toEqual(state.cardInstances)
    expect(result.state.registeredDeckBaseline).toEqual(state.registeredDeckBaseline)
    expect(result.state.nextMru).toBe(state.nextMru)
    expectRegistrationAndLocationCounts(result.state, 3)
    expect(inspectTableState(result.state)).toEqual([])
    expect(result.events).toEqual([
      { type: 'boardCardReturnedToDeck', instanceId: firstId, placement: 'top' },
    ])
    expect(result.events[0].instanceId).toBe(result.state.deck?.instanceIds[0])
    expect(JSON.stringify(state)).toBe(before)
    expectDeepFrozen(result.state)
  })

  it('returns a Board card to Deck bottom while preserving the existing Deck order', () => {
    const state = drawnState()
    const before = JSON.stringify(state)
    const result = expectSuccess(
      applyOperation(state, {
        type: 'returnBoardCardToDeck',
        instanceId: firstId,
        placement: 'bottom',
      }),
    )

    expect(Object.hasOwn(result.state.boardCards, firstId)).toBe(false)
    expect(result.state.deck?.instanceIds).toEqual([secondId, thirdId, firstId])
    expect(result.state.removedInstanceIds).toEqual([])
    expect(result.state.registeredDeckBaseline).toEqual(state.registeredDeckBaseline)
    expect(result.state.nextMru).toBe(state.nextMru)
    expectRegistrationAndLocationCounts(result.state, 3)
    expect(inspectTableState(result.state)).toEqual([])
    expect(result.events).toEqual([
      { type: 'boardCardReturnedToDeck', instanceId: firstId, placement: 'bottom' },
    ])
    expect(result.events[0].instanceId).toBe(result.state.deck?.instanceIds.at(-1))
    expect(JSON.stringify(state)).toBe(before)
    expectDeepFrozen(result.state)
  })

  it('moves a Board card to Removed exactly once and emits a matching event', () => {
    const state = drawnState()
    const before = JSON.stringify(state)
    const result = expectSuccess(
      applyOperation(state, { type: 'removeBoardCard', instanceId: firstId }),
    )

    expect(Object.hasOwn(result.state.boardCards, firstId)).toBe(false)
    expect(result.state.deck?.instanceIds).toEqual([secondId, thirdId])
    expect(result.state.removedInstanceIds).toEqual([firstId])
    expect(result.state.removedInstanceIds.filter((id) => id === firstId)).toHaveLength(1)
    expect(result.state.cardContents).toEqual(state.cardContents)
    expect(result.state.cardInstances).toEqual(state.cardInstances)
    expect(result.state.registeredDeckBaseline).toEqual(state.registeredDeckBaseline)
    expect(result.state.nextMru).toBe(state.nextMru)
    expectRegistrationAndLocationCounts(result.state, 3)
    expect(inspectTableState(result.state)).toEqual([])
    expect(result.events).toEqual([{ type: 'boardCardRemoved', instanceId: firstId }])
    expect(result.events[0].instanceId).toBe(result.state.removedInstanceIds[0])
    expect(JSON.stringify(state)).toBe(before)
    expectDeepFrozen(result.state)
  })

  it('discards Board-only face and rotation before drawing the returned top card again', () => {
    const drawn = drawnState()
    const customized: TableState = {
      ...drawn,
      boardCards: {
        ...drawn.boardCards,
        [firstId]: { ...drawn.boardCards[firstId], face: 'front', rotation: 270 },
      },
    }
    expect(inspectTableState(customized)).toEqual([])

    const returned = expectSuccess(
      applyOperation(customized, {
        type: 'returnBoardCardToDeck',
        instanceId: firstId,
        placement: 'top',
      }),
    )
    const redrawn = expectSuccess(
      applyOperation(returned.state, {
        type: 'drawTopCard',
        boardPosition: { x: 300, y: 320 },
      }),
    )

    expect(redrawn.events[0]).toMatchObject({ type: 'cardDrawn', instanceId: firstId })
    expect(redrawn.state.boardCards[firstId]).toMatchObject({
      instanceId: firstId,
      face: 'back',
      rotation: 0,
    })
    expect(redrawn.state.deck?.instanceIds).toEqual([secondId, thirdId])
    expect(inspectTableState(redrawn.state)).toEqual([])
  })

  const missingOperationCases: ReadonlyArray<{
    readonly name: string
    readonly operation: CoreOperation
  }> = [
    {
      name: 'returnBoardCardToDeck',
      operation: {
        type: 'returnBoardCardToDeck',
        instanceId: missingId,
        placement: 'top',
      },
    },
    {
      name: 'removeBoardCard',
      operation: { type: 'removeBoardCard', instanceId: missingId },
    },
  ]

  it.each(missingOperationCases)(
    '$name safely rejects a missing Board card without partial changes',
    ({ operation }) => {
      const state = drawnState()
      const before = JSON.stringify(state)
      const result = applyOperation(state, operation)

      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.error.code).toBe('BOARD_CARD_NOT_FOUND')
      expect(result.state).toBe(state)
      expect(result.events).toEqual([])
      expect(JSON.stringify(state)).toBe(before)
    },
  )

  it('rejects return to Deck when the input has no usable Deck', () => {
    const drawn = drawnState()
    const invalid: TableState = { ...drawn, deck: null }
    const before = JSON.stringify(invalid)
    const result = applyOperation(invalid, {
      type: 'returnBoardCardToDeck',
      instanceId: firstId,
      placement: 'top',
    })

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('INVALID_INPUT_STATE')
    expect(result.state).toBe(invalid)
    expect(result.events).toEqual([])
    expect(JSON.stringify(invalid)).toBe(before)
  })

  it('rejects an invalid runtime placement atomically', () => {
    const state = drawnState()
    const before = JSON.stringify(state)
    const operation = {
      type: 'returnBoardCardToDeck',
      instanceId: firstId,
      placement: 'middle',
    } as unknown as CoreOperation
    const result = applyOperation(state, operation)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('INVALID_DECK_PLACEMENT')
    expect(result.state).toBe(state)
    expect(result.events).toEqual([])
    expect(JSON.stringify(state)).toBe(before)
  })

  it.each([
    { name: 'return to Deck', operation: 'return' as const },
    { name: 'move to Removed', operation: 'remove' as const },
  ])('does not roll nextMru back after $name', ({ operation }) => {
    const drawn = drawnState()
    const moved = expectSuccess(
      applyOperation(drawn, {
        type: 'moveBoardCard',
        instanceId: firstId,
        position: { x: 220, y: 240 },
      }),
    )
    const nextMruBefore = moved.state.nextMru
    const result = expectSuccess(
      operation === 'return'
        ? applyOperation(moved.state, {
            type: 'returnBoardCardToDeck',
            instanceId: firstId,
            placement: 'top',
          })
        : applyOperation(moved.state, { type: 'removeBoardCard', instanceId: firstId }),
    )

    expect(result.state.nextMru).toBe(nextMruBefore)
    expect(inspectTableState(result.state)).toEqual([])
  })
})

describe('Draw face', () => {
  const draw = (face?: unknown): OperationResult =>
    applyOperation(registeredState(), {
      type: 'drawTopCard',
      boardPosition: { x: 1, y: 2 },
      ...(face === undefined ? {} : { face }),
    } as CoreOperation)

  it.each([
    [undefined, 'back'],
    ['back', 'back'],
    ['front', 'front'],
  ])('draws the top card with face %s as %s, keeping the Deck order', (face, expected) => {
    const { state } = expectSuccess(draw(face))
    expect(state.boardCards[firstId]).toMatchObject({ face: expected, rotation: 0 })
    expect(state.deck?.instanceIds).toEqual([secondId, thirdId])
    expect(inspectTableState(state)).toEqual([])
  })

  it('rejects an unsupported face without drawing', () => {
    const before = registeredState()
    const result = applyOperation(before, {
      type: 'drawTopCard',
      boardPosition: { x: 1, y: 2 },
      face: 'side',
    } as unknown as CoreOperation)
    expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_CARD_FACE' } })
    expect(result.state).toBe(before)
  })
})

describe('Board transition prototype safety', () => {
  const reservedInstanceIds = ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf']
  const reservedMissingCases = reservedInstanceIds.flatMap((rawInstanceId) => [
    {
      name: `return ${rawInstanceId}`,
      operation: {
        type: 'returnBoardCardToDeck',
        instanceId: asInstanceId(rawInstanceId),
        placement: 'top',
      } as CoreOperation,
    },
    {
      name: `remove ${rawInstanceId}`,
      operation: {
        type: 'removeBoardCard',
        instanceId: asInstanceId(rawInstanceId),
      } as CoreOperation,
    },
  ])

  it.each(reservedMissingCases)('$name safely rejects a missing reserved ID', ({ operation }) => {
    const state = drawnState()
    const result = applyOperation(state, operation)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('BOARD_CARD_NOT_FOUND')
    expect(result.state).toBe(state)
    expect(result.events).toEqual([])
  })

  it.each(reservedInstanceIds)(
    'registers and transitions reserved instance ID %s without prototype pollution',
    (rawId) => {
      const reservedContentId = asContentId(rawId)
      const reservedInstanceId = asInstanceId(rawId)
      const registration = expectSuccess(
        applyOperation(createInitialTableState(), {
          type: 'registerDeck',
          cardContents: [
            {
              contentId: reservedContentId,
              name: rawId,
              imageAssetId: asAssetId(rawId),
              notes: [rawId],
            },
          ],
          cardInstances: [
            { instanceId: reservedInstanceId, contentId: reservedContentId },
          ],
          initialOrder: [reservedInstanceId],
          deckPosition: { x: 0, y: 0 },
          cardSize: { width: 63, height: 88 },
        }),
      )
      expect(Object.hasOwn(registration.state.cardContents, reservedContentId)).toBe(true)
      expect(Object.hasOwn(registration.state.cardInstances, reservedInstanceId)).toBe(true)
      expect(Object.getPrototypeOf(registration.state.cardContents)).toBe(Object.prototype)
      expect(Object.getPrototypeOf(registration.state.cardInstances)).toBe(Object.prototype)

      const draw = expectSuccess(
        applyOperation(registration.state, {
          type: 'drawTopCard',
          boardPosition: { x: 10, y: 20 },
        }),
      )
      expect(Object.hasOwn(draw.state.boardCards, reservedInstanceId)).toBe(true)
      expect(Object.getPrototypeOf(draw.state.boardCards)).toBe(Object.prototype)

      const move = expectSuccess(
        applyOperation(draw.state, {
          type: 'moveBoardCard',
          instanceId: reservedInstanceId,
          position: { x: 30, y: 40 },
        }),
      )
      const returned = expectSuccess(
        applyOperation(move.state, {
          type: 'returnBoardCardToDeck',
          instanceId: reservedInstanceId,
          placement: 'top',
        }),
      )
      const redrawn = expectSuccess(
        applyOperation(returned.state, {
          type: 'drawTopCard',
          boardPosition: { x: 50, y: 60 },
        }),
      )
      const removed = expectSuccess(
        applyOperation(redrawn.state, {
          type: 'removeBoardCard',
          instanceId: reservedInstanceId,
        }),
      )

      for (const state of [
        registration.state,
        draw.state,
        move.state,
        returned.state,
        redrawn.state,
        removed.state,
      ]) {
        expect(inspectTableState(state)).toEqual([])
      }
      expect(Object.hasOwn(removed.state.boardCards, reservedInstanceId)).toBe(false)
      expect(removed.state.removedInstanceIds).toEqual([reservedInstanceId])
      expect(removed.state.registeredDeckBaseline?.initialInstanceIds).toEqual([
        reservedInstanceId,
      ])
      expect(Object.getPrototypeOf(removed.state.boardCards)).toBe(Object.prototype)
    },
  )
})
