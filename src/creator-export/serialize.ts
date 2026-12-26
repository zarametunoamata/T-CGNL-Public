import {
  TextReader,
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipWriter,
} from '@zip.js/zip.js'
import {
  CGNLP_LIMITS,
  inspectCreatorProject,
  type CreatorCanvas,
  type CreatorCardLayout,
  type CreatorInvariantViolation,
  type CreatorProject,
  type CreatorRect,
  type CreatorTextStyle,
} from '../creator'
import { freezeCreatorProject } from '../creator/model'
import {
  CGNLP_FORMAT_VERSION,
  type CgnlpExportErrorCode,
  type SerializeCgnlpFailure,
  type SerializeCgnlpOptions,
  type SerializeCgnlpResult,
} from './model'

function stableJson(value: unknown): string {
  return JSON.stringify(value, null, 2)
}

function serializeRect(rect: CreatorRect): Record<string, number> {
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
}

function serializeCanvas(canvas: CreatorCanvas): Record<string, unknown> {
  return {
    width: canvas.width,
    height: canvas.height,
    backgroundColor: canvas.backgroundColor,
  }
}

function serializeStyle(style: CreatorTextStyle): Record<string, unknown> {
  return {
    fontSize: style.fontSize,
    minFontSize: style.minFontSize,
    fontFamily: style.fontFamily,
    fontWeight: style.fontWeight,
    color: style.color,
    horizontalAlign: style.horizontalAlign,
    verticalAlign: style.verticalAlign,
    wrap: style.wrap,
    autoShrink: style.autoShrink,
  }
}

function serializeLayout(layout: CreatorCardLayout): Record<string, unknown> {
  return {
    canvas: serializeCanvas(layout.canvas),
    imageSlot: layout.imageSlot
      ? { bounds: serializeRect(layout.imageSlot.bounds), fit: layout.imageSlot.fit }
      : null,
    nameField: layout.nameField
      ? {
          bounds: serializeRect(layout.nameField.bounds),
          style: serializeStyle(layout.nameField.style),
        }
      : null,
    // Model v2 — a text field placement is a fieldId reference plus geometry;
    // the label lives in fields.json, not on the Template.
    textFields: layout.textFields.map((field) => ({
      fieldId: field.fieldId,
      bounds: serializeRect(field.bounds),
      style: serializeStyle(field.style),
    })),
  }
}

function plainFields(fields: Readonly<Record<string, string>>): Record<string, string> {
  const plain: Record<string, string> = {}
  for (const [key, value] of Object.entries(fields)) {
    plain[key] = value
  }
  return plain
}

function serializeProjectJson(project: CreatorProject): string {
  return stableJson({
    formatVersion: CGNLP_FORMAT_VERSION,
    projectId: project.projectId,
    projectName: project.projectName,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    creatorVersion: project.creatorVersion,
    revision: project.revision,
    notes: project.notes,
    defaultTemplateId: project.defaultTemplateId,
  })
}

function serializeFieldsJson(project: CreatorProject): string {
  return stableJson({
    fields: project.fieldDefinitions.map((definition) => ({
      fieldId: definition.fieldId,
      label: definition.label,
    })),
  })
}

function serializeTemplatesJson(project: CreatorProject): string {
  const templates = Object.values(project.templates).map((template) => ({
    templateId: template.templateId,
    name: template.name,
    ...serializeLayout(template),
  }))
  return stableJson({ templates })
}

function serializeCardsJson(project: CreatorProject): string {
  const cards = project.cardOrder.map((cardContentId) => {
    const card = project.cardContents[cardContentId]
    return {
      cardContentId: card.cardContentId,
      name: card.name,
      imageAssetId: card.imageAssetId,
      fields: plainFields(card.fields),
      templateId: card.templateId,
      useTemplate: card.useTemplate,
      customLayout: card.customLayout ? serializeLayout(card.customLayout) : null,
    }
  })
  return stableJson({ cardOrder: [...project.cardOrder], cards })
}

function serializeDeckJson(project: CreatorProject): string {
  const entries = project.cardOrder.map((cardContentId) => {
    const entry = project.deck.entries[cardContentId]
    return { cardContentId: entry.cardContentId, count: entry.count }
  })
  return stableJson({ entries, order: [...project.deck.order] })
}

function serializeAssetsJson(
  project: CreatorProject,
  paths: ReadonlyMap<string, string>,
): string {
  const assets = Object.values(project.assets).map((asset) => ({
    assetId: asset.assetId,
    fileName: asset.fileName,
    mediaType: asset.mediaType,
    hash: asset.hash,
    path: paths.get(asset.assetId) ?? null,
  }))
  return stableJson({ assets })
}

