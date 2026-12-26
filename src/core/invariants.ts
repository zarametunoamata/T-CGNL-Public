import type { InstanceId } from './ids'
import type { Point, TableState } from './model'

export type InvariantViolationCode =
  | 'CONTENT_KEY_MISMATCH'
  | 'INSTANCE_KEY_MISMATCH'
  | 'UNREGISTERED_CONTENT_REFERENCE'
  | 'DECK_BASELINE_MISMATCH'
  | 'DUPLICATE_DECK_INSTANCE'
  | 'DUPLICATE_BOARD_INSTANCE'
  | 'DUPLICATE_REMOVED_INSTANCE'
  | 'DUPLICATE_BASELINE_INSTANCE'
  | 'UNREGISTERED_DECK_INSTANCE'
  | 'UNREGISTERED_BOARD_INSTANCE'
  | 'UNREGISTERED_REMOVED_INSTANCE'
  | 'UNREGISTERED_BASELINE_INSTANCE'
  | 'BOARD_KEY_MISMATCH'
  | 'INSTANCE_MULTIPLE_LOCATIONS'
  | 'INSTANCE_MISSING_LOCATION'
  | 'BASELINE_MISSING_INSTANCE'
  | 'INVALID_DECK_GEOMETRY'
  | 'INVALID_BOARD_GEOMETRY'
  | 'INVALID_BOARD_FACE'
  | 'INVALID_BOARD_ROTATION'
  | 'INVALID_MRU_SEQUENCE'

export interface InvariantViolation {
  readonly code: InvariantViolationCode
  readonly message: string
  readonly instanceId?: InstanceId
}

function isFinitePoint(point: Point): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y)
}

function duplicateIds(ids: readonly InstanceId[]): InstanceId[] {
  const seen = new Set<InstanceId>()
  const duplicates = new Set<InstanceId>()

  for (const id of ids) {
    if (seen.has(id)) {
      duplicates.add(id)
    }
    seen.add(id)
  }

  return [...duplicates]
}

function addDuplicateViolations(
  violations: InvariantViolation[],
  ids: readonly InstanceId[],
  code: InvariantViolationCode,
  collectionName: string,
): void {
  for (const id of duplicateIds(ids)) {
    violations.push({
      code,
      instanceId: id,
      message: `${String(id)} is duplicated in ${collectionName}`,
    })
  }
}

