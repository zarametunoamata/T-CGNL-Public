import type { ContentId, InstanceId } from './ids'
import { inspectTableState, type InvariantViolation } from './invariants'
import {
  freezeTableState,
  type BoardCardState,
  type CardContent,
  type CardFace,
  type CardInstance,
  type CardRotation,
  type CardSize,
  type Point,
  type TableState,
} from './model'
import { hasOwnKey, withoutOwnKey } from './record'

export type DeckPlacement = 'top' | 'bottom'

export interface RegisterDeckOperation {
  readonly type: 'registerDeck'
  readonly cardContents: readonly CardContent[]
  readonly cardInstances: readonly CardInstance[]
  /** The first ID becomes the deck top. */
  readonly initialOrder: readonly InstanceId[]
  readonly deckPosition: Point
  readonly cardSize: CardSize
}

export interface DrawTopCardOperation {
  readonly type: 'drawTopCard'
  readonly boardPosition: Point
  /** The side the drawn card shows. Omitted means `'back'`. */
  readonly face?: CardFace
}

/**
 * Stage 8D — Deck Browse "取り出す" (take out): the one Deck→Board transition
 * that can target ANY current Deck member, not only the top. Otherwise
 * identical to a default `drawTopCard` (same resulting `BoardCardState` shape:
 * face 'back', rotation 0, latest MRU) — only WHERE the removed instance comes
 * from differs. Removing a single named instance while preserving every
 * other Deck member's exact relative order is not expressible as a sequence
 * of the other existing Deck operations (`drawTopCard` only ever removes
 * index 0; `shuffleDeck` requires a full permutation and would reorder
 * every other card, which Stage 8D's Browse contract explicitly forbids as
 * an implicit side effect of taking a card out) — so this is a new,
 * minimal, `drawTopCard`-shaped primitive rather than a workaround.
 */
export interface TakeCardFromDeckOperation {
  readonly type: 'takeCardFromDeck'
  readonly instanceId: InstanceId
  readonly boardPosition: Point
}

export interface MoveBoardCardOperation {
  readonly type: 'moveBoardCard'
  readonly instanceId: InstanceId
  readonly position: Point
}

export interface ReturnBoardCardToDeckOperation {
  readonly type: 'returnBoardCardToDeck'
  readonly instanceId: InstanceId
  readonly placement: DeckPlacement
}

export interface RemoveBoardCardOperation {
  readonly type: 'removeBoardCard'
  readonly instanceId: InstanceId
}

export interface SetBoardCardFaceOperation {
  readonly type: 'setBoardCardFace'
  readonly instanceId: InstanceId
  readonly face: CardFace
}

export interface RotateBoardCardOperation {
  readonly type: 'rotateBoardCard'
  readonly instanceId: InstanceId
  readonly rotation: CardRotation
}

/**
 * Stage 8G Hands-on Follow-up 2 §10-§12/§46 — bumps ONLY a Board Card's own
 * `mru` (frontmost-among-Board-Cards ordering), with no other field change.
 * Before this, MRU only ever moved as a SIDE EFFECT of a successful Move/
 * Rotate/Flip; the request now requires a plain single click (select, no
 * other change) to ALSO bring a Card to front — there was no existing
 * operation that could express "bump MRU alone." Adding this ONE minimal,
 * `moveBoardCard`-shaped primitive (same success/no-op/not-found contract,
 * same `nextMru` counter) is what §46 itself asks for ("MRUがCore側の...
 * 既存mechanism利用...新しいsecond authority禁止") — the alternative, an
 * independent Formal-local MRU/z-order tracked outside Core, would be
 * exactly the forbidden second authority; this instead keeps Core's own
 * `mru` field the one and only source of Board Card stacking order.
 */
export interface BringBoardCardToFrontOperation {
  readonly type: 'bringBoardCardToFront'
  readonly instanceId: InstanceId
}

export interface ShuffleDeckOperation {
  readonly type: 'shuffleDeck'
  readonly instanceIds: readonly InstanceId[]
}

export type CoreOperation =
  | RegisterDeckOperation
  | DrawTopCardOperation
  | TakeCardFromDeckOperation
  | MoveBoardCardOperation
  | ReturnBoardCardToDeckOperation
  | RemoveBoardCardOperation
  | SetBoardCardFaceOperation
  | RotateBoardCardOperation
  | BringBoardCardToFrontOperation
  | ShuffleDeckOperation

export interface DeckRegisteredEvent {
  readonly type: 'deckRegistered'
  readonly initialOrder: readonly InstanceId[]
}

