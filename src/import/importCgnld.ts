import {
  applyOperation,
  asInstanceId,
  type CardInstance,
  type InstanceId,
  type RegisterDeckOperation,
  type TableState,
} from '../core'
import { readCgnldArchive } from './archive'
import { validateCgnldAssets } from './assets'
import { CgnldImportIssue, importIssue } from './errors'
import type {
  CgnldImportFailure,
  CgnldImportOptions,
  CgnldImportResult,
  CgnldImportSource,
  CgnldPrepareResult,
  NormalizedCgnldPackage,
  PreparedCgnldImport,
} from './model'
import { normalizeCgnldArchive } from './validation'

const MAX_INSTANCE_ID_ATTEMPTS_PER_CARD = 16

interface TrustedPreparedPayload {
  readonly sourceState: TableState
  readonly operation: RegisterDeckOperation
}

const trustedPreparedImports = new WeakMap<PreparedCgnldImport, TrustedPreparedPayload>()

function failure(state: TableState, issue: CgnldImportIssue): CgnldImportFailure {
  return Object.freeze({
    ok: false,
    state,
    events: Object.freeze([] as const),
    error: issue.detail,
  })
}

function isEmptyTable(state: TableState): boolean {
  return (
    state.deck === null &&
    state.registeredDeckBaseline === null &&
    Object.keys(state.cardContents).length === 0 &&
    Object.keys(state.cardInstances).length === 0 &&
    Object.keys(state.boardCards).length === 0 &&
    state.removedInstanceIds.length === 0
  )
}

function defaultCreateInstanceId(): InstanceId {
  if (typeof globalThis.crypto?.randomUUID !== 'function') {
    importIssue('INSTANCE_ID_GENERATION_FAILED', 'The runtime does not provide crypto.randomUUID()')
  }
  return asInstanceId(globalThis.crypto.randomUUID())
}

function createCardInstances(
  model: NormalizedCgnldPackage,
  createInstanceId: () => InstanceId,
): { readonly instances: readonly CardInstance[]; readonly order: readonly InstanceId[] } {
  const contentIds = new Set(model.cardContents.map((content) => String(content.contentId)))
  const usedInstanceIds = new Set<string>()
  const instances: CardInstance[] = []
  const order: InstanceId[] = []

  for (const contentId of model.deckEntries) {
    let instanceId: InstanceId | undefined
    for (let attempt = 0; attempt < MAX_INSTANCE_ID_ATTEMPTS_PER_CARD; attempt += 1) {
      let candidate: InstanceId
      try {
        candidate = asInstanceId(String(createInstanceId()))
      } catch {
        importIssue('INSTANCE_ID_GENERATION_FAILED', 'InstanceId generation failed')
      }
      if (!usedInstanceIds.has(candidate) && !contentIds.has(candidate)) {
        instanceId = candidate
        break
      }
    }
    if (!instanceId) {
      importIssue(
        'INSTANCE_ID_GENERATION_FAILED',
        'Could not generate a fresh, unique InstanceId',
      )
    }

    usedInstanceIds.add(instanceId)
    instances.push(Object.freeze({ instanceId, contentId }))
    order.push(instanceId)
  }

  return Object.freeze({
    instances: Object.freeze(instances),
    order: Object.freeze(order),
  })
}

function unexpectedFailure(state: TableState): CgnldImportFailure {
  return failure(
    state,
    new CgnldImportIssue('INTERNAL_IMPORT_ERROR', 'Import failed unexpectedly'),
  )
}

export async function prepareCgnldImport(
  state: TableState,
  source: CgnldImportSource,
  options: CgnldImportOptions,
): Promise<CgnldPrepareResult> {
  if (!isEmptyTable(state)) {
    return failure(
      state,
      new CgnldImportIssue('TABLE_NOT_EMPTY', 'Stage 6 import requires a completely empty table'),
    )
  }

  try {
    const archive = await readCgnldArchive(source)
    const model = normalizeCgnldArchive(archive)
    const validatedAssets = await validateCgnldAssets(
      model.assets,
      archive,
      options.decodeImage,
    )
    const generated = createCardInstances(
      model,
      options.createInstanceId ?? defaultCreateInstanceId,
    )
    const operation: RegisterDeckOperation = Object.freeze({
      type: 'registerDeck',
      cardContents: model.cardContents,
      cardInstances: generated.instances,
      initialOrder: generated.order,
      deckPosition: Object.freeze({ ...options.deckPosition }),
      cardSize: Object.freeze({ ...options.cardSize }),
    })
    const candidate: PreparedCgnldImport = Object.freeze({
      model,
      warnings: validatedAssets.warnings,
      runtimeAssets: validatedAssets.runtimeAssets,
    })

    trustedPreparedImports.set(candidate, Object.freeze({ sourceState: state, operation }))
    return Object.freeze({
      ok: true,
      state,
      events: Object.freeze([] as const),
      candidate,
      model,
      warnings: candidate.warnings,
      runtimeAssets: candidate.runtimeAssets,
    })
  } catch (error) {
    return error instanceof CgnldImportIssue ? failure(state, error) : unexpectedFailure(state)
  }
}

export function commitPreparedCgnldImport(
  state: TableState,
  candidate: PreparedCgnldImport,
): CgnldImportResult {
  try {
    const prepared = trustedPreparedImports.get(candidate)
    if (!prepared || prepared.sourceState !== state) {
      return failure(
        state,
        new CgnldImportIssue(
          'INVALID_PREPARED_IMPORT',
          'The prepared import is not authentic or no longer applies to this TableState',
        ),
      )
    }

    const commit = applyOperation(state, prepared.operation)
    if (!commit.ok) {
      return failure(
        state,
        new CgnldImportIssue(
          'IMPORT_COMMIT_FAILURE',
          `Core rejected the imported deck: ${commit.error.message}`,
          { coreErrorCode: commit.error.code },
        ),
      )
    }

    const result = Object.freeze({
      ok: true,
      state: commit.state,
      events: commit.events,
      model: candidate.model,
    } as const)
    trustedPreparedImports.delete(candidate)
    return result
  } catch {
    return unexpectedFailure(state)
  }
}

/**
 * Backward-compatible convenience API. Warning-free packages still commit automatically;
 * recoverable image warnings require prepareCgnldImport() and an explicit later commit.
 */
export async function importCgnld(
  state: TableState,
  source: CgnldImportSource,
  options: CgnldImportOptions,
): Promise<CgnldImportResult> {
  const prepared = await prepareCgnldImport(state, source, options)
  if (!prepared.ok) return prepared
  if (prepared.warnings.length > 0) {
    return failure(
      state,
      new CgnldImportIssue(
        'IMPORT_REQUIRES_CONFIRMATION',
        'Recoverable Asset warnings require explicit confirmation before Core commit',
      ),
    )
  }
  return commitPreparedCgnldImport(state, prepared.candidate)
}
