import {
  applyCreatorOperation,
  createCreatorProject,
  inspectCreatorProject,
  MAX_ASSET_BYTES,
  MAX_SESSION_ASSET_BYTES,
  type CardContentId,
  type CreatorAssetId,
  type CreatorCardLayout,
  type CreatorInvariantViolation,
  type CreatorOperation,
  type CreatorProject,
  type CreatorRuntime,
  type FieldId,
  type NewCreatorTemplate,
  type TemplateId,
  type UpdateCreatorTemplateInput,
} from '../../creator'
import { freezeCreatorProject } from '../../creator/model'
import { serializeCgnlp } from '../../creator-export'
import { importCgnlp, type CgnlpImportError, type CgnlpImportSource } from '../../creator-import'
import { createCreatorAssetStore, type CreatorAssetStore } from './assetStore'
import { prepareImageAsset } from './assetImport'
import { createInitialProjectTemplateInput } from './templateDefaults'

/** Creator version recorded into `.cgnlp` on save for this Stage 4 build. */
export const CREATOR_APP_VERSION = '0.4.0'

/** UI-only session: the project, its Asset binaries, and runtime dirty tracking. */
export interface CreatorSession {
  readonly project: CreatorProject
  readonly assets: CreatorAssetStore
  /** Runtime-only; never serialized into the `.cgnlp`. */
  readonly dirty: boolean
}

export interface CreatorSessionError {
  readonly code: string
  readonly message: string
  readonly violations?: readonly CreatorInvariantViolation[]
}

export type CreatorSessionEditResult =
  | { readonly ok: true; readonly session: CreatorSession; readonly changed: boolean }
  | { readonly ok: false; readonly session: CreatorSession; readonly error: CreatorSessionError }

export interface CreatorSaveSuccess {
  readonly ok: true
  /** The saved project (advanced metadata) adopted into the session; dirty is now false. */
  readonly session: CreatorSession
  readonly bytes: Uint8Array
  /** Object URL for the produced `.cgnlp` Blob, ready for a download control. */
  readonly downloadUrl: string
  readonly fileName: string
}

export interface CreatorSaveFailure {
  readonly ok: false
  /** Unchanged: a failed save never advances metadata or clears dirty. */
  readonly session: CreatorSession
  readonly error: CreatorSessionError
}

export type CreatorSaveResult = CreatorSaveSuccess | CreatorSaveFailure

export type CreatorImportResult =
  | { readonly ok: true; readonly session: CreatorSession }
  | { readonly ok: false; readonly session: CreatorSession; readonly error: CgnlpImportError }

export interface CreatorSaveOptions {
  readonly now?: () => Date
  /** Name to confirm for this save; blank/absent falls back to the export default. */
  readonly requestedProjectName?: string | null
}

/** Add the "Standard Card" seed Template + make it default; `null` if it could not. */
function seedInitialTemplate(
  empty: CreatorProject,
  runtime: Partial<CreatorRuntime> | undefined,
): CreatorProject | null {
  const added = applyCreatorOperation(
    empty,
    { type: 'addTemplate', template: createInitialProjectTemplateInput() },
    runtime,
  )
  if (!added.ok || added.outcome.type !== 'templateAdded') return null
  const defaulted = applyCreatorOperation(
    added.state,
    { type: 'setDefaultTemplate', templateId: added.outcome.templateId },
    runtime,
  )
  return defaulted.ok ? defaulted.state : added.state
}

/**
 * A brand-new session. The empty Core project is seeded — as part of its
 * initial state, not as a recorded edit — with one Template ("Standard Card"),
 * set as the default, so Templates are visible and applied from the first
 * screen. `revision` stays 1, `updatedAt` stays null, `dirty` stays false:
 * `applyCreatorOperation` mutates project content but never advances metadata.
 * A brand-new session always has exactly one Template; if a constrained test
 * `runtime` cannot mint the id, the default (real) UUID source is used for the
 * seed. This is the ONLY place the seed happens — `.cgnlp` Load, Library Open,
 * migration and duplicate all keep whatever Templates the source has.
 */
export function createCreatorSession(runtime?: Partial<CreatorRuntime>): CreatorSession {
  const empty = createCreatorProject({ creatorVersion: CREATOR_APP_VERSION }, runtime)
  const project = seedInitialTemplate(empty, runtime) ?? seedInitialTemplate(empty, undefined) ?? empty

  return Object.freeze({
    project,
    assets: createCreatorAssetStore(),
    dirty: false,
  })
}

function withProject(session: CreatorSession, project: CreatorProject): CreatorSession {
  return Object.freeze({ project, assets: session.assets, dirty: true })
}

/**
 * Runs a formal Creator operation through applyCreatorOperation(). A real
 * failure leaves the session untouched; a NO_STATE_CHANGE is reported as
 * `changed: false` without an error and without touching `dirty`.
 */