function assetExtension(mediaType: string): string | null {
  if (mediaType === 'image/png') return 'png'
  if (mediaType === 'image/jpeg') return 'jpg'
  return null
}

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/u

/**
 * Lowercase hex SHA-256 of `bytes`, using the same Web Crypto path as Stage 3
 * import. The caller passes an already-isolated snapshot, so this hashes exactly
 * those bytes without taking another copy.
 */
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof globalThis.crypto?.subtle?.digest !== 'function') {
    throw new Error('Web Crypto SHA-256 is unavailable')
  }
  // `bytes` is the caller's isolated snapshot (offset 0, exact length), so its
  // own backing buffer is hashed without another copy.
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes.buffer as ArrayBuffer)
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('')
}

/**
 * Resolves the project name established by this explicit save. Returns `null`
 * when an external {@link SerializeCgnlpOptions.resolveProjectName} produced a
 * non-string or blank result, so the caller can fail without advancing metadata.
 */
/**
 * Resolves the project name this save confirms. Every source — an explicit
 * `requestedProjectName`, the external `resolveProjectName` result, an existing
 * `project.projectName`, or the `"新規"` fallback — passes through the same final
 * gate: it must be a string that is non-empty after trimming, otherwise `null`
 * is returned and the export fails with `INVALID_PROJECT_NAME`.
 */
function resolveProjectName(
  project: CreatorProject,
  options: SerializeCgnlpOptions,
): string | null {
  const requested =
    typeof options.requestedProjectName === 'string'
      ? options.requestedProjectName.trim()
      : ''

  let candidate: unknown
  if (requested.length > 0) {
    candidate = options.resolveProjectName ? options.resolveProjectName(requested) : requested
  } else if (project.projectName !== null) {
    candidate = project.projectName
  } else {
    candidate = options.resolveProjectName ? options.resolveProjectName('新規') : '新規'
  }

  if (typeof candidate !== 'string') {
    return null
  }
  const trimmed = candidate.trim()
  return trimmed.length > 0 ? trimmed : null
}

function fail(
  project: CreatorProject,
  code: CgnlpExportErrorCode,
  message: string,
  extra: {
    readonly assetId?: string
    readonly violations?: readonly CreatorInvariantViolation[]
  } = {},
): SerializeCgnlpFailure {
  return Object.freeze({
    ok: false,
    project,
    error: Object.freeze({ code, message, ...extra }),
  })
}

async function writeArchive(
  jsonEntries: readonly (readonly [string, string])[],
  assets: readonly { readonly path: string; readonly bytes: Uint8Array }[],
  lastModDate: Date,
): Promise<Uint8Array> {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false })
  // Every entry is stored uncompressed (`level: 0` => compression method 0 /
  // STORE in zip.js). A `.cgnlp` is an edit-format container, and STORE keeps
  // each entry's expanded:compressed ratio at ~1 so a `.cgnlp` this serializer
  // writes always satisfies the Stage 3 import compression-ratio gate, even for
  // highly repetitive JSON (e.g. long repeated notes or field text).
  for (const [name, contents] of jsonEntries) {
    await writer.add(name, new TextReader(contents), {
      useWebWorkers: false,
      level: 0,
      lastModDate,
    })
  }
  for (const asset of assets) {
    await writer.add(asset.path, new Uint8ArrayReader(asset.bytes), {
      useWebWorkers: false,
      level: 0,
      lastModDate,
    })
  }
  return writer.close()
}

/**
 * Serializes a valid CreatorProject into a `.cgnlp` v1 archive.
 *
 * The input project is never mutated. Save metadata (`projectName`, `updatedAt`,
 * `revision`, `creatorVersion`) only advances on the returned project of a
 * successful result; every failure returns the exact input reference.
 */
