import {
  applyOperation,
  asAssetId,
  asContentId,
  asInstanceId,
  createInitialTableState,
  type CoreOperation,
  type InstanceId,
  type TableState,
} from '../core'
import type { CgnldRuntimeAssetRegistry } from '../import'

export type OperationStatus =
  | { readonly kind: 'idle'; readonly message: string }
  | { readonly kind: 'success'; readonly message: string }
  | { readonly kind: 'no-op'; readonly message: string }
  | { readonly kind: 'failure'; readonly message: string }

export interface DemoSessionState {
  readonly table: TableState
  readonly status: OperationStatus
  readonly runtimeAssets: CgnldRuntimeAssetRegistry
}

const demoPngBytes = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 64,
  0, 0, 0, 64, 8, 2, 0, 0, 0, 37, 11, 230, 137, 0, 0, 0, 104, 73, 68, 65,
  84, 120, 218, 237, 215, 193, 9, 0, 48, 8, 3, 64, 199, 233, 216, 29, 172, 187, 216,
  25, 68, 132, 66, 15, 124, 7, 239, 21, 18, 113, 178, 116, 185, 118, 233, 198, 243,
  1, 0, 0, 0, 0, 90, 249, 207, 61, 84, 204, 7, 0, 0, 0, 0, 232, 1, 52, 49,
  0, 0, 0, 128, 61, 160, 137, 1, 0, 0, 0, 236, 1, 77, 12, 0, 0, 0, 96, 15,
  104, 98, 0, 0, 0, 0, 123, 64, 19, 3, 0, 0, 0, 216, 3, 154, 24, 0, 0, 0,
  224, 27, 192, 5, 71, 90, 17, 180, 118, 115, 60, 238, 0, 0, 0, 0, 73, 69, 78,
  68, 174, 66, 96, 130,
])

function createDemoRuntimeAssets(): CgnldRuntimeAssetRegistry {
  const assetId = asAssetId('asset-sun')
  const registry = Object.create(null) as Record<string, CgnldRuntimeAssetRegistry[string]>
  Object.defineProperty(registry, assetId, {
    value: Object.freeze({
      assetId,
      mimeType: 'image/png',
      width: 64,
      height: 64,
      bytes: demoPngBytes,
    }),
    enumerable: true,
  })
  return Object.freeze(registry)
}

const demoRuntimeAssets = createDemoRuntimeAssets()

export function createDemoTableState(): TableState {
  const initialState = createInitialTableState()
  const initialOrder = [
    asInstanceId('card-01'),
    asInstanceId('card-02'),
    asInstanceId('card-03'),
    asInstanceId('card-04'),
  ]

  const result = applyOperation(initialState, {
    type: 'registerDeck',
    cardContents: [
      {
        contentId: asContentId('content-sun'),
        name: 'Sunlit Vanguard',
        imageAssetId: asAssetId('asset-sun'),
        notes: Object.freeze(['Stage 4 local fixture']),
      },
      {
        contentId: asContentId('content-moon'),
        name: 'Moonlit Archivist',
        notes: Object.freeze(['Stage 4 local fixture']),
      },
      {
        contentId: asContentId('content-tide'),
        name: 'Tidal Messenger',
        notes: Object.freeze(['Stage 4 local fixture']),
      },
      {
        contentId: asContentId('content-flame'),
        name: 'Ember Sentinel',
        notes: Object.freeze(['Stage 4 local fixture']),
      },
    ],
    cardInstances: [
      { instanceId: initialOrder[0], contentId: asContentId('content-sun') },
      { instanceId: initialOrder[1], contentId: asContentId('content-moon') },
      { instanceId: initialOrder[2], contentId: asContentId('content-tide') },
      { instanceId: initialOrder[3], contentId: asContentId('content-flame') },
    ],
    initialOrder,
    deckPosition: { x: 104, y: 260 },
    cardSize: { width: 112, height: 156 },
  })

  if (!result.ok) {
    throw new Error(`Stage 4 fixture registration failed: ${result.error.code}`)
  }

  return result.state
}

export function createDemoSession(): DemoSessionState {
  return {
    table: createDemoTableState(),
    status: { kind: 'idle', message: 'Ready for a Core operation' },
    runtimeAssets: demoRuntimeAssets,
  }
}

/** UI/application boundary: every formal TableState update passes through applyOperation(). */
export function reduceDemoSession(
  session: DemoSessionState,
  operation: CoreOperation,
): DemoSessionState {
  const result = applyOperation(session.table, operation)

  if (!result.ok) {
    const kind = result.error.code === 'NO_STATE_CHANGE' ? 'no-op' : 'failure'
    const label = kind === 'no-op' ? 'No state change' : 'Operation failed'

    return {
      table: result.state,
      status: { kind, message: `${label}: ${result.error.code}` },
      runtimeAssets: session.runtimeAssets,
    }
  }

  return {
    table: result.state,
    status: {
      kind: 'success',
      message: `Operation succeeded: ${result.events.map((event) => event.type).join(', ')}`,
    },
    runtimeAssets: session.runtimeAssets,
  }
}

/**
 * B-2 — folds a sequence of Core operations over a `TableState` via the real
 * `applyOperation` reducer, purely to learn what state a multi-step Formal
 * action (e.g. "return every Board Card, then shuffle") will actually
 * produce — WITHOUT touching the live session or dispatching anything. This
 * is the one place a UI surface is allowed to ask "what would this sequence
 * of existing Operations result in": it asks Core itself (the same
 * `applyOperation` every dispatch goes through), so no reducer semantics
 * (e.g. "return to top" prepends) ever get hand-duplicated in UI code. A
 * step that fails is skipped (state carries over unchanged), matching how
 * `reduceDemoSession` already tolerates a failed/no-op dispatch.
 */
export function previewTableAfterOperations(
  table: TableState,
  operations: readonly CoreOperation[],
): TableState {
  let current = table
  for (const operation of operations) {
    const result = applyOperation(current, operation)
    if (result.ok) current = result.state
  }
  return current
}

/** Application-side Fisher-Yates shuffle. Core receives only the completed permutation. */
export function shuffleInstanceIds(
  instanceIds: readonly InstanceId[],
  random: () => number = Math.random,
): InstanceId[] {
  const shuffled = [...instanceIds]

  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1))
    const current = shuffled[index]
    shuffled[index] = shuffled[swapIndex]
    shuffled[swapIndex] = current
  }

  return shuffled
}