export function applySessionOperation(
  session: CreatorSession,
  operation: CreatorOperation,
  runtime?: Partial<CreatorRuntime>,
): CreatorSessionEditResult {
  const result = applyCreatorOperation(session.project, operation, runtime)
  if (!result.ok) {
    if (result.error.code === 'NO_STATE_CHANGE') {
      return { ok: true, session, changed: false }
    }
    return {
      ok: false,
      session,
      error: {
        code: result.error.code,
        message: result.error.message,
        violations: result.error.invariantViolations,
      },
    }
  }
  return { ok: true, session: withProject(session, result.state), changed: true }
}

function commitCandidate(
  session: CreatorSession,
  candidate: CreatorProject,
): CreatorSessionEditResult {
  const frozen = freezeCreatorProject(candidate)
  const violations = inspectCreatorProject(frozen)
  if (violations.length > 0) {
    return {
      ok: false,
      session,
      error: {
        code: 'INVARIANT_VIOLATION',
        message: 'The edit would produce an invalid CreatorProject',
        violations,
      },
    }
  }
  return { ok: true, session: withProject(session, frozen), changed: true }
}

/** Sets a CardContent name. An empty name is accepted (Stage 1 has no card-name invariant). */
export function setSessionCardName(
  session: CreatorSession,
  cardContentId: CardContentId,
  name: string,
): CreatorSessionEditResult {
  const card = session.project.cardContents[cardContentId]
  if (!card) {
    return {
      ok: false,
      session,
      error: { code: 'CARD_CONTENT_NOT_FOUND', message: `${String(cardContentId)} is not registered` },
    }
  }
  if (card.name === name) {
    return { ok: true, session, changed: false }
  }
  return commitCandidate(session, {
    ...session.project,
    cardContents: { ...session.project.cardContents, [cardContentId]: { ...card, name } },
  })
}

/** Confirms the project name. A blank (post-trim) name is rejected before any state change. */
export function confirmSessionProjectName(
  session: CreatorSession,
  projectName: string,
): CreatorSessionEditResult {
  const trimmed = projectName.trim()
  if (trimmed.length === 0) {
    return {
      ok: false,
      session,
      error: { code: 'INVALID_PROJECT_NAME', message: 'デッキ名を入力してください' },
    }
  }
  if (session.project.projectName === trimmed) {
    return { ok: true, session, changed: false }
  }
  return commitCandidate(session, { ...session.project, projectName: trimmed })
}

/** Adds a Template through the Stage 1 operation, tagging the session dirty. */
export function addSessionTemplate(
  session: CreatorSession,
  template: NewCreatorTemplate,
  runtime?: Partial<CreatorRuntime>,
): CreatorSessionEditResult {
  return applySessionOperation(session, { type: 'addTemplate', template }, runtime)
}

/** Replaces a Template definition; kept fieldIds keep their Card field values. */
export function updateSessionTemplate(
  session: CreatorSession,
  templateId: TemplateId,
  template: UpdateCreatorTemplateInput,
  runtime?: Partial<CreatorRuntime>,
): CreatorSessionEditResult {
  return applySessionOperation(session, { type: 'updateTemplate', templateId, template }, runtime)
}

/** Adds a blank Card (adopting the default Template if one is set). */
export function addSessionCardContent(
  session: CreatorSession,
  runtime?: Partial<CreatorRuntime>,
): CreatorSessionEditResult {
  return applySessionOperation(session, { type: 'addCardContent' }, runtime)
}

/** Removes a Card, its DeckEntry, and every deck.order occurrence. */
export function deleteSessionCardContent(
  session: CreatorSession,
  cardContentId: CardContentId,
): CreatorSessionEditResult {
  return applySessionOperation(session, { type: 'deleteCardContent', cardContentId })
}

/** Copies a Card's content into a new Card with deck count 0. */
export function duplicateSessionCardContent(
  session: CreatorSession,
  cardContentId: CardContentId,
  runtime?: Partial<CreatorRuntime>,
): CreatorSessionEditResult {
  return applySessionOperation(session, { type: 'duplicateCardContent', cardContentId }, runtime)
}

/** Sets a DeckEntry count, keeping deck.order in sync (existing Stage 1 semantics). */
export function setSessionDeckEntryCount(
  session: CreatorSession,
  cardContentId: CardContentId,
  count: number,
): CreatorSessionEditResult {
  return applySessionOperation(session, { type: 'setDeckEntryCount', cardContentId, count })
}

/** Model v2 — sets (or clears with `null`) the Project default Template. */
export function setSessionDefaultTemplate(
  session: CreatorSession,
  templateId: TemplateId | null,
): CreatorSessionEditResult {
  return applySessionOperation(session, { type: 'setDefaultTemplate', templateId })
}