export function inspectTableState(state: TableState): readonly InvariantViolation[] {
  const violations: InvariantViolation[] = []
  const registeredIds = Object.keys(state.cardInstances) as InstanceId[]
  const registered = new Set(registeredIds)
  const contentIds = new Set(Object.keys(state.cardContents))

  for (const [key, content] of Object.entries(state.cardContents)) {
    if (key !== content.contentId) {
      violations.push({
        code: 'CONTENT_KEY_MISMATCH',
        message: `CardContent key ${key} does not match ${String(content.contentId)}`,
      })
    }
  }

  for (const [key, instance] of Object.entries(state.cardInstances)) {
    if (key !== instance.instanceId) {
      violations.push({
        code: 'INSTANCE_KEY_MISMATCH',
        instanceId: instance.instanceId,
        message: `CardInstance key ${key} does not match ${String(instance.instanceId)}`,
      })
    }
    if (!contentIds.has(instance.contentId)) {
      violations.push({
        code: 'UNREGISTERED_CONTENT_REFERENCE',
        instanceId: instance.instanceId,
        message: `${String(instance.instanceId)} references unknown content ${String(instance.contentId)}`,
      })
    }
  }

  if ((state.deck === null) !== (state.registeredDeckBaseline === null)) {
    violations.push({
      code: 'DECK_BASELINE_MISMATCH',
      message: 'Deck and registered deck baseline must either both exist or both be absent',
    })
  }

  const deckIds = state.deck?.instanceIds ?? []
  const boardEntries = Object.entries(state.boardCards)
  const boardIds = boardEntries.map(([, card]) => card.instanceId)
  const removedIds = state.removedInstanceIds
  const baselineIds = state.registeredDeckBaseline?.initialInstanceIds ?? []

  addDuplicateViolations(violations, deckIds, 'DUPLICATE_DECK_INSTANCE', 'Deck')
  addDuplicateViolations(violations, boardIds, 'DUPLICATE_BOARD_INSTANCE', 'Board')
  addDuplicateViolations(violations, removedIds, 'DUPLICATE_REMOVED_INSTANCE', 'Removed')
  addDuplicateViolations(
    violations,
    baselineIds,
    'DUPLICATE_BASELINE_INSTANCE',
    'RegisteredDeckBaseline',
  )

  const locationCollections: ReadonlyArray<{
    readonly ids: readonly InstanceId[]
    readonly code: InvariantViolationCode
    readonly name: string
  }> = [
    { ids: deckIds, code: 'UNREGISTERED_DECK_INSTANCE', name: 'Deck' },
    { ids: boardIds, code: 'UNREGISTERED_BOARD_INSTANCE', name: 'Board' },
    { ids: removedIds, code: 'UNREGISTERED_REMOVED_INSTANCE', name: 'Removed' },
  ]

  for (const collection of locationCollections) {
    for (const id of collection.ids) {
      if (!registered.has(id)) {
        violations.push({
          code: collection.code,
          instanceId: id,
          message: `${String(id)} in ${collection.name} is not registered`,
        })
      }
    }
  }

  for (const [key, card] of boardEntries) {
    if (key !== card.instanceId) {
      violations.push({
        code: 'BOARD_KEY_MISMATCH',
        instanceId: card.instanceId,
        message: `Board key ${key} does not match ${String(card.instanceId)}`,
      })
    }
    if (!isFinitePoint(card.position)) {
      violations.push({
        code: 'INVALID_BOARD_GEOMETRY',
        instanceId: card.instanceId,
        message: `${String(card.instanceId)} has a non-finite board position`,
      })
    }
    if (card.face !== 'front' && card.face !== 'back') {
      violations.push({
        code: 'INVALID_BOARD_FACE',
        instanceId: card.instanceId,
        message: `${String(card.instanceId)} has an invalid face`,
      })
    }
    if (
      card.rotation !== 0 &&
      card.rotation !== 90 &&
      card.rotation !== 180 &&
      card.rotation !== 270
    ) {
      violations.push({
        code: 'INVALID_BOARD_ROTATION',
        instanceId: card.instanceId,
        message: `${String(card.instanceId)} has an invalid rotation`,
      })
    }
  }

  if (
    state.deck &&
    (!isFinitePoint(state.deck.position) ||
      !Number.isFinite(state.deck.cardSize.width) ||
      !Number.isFinite(state.deck.cardSize.height) ||
      state.deck.cardSize.width <= 0 ||
      state.deck.cardSize.height <= 0)
  ) {
    violations.push({
      code: 'INVALID_DECK_GEOMETRY',
      message: 'Deck position must be finite and card size must be positive and finite',
    })
  }

  const locations = new Map<InstanceId, number>()
  for (const id of [...deckIds, ...boardIds, ...removedIds]) {
    locations.set(id, (locations.get(id) ?? 0) + 1)
  }

  for (const id of registeredIds) {
    const count = locations.get(id) ?? 0
    if (count === 0) {
      violations.push({
        code: 'INSTANCE_MISSING_LOCATION',
        instanceId: id,
        message: `${String(id)} is registered but has no location`,
      })
    } else if (count > 1) {
      violations.push({
        code: 'INSTANCE_MULTIPLE_LOCATIONS',
        instanceId: id,
        message: `${String(id)} belongs to ${count} locations`,
      })
    }
  }

  const baseline = new Set(baselineIds)
  for (const id of baselineIds) {
    if (!registered.has(id)) {
      violations.push({
        code: 'UNREGISTERED_BASELINE_INSTANCE',
        instanceId: id,
        message: `${String(id)} in RegisteredDeckBaseline is not registered`,
      })
    }
  }
  for (const id of registeredIds) {
    if (!baseline.has(id)) {
      violations.push({
        code: 'BASELINE_MISSING_INSTANCE',
        instanceId: id,
        message: `${String(id)} is missing from RegisteredDeckBaseline`,
      })
    }
  }

  const boardMruValues = Object.values(state.boardCards).map((card) => card.mru)
  const hasInvalidBoardMru = boardMruValues.some((mru) => !Number.isSafeInteger(mru) || mru < 0)
  const highestMru = Math.max(0, ...boardMruValues)
  if (
    hasInvalidBoardMru ||
    !Number.isSafeInteger(state.nextMru) ||
    state.nextMru <= highestMru
  ) {
    violations.push({
      code: 'INVALID_MRU_SEQUENCE',
      message:
        'Board card MRU values must be non-negative safe integers, and nextMru must be greater',
    })
  }

  return Object.freeze(violations.map((violation) => Object.freeze(violation)))
}

export function isTableStateValid(state: TableState): boolean {
  return inspectTableState(state).length === 0
}