export interface CardDrawnEvent {
  readonly type: 'cardDrawn'
  readonly instanceId: InstanceId
  readonly position: Point
}

export interface CardTakenFromDeckEvent {
  readonly type: 'cardTakenFromDeck'
  readonly instanceId: InstanceId
  readonly position: Point
}

export interface BoardCardMovedEvent {
  readonly type: 'boardCardMoved'
  readonly instanceId: InstanceId
  readonly from: Point
  readonly to: Point
}

export interface BoardCardReturnedToDeckEvent {
  readonly type: 'boardCardReturnedToDeck'
  readonly instanceId: InstanceId
  readonly placement: DeckPlacement
}

export interface BoardCardRemovedEvent {
  readonly type: 'boardCardRemoved'
  readonly instanceId: InstanceId
}

export interface BoardCardFaceChangedEvent {
  readonly type: 'boardCardFaceChanged'
  readonly instanceId: InstanceId
  readonly from: CardFace
  readonly to: CardFace
}

export interface BoardCardRotatedEvent {
  readonly type: 'boardCardRotated'
  readonly instanceId: InstanceId
  readonly from: CardRotation
  readonly to: CardRotation
}

export interface DeckShuffledEvent {
  readonly type: 'deckShuffled'
}

export interface BoardCardBroughtToFrontEvent {
  readonly type: 'boardCardBroughtToFront'
  readonly instanceId: InstanceId
}

export type CoreEvent =
  | DeckRegisteredEvent
  | CardDrawnEvent
  | CardTakenFromDeckEvent
  | BoardCardMovedEvent
  | BoardCardReturnedToDeckEvent
  | BoardCardRemovedEvent
  | BoardCardFaceChangedEvent
  | BoardCardRotatedEvent
  | BoardCardBroughtToFrontEvent
  | DeckShuffledEvent

export type CoreOperationErrorCode =
  | 'INVALID_INPUT_STATE'
  | 'DECK_ALREADY_REGISTERED'
  | 'INVALID_DECK_REGISTRATION'
  | 'EMPTY_DECK'
  | 'DECK_CARD_NOT_FOUND'
  | 'BOARD_CARD_NOT_FOUND'
  | 'INVALID_CARD_FACE'
  | 'INVALID_CARD_ROTATION'
  | 'INVALID_DECK_PLACEMENT'
  | 'INVALID_DECK_ORDER'
  | 'NO_STATE_CHANGE'
  | 'INVARIANT_VIOLATION'

export interface CoreOperationError {
  readonly code: CoreOperationErrorCode
  readonly message: string
  readonly invariantViolations?: readonly InvariantViolation[]
}

export interface OperationSuccess {
  readonly ok: true
  readonly state: TableState
  readonly events: readonly CoreEvent[]
}

export interface OperationFailure {
  readonly ok: false
  /** The exact input reference; failed operations never expose a partial state. */
  readonly state: TableState
  readonly events: readonly []
  readonly error: CoreOperationError
}

export type OperationResult = OperationSuccess | OperationFailure

function failure(
  state: TableState,
  code: CoreOperationErrorCode,
  message: string,
  invariantViolations?: readonly InvariantViolation[],
): OperationFailure {
  return Object.freeze({
    ok: false,
    state,
    events: Object.freeze([] as const),
    error: Object.freeze({ code, message, invariantViolations }),
  })
}

function freezeEvent(event: CoreEvent): CoreEvent {
  if (event.type === 'deckRegistered') {
    return Object.freeze({ ...event, initialOrder: Object.freeze([...event.initialOrder]) })
  }
  if (event.type === 'cardDrawn' || event.type === 'cardTakenFromDeck') {
    return Object.freeze({ ...event, position: Object.freeze({ ...event.position }) })
  }
  if (event.type === 'boardCardMoved') {
    return Object.freeze({
      ...event,
      from: Object.freeze({ ...event.from }),
      to: Object.freeze({ ...event.to }),
    })
  }
  return Object.freeze({ ...event })
}

function success(
  inputState: TableState,
  candidateState: TableState,
  event: CoreEvent,
): OperationSuccess | OperationFailure {
  const frozenState = freezeTableState(candidateState)
  const violations = inspectTableState(frozenState)
  if (violations.length > 0) {
    return failure(
      inputState,
      'INVARIANT_VIOLATION',
      'The operation would produce an invalid TableState',
      violations,
    )
  }

  return Object.freeze({
    ok: true,
    state: frozenState,
    events: Object.freeze([freezeEvent(event)]),
  })
}