/** Model v2 — adds a Project-wide Field definition with the given label. */
export function addSessionFieldDefinition(
  session: CreatorSession,
  label: string,
  runtime?: Partial<CreatorRuntime>,
): CreatorSessionEditResult {
  return applySessionOperation(session, { type: 'addFieldDefinition', label }, runtime)
}

/** Model v2 — renames a Project Field; the fieldId and every reference are kept. */
export function renameSessionFieldDefinition(
  session: CreatorSession,
  fieldId: FieldId,
  label: string,
): CreatorSessionEditResult {
  return applySessionOperation(session, { type: 'renameFieldDefinition', fieldId, label })
}

/** Model v2 — deletes a Project Field, cascading to every Card value and placement. */
export function deleteSessionFieldDefinition(
  session: CreatorSession,
  fieldId: FieldId,
): CreatorSessionEditResult {
  return applySessionOperation(session, { type: 'deleteFieldDefinition', fieldId })
}

/** Model v2 — creates a fresh Card already bound to `templateId` (deck count 0). */
export function createSessionCardFromTemplate(
  session: CreatorSession,
  templateId: TemplateId,
  runtime?: Partial<CreatorRuntime>,
): CreatorSessionEditResult {
  return applySessionOperation(session, { type: 'createCardFromTemplate', templateId }, runtime)
}

/**
 * Model v2 — creates a new Template from a Card's current visual structure.
 * `name` is optional: a non-blank string names the Template; omitting it (or
 * passing `undefined`) derives the name from the Card.
 */
export function createSessionTemplateFromCard(
  session: CreatorSession,
  cardContentId: CardContentId,
  name?: string,
  runtime?: Partial<CreatorRuntime>,
): CreatorSessionEditResult {
  return applySessionOperation(
    session,
    name === undefined
      ? { type: 'createTemplateFromCard', cardContentId }
      : { type: 'createTemplateFromCard', cardContentId, name },
    runtime,
  )
}

/** Selects a Template (or `null` for the "no layout" state) for a Card. */
export function setSessionCardTemplate(
  session: CreatorSession,
  cardContentId: CardContentId,
  templateId: TemplateId | null,
): CreatorSessionEditResult {
  return applySessionOperation(session, { type: 'setCardTemplate', cardContentId, templateId })
}

/**
 * Model v2 — replaces a Card's own visual layout, auto-detaching it from any
 * Template (the Card ends in the individual-layout state). Callers pass the
 * Card's current resolved layout with the edit already applied so the
 * appearance does not jump.
 */
export function updateSessionCardLayout(
  session: CreatorSession,
  cardContentId: CardContentId,
  layout: CreatorCardLayout,
): CreatorSessionEditResult {
  return applySessionOperation(session, { type: 'updateCardLayout', cardContentId, layout })
}

/** Points a Card at an already-registered Asset, or clears it with `null`. */
export function setSessionCardImageAsset(
  session: CreatorSession,
  cardContentId: CardContentId,
  imageAssetId: CreatorAssetId | null,
): CreatorSessionEditResult {
  return applySessionOperation(session, {
    type: 'setCardImageAsset',
    cardContentId,
    imageAssetId,
  })
}

/** Sets one Card text-field value for the Card's active layout field. */
export function setSessionCardFieldValue(
  session: CreatorSession,
  cardContentId: CardContentId,
  fieldId: FieldId,
  value: string,
): CreatorSessionEditResult {
  return applySessionOperation(session, {
    type: 'setCardFieldValue',
    cardContentId,
    fieldId,
    value,
  })
}

/**
 * Registers a PNG/JPEG image and points a Card at it in one atomic step:
 * read + sniff + SHA-256, then `registerAsset`, then `setCardImageAsset`, and
 * only if every step succeeds is a single new session (project + Asset store)
 * adopted. Any failure returns the original session untouched.
 */