export async function serializeCgnlp(
  project: CreatorProject,
  options: SerializeCgnlpOptions,
): Promise<SerializeCgnlpResult> {
  try {
    const inputViolations = inspectCreatorProject(project)
    if (inputViolations.length > 0) {
      return fail(
        project,
        'INVALID_PROJECT',
        'The CreatorProject is invalid and must not be exported',
        { violations: inputViolations },
      )
    }

    const projectName = resolveProjectName(project, options)
    if (projectName === null) {
      return fail(
        project,
        'INVALID_PROJECT_NAME',
        'The resolved project name must be a non-empty string after trimming',
      )
    }

    const savedAt = (options.now ?? (() => new Date()))()
    const updatedAt = savedAt.toISOString()
    const nextRevision =
      project.updatedAt === null ? project.revision : project.revision + 1
    const savedProject = freezeCreatorProject({
      ...project,
      projectName,
      updatedAt,
      revision: nextRevision,
      creatorVersion: options.creatorVersion,
    })
    const savedViolations = inspectCreatorProject(savedProject)
    if (savedViolations.length > 0) {
      return fail(
        project,
        'INVALID_PROJECT',
        'The updated save metadata would produce an invalid CreatorProject',
        { violations: savedViolations },
      )
    }

    const paths = new Map<string, string>()
    const resolvedAssets: { readonly path: string; readonly bytes: Uint8Array }[] = []
    for (const asset of Object.values(project.assets)) {
      const extension = assetExtension(asset.mediaType)
      if (extension === null) {
        return fail(
          project,
          'INTERNAL_EXPORT_ERROR',
          `Asset ${String(asset.assetId)} has an unsupported media type for export`,
          { assetId: asset.assetId },
        )
      }
      const path = `assets/${String(asset.assetId)}.${extension}`
      paths.set(asset.assetId, path)

      let sourceBytes: Uint8Array | undefined
      try {
        sourceBytes = await options.resolveAssetBytes(asset.assetId)
      } catch {
        return fail(
          project,
          'ASSET_BYTES_RESOLVER_FAILED',
          `The asset bytes resolver threw for ${String(asset.assetId)}`,
          { assetId: asset.assetId },
        )
      }
      if (!(sourceBytes instanceof Uint8Array) || sourceBytes.byteLength === 0) {
        return fail(
          project,
          'ASSET_BYTES_UNAVAILABLE',
          `No bytes were supplied for asset ${String(asset.assetId)}`,
          { assetId: asset.assetId },
        )
      }
      // One defensive snapshot taken immediately. Every later step — SHA-256
      // verification and the ZIP write — uses this exact immutable copy, so a
      // resolver whose array mutates during the async digest cannot make the
      // hashed bytes differ from the stored bytes.
      const snapshot = sourceBytes.slice()
      if (!SHA256_HEX_PATTERN.test(asset.hash)) {
        return fail(
          project,
          'INVALID_ASSET_HASH',
          `Asset ${String(asset.assetId)} hash is not a 64-character lowercase hex SHA-256`,
          { assetId: asset.assetId },
        )
      }
      if ((await sha256Hex(snapshot)) !== asset.hash) {
        return fail(
          project,
          'ASSET_HASH_MISMATCH',
          `Asset ${String(asset.assetId)} bytes do not match its recorded SHA-256`,
          { assetId: asset.assetId },
        )
      }
      resolvedAssets.push({ path, bytes: snapshot })
    }

    const jsonEntries: readonly (readonly [string, string])[] = [
      ['project.json', serializeProjectJson(savedProject)],
      ['fields.json', serializeFieldsJson(project)],
      ['templates.json', serializeTemplatesJson(project)],
      ['cards.json', serializeCardsJson(project)],
      ['deck.json', serializeDeckJson(project)],
      ['assets.json', serializeAssetsJson(project, paths)],
    ]

    // Preflight the produced archive against the shared Stage 3 import ceilings so
    // a `.cgnlp` this serializer writes can always be re-imported. Every JSON
    // entry and every Asset binary counts toward the expanded totals.
    const encoder = new TextEncoder()
    const expandedSizes = [
      ...jsonEntries.map(([, contents]) => encoder.encode(contents).byteLength),
      ...resolvedAssets.map((asset) => asset.bytes.byteLength),
    ]
    if (expandedSizes.length > CGNLP_LIMITS.entries) {
      return fail(
        project,
        'ARCHIVE_LIMIT_EXCEEDED',
        `The .cgnlp would contain ${expandedSizes.length} entries, over the ${CGNLP_LIMITS.entries} limit`,
      )
    }
    const oversized = expandedSizes.find((size) => size > CGNLP_LIMITS.singleExpandedBytes)
    if (oversized !== undefined) {
      return fail(
        project,
        'ARCHIVE_LIMIT_EXCEEDED',
        `A .cgnlp entry would expand to ${oversized} bytes, over the ${CGNLP_LIMITS.singleExpandedBytes} limit`,
      )
    }
    const totalExpanded = expandedSizes.reduce((sum, size) => sum + size, 0)
    if (totalExpanded > CGNLP_LIMITS.totalExpandedBytes) {
      return fail(
        project,
        'ARCHIVE_LIMIT_EXCEEDED',
        `The .cgnlp would expand to ${totalExpanded} bytes, over the ${CGNLP_LIMITS.totalExpandedBytes} limit`,
      )
    }

    let bytes: Uint8Array
    try {
      bytes = await writeArchive(jsonEntries, resolvedAssets, savedAt)
    } catch {
      return fail(project, 'ARCHIVE_FAILED', 'The .cgnlp archive could not be written')
    }

    return Object.freeze({ ok: true, project: savedProject, bytes })
  } catch {
    return fail(project, 'INTERNAL_EXPORT_ERROR', 'The .cgnlp export failed unexpectedly')
  }
}