function hasDuplicateStrings(values: readonly string[]): boolean {
  return new Set(values).size !== values.length
}

function isCardFace(value: unknown): value is CardFace {
  return value === 'front' || value === 'back'
}

function isCardRotation(value: unknown): value is CardRotation {
  return value === 0 || value === 90 || value === 180 || value === 270
}

function hasSameOrder(left: readonly InstanceId[], right: readonly InstanceId[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

function isCompleteDeckPermutation(
  current: readonly InstanceId[],
  candidate: readonly InstanceId[],
): boolean {
  if (candidate.length !== current.length || hasDuplicateStrings(candidate)) return false

  const currentIds = new Set(current)
  return candidate.every((id) => currentIds.has(id))
}

function registerDeck(state: TableState, operation: RegisterDeckOperation): OperationResult {
  if (
    state.deck ||
    state.registeredDeckBaseline ||
    Object.keys(state.cardInstances).length > 0 ||
    Object.keys(state.cardContents).length > 0 ||
    Object.keys(state.boardCards).length > 0 ||
    state.removedInstanceIds.length > 0
  ) {
    return failure(
      state,
      'DECK_ALREADY_REGISTERED',
      'Initial deck registration requires an empty TableState',
    )
  }

  const contentIds = operation.cardContents.map((content) => content.contentId)
  const instanceIds = operation.cardInstances.map((instance) => instance.instanceId)
  if (hasDuplicateStrings(contentIds) || hasDuplicateStrings(instanceIds)) {
    return failure(
      state,
      'INVALID_DECK_REGISTRATION',
      'Card content IDs and instance IDs must be unique',
    )
  }

  const cardContents = Object.fromEntries(
    operation.cardContents.map((content) => [content.contentId, content]),
  ) as Record<ContentId, CardContent>
  const cardInstances = Object.fromEntries(
    operation.cardInstances.map((instance) => [instance.instanceId, instance]),
  ) as Record<InstanceId, CardInstance>

  return success(
    state,
    {
      cardContents,
      cardInstances,
      deck: {
        instanceIds: operation.initialOrder,
        position: operation.deckPosition,
        cardSize: operation.cardSize,
      },
      boardCards: {},
      removedInstanceIds: [],
      registeredDeckBaseline: { initialInstanceIds: operation.initialOrder },
      nextMru: state.nextMru,
    },
    { type: 'deckRegistered', initialOrder: operation.initialOrder },
  )
}

function drawTopCard(state: TableState, operation: DrawTopCardOperation): OperationResult {
  if (!state.deck || state.deck.instanceIds.length === 0) {
    return failure(state, 'EMPTY_DECK', 'Cannot draw from an empty deck')
  }
  const face = operation.face ?? 'back'
  if (!isCardFace(face)) {
    return failure(state, 'INVALID_CARD_FACE', `Unsupported card face: ${String(face)}`)
  }

  const [instanceId, ...remainingInstanceIds] = state.deck.instanceIds
  const boardCard: BoardCardState = {
    instanceId,
    position: operation.boardPosition,
    face,
    rotation: 0,
    mru: state.nextMru,
  }

  return success(
    state,
    {
      ...state,
      deck: { ...state.deck, instanceIds: remainingInstanceIds },
      boardCards: { ...state.boardCards, [instanceId]: boardCard },
      nextMru: state.nextMru + 1,
    },
    { type: 'cardDrawn', instanceId, position: operation.boardPosition },
  )
}

/**
 * Stage 8D — take a NAMED Deck member (not necessarily the top) onto the
 * Board. Mirrors `drawTopCard` exactly except for locating the instance:
 * `.filter()` removes it from wherever it sits, preserving every other
 * Deck member's relative order untouched (never a `shuffleDeck` reorder).
 */
function takeCardFromDeck(
  state: TableState,
  operation: TakeCardFromDeckOperation,
): OperationResult {
  if (!state.deck) {
    return failure(state, 'EMPTY_DECK', 'Cannot take a card without a registered deck')
  }
  if (!state.deck.instanceIds.includes(operation.instanceId)) {
    return failure(
      state,
      'DECK_CARD_NOT_FOUND',
      `${String(operation.instanceId)} is not in the deck`,
    )
  }

  const remainingInstanceIds = state.deck.instanceIds.filter((id) => id !== operation.instanceId)
  const boardCard: BoardCardState = {
    instanceId: operation.instanceId,
    position: operation.boardPosition,
    face: 'back',
    rotation: 0,
    mru: state.nextMru,
  }

  return success(
    state,
    {
      ...state,
      deck: { ...state.deck, instanceIds: remainingInstanceIds },
      boardCards: { ...state.boardCards, [operation.instanceId]: boardCard },
      nextMru: state.nextMru + 1,
    },
    {
      type: 'cardTakenFromDeck',
      instanceId: operation.instanceId,
      position: operation.boardPosition,
    },
  )
}

function moveBoardCard(state: TableState, operation: MoveBoardCardOperation): OperationResult {
  if (!hasOwnKey(state.boardCards, operation.instanceId)) {
    return failure(
      state,
      'BOARD_CARD_NOT_FOUND',
      `${String(operation.instanceId)} is not on the board`,
    )
  }
  const current = state.boardCards[operation.instanceId]

  if (current.position.x === operation.position.x && current.position.y === operation.position.y) {
    return failure(state, 'NO_STATE_CHANGE', 'The board card is already at that position')
  }

  const moved: BoardCardState = {
    ...current,
    position: operation.position,
    mru: state.nextMru,
  }

  return success(
    state,
    {
      ...state,
      boardCards: { ...state.boardCards, [operation.instanceId]: moved },
      nextMru: state.nextMru + 1,
    },
    {
      type: 'boardCardMoved',
      instanceId: operation.instanceId,
      from: current.position,
      to: operation.position,
    },
  )
}

function returnBoardCardToDeck(
  state: TableState,
  operation: ReturnBoardCardToDeckOperation,
): OperationResult {
  if (operation.placement !== 'top' && operation.placement !== 'bottom') {
    return failure(
      state,
      'INVALID_DECK_PLACEMENT',
      `Unsupported deck placement: ${String(operation.placement)}`,
    )
  }
  if (!hasOwnKey(state.boardCards, operation.instanceId)) {
    return failure(
      state,
      'BOARD_CARD_NOT_FOUND',
      `${String(operation.instanceId)} is not on the board`,
    )
  }
  if (!state.deck) {
    return failure(state, 'INVALID_INPUT_STATE', 'Cannot return a board card without a deck')
  }

  const deckInstanceIds =
    operation.placement === 'top'
      ? [operation.instanceId, ...state.deck.instanceIds]
      : [...state.deck.instanceIds, operation.instanceId]

  return success(
    state,
    {
      ...state,
      deck: { ...state.deck, instanceIds: deckInstanceIds },
      boardCards: withoutOwnKey(state.boardCards, operation.instanceId),
    },
    {
      type: 'boardCardReturnedToDeck',
      instanceId: operation.instanceId,
      placement: operation.placement,
    },
  )
}

function removeBoardCard(state: TableState, operation: RemoveBoardCardOperation): OperationResult {
  if (!hasOwnKey(state.boardCards, operation.instanceId)) {
    return failure(
      state,
      'BOARD_CARD_NOT_FOUND',
      `${String(operation.instanceId)} is not on the board`,
    )
  }

  return success(
    state,
    {
      ...state,
      boardCards: withoutOwnKey(state.boardCards, operation.instanceId),
      removedInstanceIds: [...state.removedInstanceIds, operation.instanceId],
    },
    { type: 'boardCardRemoved', instanceId: operation.instanceId },
  )
}

function setBoardCardFace(
  state: TableState,
  operation: SetBoardCardFaceOperation,
): OperationResult {
  if (!isCardFace(operation.face)) {
    return failure(state, 'INVALID_CARD_FACE', `Unsupported card face: ${String(operation.face)}`)
  }
  if (!hasOwnKey(state.boardCards, operation.instanceId)) {
    return failure(
      state,
      'BOARD_CARD_NOT_FOUND',
      `${String(operation.instanceId)} is not on the board`,
    )
  }

  const current = state.boardCards[operation.instanceId]
  if (current.face === operation.face) {
    return failure(state, 'NO_STATE_CHANGE', 'The board card already has that face')
  }

  return success(
    state,
    {
      ...state,
      boardCards: {
        ...state.boardCards,
        [operation.instanceId]: {
          ...current,
          face: operation.face,
          mru: state.nextMru,
        },
      },
      nextMru: state.nextMru + 1,
    },
    {
      type: 'boardCardFaceChanged',
      instanceId: operation.instanceId,
      from: current.face,
      to: operation.face,
    },
  )
}

function rotateBoardCard(
  state: TableState,
  operation: RotateBoardCardOperation,
): OperationResult {
  if (!isCardRotation(operation.rotation)) {
    return failure(
      state,
      'INVALID_CARD_ROTATION',
      `Unsupported card rotation: ${String(operation.rotation)}`,
    )
  }
  if (!hasOwnKey(state.boardCards, operation.instanceId)) {
    return failure(
      state,
      'BOARD_CARD_NOT_FOUND',
      `${String(operation.instanceId)} is not on the board`,
    )
  }

  const current = state.boardCards[operation.instanceId]
  if (current.rotation === operation.rotation) {
    return failure(state, 'NO_STATE_CHANGE', 'The board card already has that rotation')
  }

  return success(
    state,
    {
      ...state,
      boardCards: {
        ...state.boardCards,
        [operation.instanceId]: {
          ...current,
          rotation: operation.rotation,
          mru: state.nextMru,
        },
      },
      nextMru: state.nextMru + 1,
    },
    {
      type: 'boardCardRotated',
      instanceId: operation.instanceId,
      from: current.rotation,
      to: operation.rotation,
    },
  )
}

/**
 * Stage 8G Hands-on Follow-up 2 §10-§12/§44 — bumps `mru` alone. "Already
 * frontmost" is NO_STATE_CHANGE (§44: a no-op click on an already-front Card
 * must not touch Core at all) — computed by comparing against every OTHER
 * Board Card's `mru`, never a cached "current front id", so it stays correct
 * regardless of how cards were most recently reordered.
 */
function bringBoardCardToFront(
  state: TableState,
  operation: BringBoardCardToFrontOperation,
): OperationResult {
  if (!hasOwnKey(state.boardCards, operation.instanceId)) {
    return failure(
      state,
      'BOARD_CARD_NOT_FOUND',
      `${String(operation.instanceId)} is not on the board`,
    )
  }
  const current = state.boardCards[operation.instanceId]
  const isAlreadyFrontmost = Object.values(state.boardCards).every(
    (card) => card.instanceId === current.instanceId || card.mru < current.mru,
  )
  if (isAlreadyFrontmost) {
    return failure(state, 'NO_STATE_CHANGE', 'The board card is already frontmost')
  }

  return success(
    state,
    {
      ...state,
      boardCards: {
        ...state.boardCards,
        [operation.instanceId]: { ...current, mru: state.nextMru },
      },
      nextMru: state.nextMru + 1,
    },
    { type: 'boardCardBroughtToFront', instanceId: operation.instanceId },
  )
}

function shuffleDeck(state: TableState, operation: ShuffleDeckOperation): OperationResult {
  if (!state.deck) {
    return failure(state, 'EMPTY_DECK', 'Cannot shuffle without a registered deck')
  }
  if (!Array.isArray(operation.instanceIds)) {
    return failure(state, 'INVALID_DECK_ORDER', 'Shuffled deck order must be an array')
  }
  if (!isCompleteDeckPermutation(state.deck.instanceIds, operation.instanceIds)) {
    return failure(
      state,
      'INVALID_DECK_ORDER',
      'Shuffled deck order must be a complete permutation of the current deck',
    )
  }
  if (hasSameOrder(state.deck.instanceIds, operation.instanceIds)) {
    return failure(state, 'NO_STATE_CHANGE', 'Shuffled deck order matches the current order')
  }

  return success(
    state,
    {
      ...state,
      deck: { ...state.deck, instanceIds: operation.instanceIds },
    },
    { type: 'deckShuffled' },
  )
}

/** The only public entry point for formal Core state transitions. */
export function applyOperation(state: TableState, operation: CoreOperation): OperationResult {
  const inputViolations = inspectTableState(state)
  if (inputViolations.length > 0) {
    return failure(
      state,
      'INVALID_INPUT_STATE',
      'Cannot apply an operation to an invalid TableState',
      inputViolations,
    )
  }

  switch (operation.type) {
    case 'registerDeck':
      return registerDeck(state, operation)
    case 'drawTopCard':
      return drawTopCard(state, operation)
    case 'takeCardFromDeck':
      return takeCardFromDeck(state, operation)
    case 'moveBoardCard':
      return moveBoardCard(state, operation)
    case 'returnBoardCardToDeck':
      return returnBoardCardToDeck(state, operation)
    case 'removeBoardCard':
      return removeBoardCard(state, operation)
    case 'setBoardCardFace':
      return setBoardCardFace(state, operation)
    case 'rotateBoardCard':
      return rotateBoardCard(state, operation)
    case 'bringBoardCardToFront':
      return bringBoardCardToFront(state, operation)
    case 'shuffleDeck':
      return shuffleDeck(state, operation)
  }
}