export async function registerSessionImageAsset(
  session: CreatorSession,
  cardContentId: CardContentId,
  file: Blob,
  runtime?: Partial<CreatorRuntime>,
): Promise<CreatorSessionEditResult> {
  // Reject oversized binaries from the Blob size, before reading the bytes.
  if (typeof file.size === 'number' && file.size > MAX_ASSET_BYTES) {
    return {
      ok: false,
      session,
      error: {
        code: 'ASSET_TOO_LARGE',
        message: `The image is ${file.size} bytes, over the ${MAX_ASSET_BYTES}-byte single-Asset limit`,
      },
    }
  }

  const prepared = await prepareImageAsset(file)
  if (!prepared.ok) {
    return {
      ok: false,
      session,
      error: { code: prepared.error.code, message: prepared.error.message },
    }
  }

  // Keep the session's combined Asset bytes within the archive total limit so a
  // later Save cannot produce a `.cgnlp` that Stage 3 import would reject.
  const isReuse = Object.values(session.project.assets).some(
    (asset) => asset.hash === prepared.asset.hash,
  )
  const addedBytes = isReuse ? 0 : prepared.asset.bytes.byteLength
  if (session.assets.totalBytes + addedBytes > MAX_SESSION_ASSET_BYTES) {
    return {
      ok: false,
      session,
      error: {
        code: 'SESSION_ASSETS_TOO_LARGE',
        message: `Registering this image would push the session Asset bytes over the ${MAX_SESSION_ASSET_BYTES}-byte limit`,
      },
    }
  }

  const registered = applyCreatorOperation(
    session.project,
    {
      type: 'registerAsset',
      fileName: prepared.asset.fileName,
      mediaType: prepared.asset.mediaType,
      hash: prepared.asset.hash,
    },
    runtime,
  )
  if (!registered.ok) {
    return {
      ok: false,
      session,
      error: {
        code: registered.error.code,
        message: registered.error.message,
        violations: registered.error.invariantViolations,
      },
    }
  }
  if (registered.outcome.type !== 'assetRegistered') {
    return {
      ok: false,
      session,
      error: { code: 'INTERNAL_CREATOR_ERROR', message: 'registerAsset produced no assetId' },
    }
  }
  const assetId = registered.outcome.assetId

  const linked = applyCreatorOperation(
    registered.state,
    { type: 'setCardImageAsset', cardContentId, imageAssetId: assetId },
    runtime,
  )
  let nextProject: CreatorProject
  if (linked.ok) {
    nextProject = linked.state
  } else if (linked.error.code === 'NO_STATE_CHANGE') {
    nextProject = registered.state
  } else {
    return {
      ok: false,
      session,
      error: {
        code: linked.error.code,
        message: linked.error.message,
        violations: linked.error.invariantViolations,
      },
    }
  }

  const nextAssets = session.assets.has(String(assetId))
    ? session.assets
    : session.assets.withAsset(String(assetId), prepared.asset.bytes)

  if (nextProject === session.project && nextAssets === session.assets) {
    return { ok: true, session, changed: false }
  }

  const frozen = freezeCreatorProject(nextProject)
  const violations = inspectCreatorProject(frozen)
  if (violations.length > 0) {
    return {
      ok: false,
      session,
      error: {
        code: 'INVARIANT_VIOLATION',
        message: 'The image registration would produce an invalid CreatorProject',
        violations,
      },
    }
  }

  return {
    ok: true,
    session: Object.freeze({ project: frozen, assets: nextAssets, dirty: true }),
    changed: true,
  }
}

function safeFileName(projectName: string | null): string {
  const base = (projectName ?? 'creator-project').trim().replace(/[\s\\/:*?"<>|]+/gu, '_')
  return `${base.length > 0 ? base : 'creator-project'}.cgnlp`
}

/**
 * Serializes the session to `.cgnlp` and, only once a download-ready Blob object
 * URL exists, adopts the saved project (advanced metadata) and clears `dirty`.
 * Any failure leaves the session exactly as it was.
 */
export async function saveSession(
  session: CreatorSession,
  options: CreatorSaveOptions = {},
): Promise<CreatorSaveResult> {
  const result = await serializeCgnlp(session.project, {
    creatorVersion: CREATOR_APP_VERSION,
    resolveAssetBytes: session.assets.toResolver(),
    now: options.now,
    requestedProjectName: options.requestedProjectName,
  })
  if (!result.ok) {
    return { ok: false, session, error: { code: result.error.code, message: result.error.message } }
  }

  let downloadUrl: string
  try {
    const blob = new Blob([result.bytes.slice().buffer], { type: 'application/octet-stream' })
    downloadUrl = URL.createObjectURL(blob)
  } catch {
    return {
      ok: false,
      session,
      error: { code: 'SAVE_URL_FAILED', message: 'Could not prepare the .cgnlp download' },
    }
  }

  return {
    ok: true,
    session: Object.freeze({ project: result.project, assets: session.assets, dirty: false }),
    bytes: result.bytes,
    downloadUrl,
    fileName: safeFileName(result.project.projectName),
  }
}

/**
 * Imports a `.cgnlp` and, on success only, replaces the whole session (project
 * and a fresh Asset store) in one step. A failure returns the same session.
 */
export async function importSession(
  session: CreatorSession,
  source: CgnlpImportSource,
): Promise<CreatorImportResult> {
  const result = await importCgnlp(source)
  if (!result.ok) {
    return { ok: false, session, error: result.error }
  }
  return {
    ok: true,
    session: Object.freeze({
      project: result.project,
      assets: createCreatorAssetStore(
        [...result.assets].map(([assetId, bytes]) => [String(assetId), bytes] as const),
      ),
      dirty: false,
    }),
  }
}
