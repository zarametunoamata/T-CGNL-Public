import type { AssetId, ContentId, InstanceId } from './ids'

export interface Point {
  readonly x: number
  readonly y: number
}

export interface CardSize {
  readonly width: number
  readonly height: number
}

export type CardFace = 'front' | 'back'
export type CardRotation = 0 | 90 | 180 | 270

export interface CardContent {
  readonly contentId: ContentId
  readonly name: string
  readonly imageAssetId?: AssetId
  readonly notes: readonly string[]
}

export interface CardInstance {
  readonly instanceId: InstanceId
  readonly contentId: ContentId
}

export interface BoardCardState {
  readonly instanceId: InstanceId
  readonly position: Point
  readonly face: CardFace
  readonly rotation: CardRotation
  readonly mru: number
}

export interface DeckState {
  /** Index 0 is always the top of the deck. */
  readonly instanceIds: readonly InstanceId[]
  readonly position: Point
  readonly cardSize: CardSize
}

export interface RegisteredDeckBaseline {
  readonly initialInstanceIds: readonly InstanceId[]
}

export type CardContentRegistry = Readonly<Record<string, CardContent>>
export type CardInstanceRegistry = Readonly<Record<string, CardInstance>>
export type BoardCardRegistry = Readonly<Record<string, BoardCardState>>

export interface TableState {
  readonly cardContents: CardContentRegistry
  readonly cardInstances: CardInstanceRegistry
  readonly deck: DeckState | null
  readonly boardCards: BoardCardRegistry
  readonly removedInstanceIds: readonly InstanceId[]
  readonly registeredDeckBaseline: RegisteredDeckBaseline | null
  /** The value assigned to the next board operation that changes MRU. */
  readonly nextMru: number
}

function freezePoint(point: Point): Point {
  return Object.freeze({ x: point.x, y: point.y })
}

function freezeCardSize(size: CardSize): CardSize {
  return Object.freeze({ width: size.width, height: size.height })
}

/** Creates an isolated, runtime-readonly snapshot for a public Core result. */
export function freezeTableState(state: TableState): TableState {
  const cardContents = Object.fromEntries(
    Object.entries(state.cardContents).map(([key, content]) => [
      key,
      Object.freeze({ ...content, notes: Object.freeze([...content.notes]) }),
    ]),
  ) as Record<string, CardContent>

  const cardInstances = Object.fromEntries(
    Object.entries(state.cardInstances).map(([key, instance]) => [
      key,
      Object.freeze({ ...instance }),
    ]),
  ) as Record<string, CardInstance>

  const boardCards = Object.fromEntries(
    Object.entries(state.boardCards).map(([key, card]) => [
      key,
      Object.freeze({ ...card, position: freezePoint(card.position) }),
    ]),
  ) as Record<string, BoardCardState>

  const deck = state.deck
    ? Object.freeze({
        instanceIds: Object.freeze([...state.deck.instanceIds]),
        position: freezePoint(state.deck.position),
        cardSize: freezeCardSize(state.deck.cardSize),
      })
    : null

  const registeredDeckBaseline = state.registeredDeckBaseline
    ? Object.freeze({
        initialInstanceIds: Object.freeze([
          ...state.registeredDeckBaseline.initialInstanceIds,
        ]),
      })
    : null

  return Object.freeze({
    cardContents: Object.freeze(cardContents),
    cardInstances: Object.freeze(cardInstances),
    deck,
    boardCards: Object.freeze(boardCards),
    removedInstanceIds: Object.freeze([...state.removedInstanceIds]),
    registeredDeckBaseline,
    nextMru: state.nextMru,
  })
}

export function createInitialTableState(): TableState {
  return freezeTableState({
    cardContents: {},
    cardInstances: {},
    deck: null,
    boardCards: {},
    removedInstanceIds: [],
    registeredDeckBaseline: null,
    nextMru: 1,
  })
}
