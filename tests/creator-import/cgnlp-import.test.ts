import {
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipReader,
  ZipWriter,
} from '@zip.js/zip.js'
import { describe, expect, it } from 'vitest'
import {
  applyCreatorOperation,
  asCardContentId,
  asCreatorAssetId,
  createCreatorProject,
  inspectCreatorProject,
  type CreatorOperation,
  type CreatorProject,
  type CreatorRuntime,
} from '../../src/creator'
import { freezeCreatorProject } from '../../src/creator/model'
import { serializeCgnlp, type SerializeCgnlpOptions } from '../../src/creator-export'
import { importCgnlp } from '../../src/creator-import'

const PROJECT_ID = '00000000-0000-4000-8000-000000000001'
const CARD_A = '00000000-0000-4000-8000-000000000002'
const CARD_B = '00000000-0000-4000-8000-000000000003'
const TEMPLATE_ID = '00000000-0000-4000-8000-000000000004'
const FIELD_ID = '00000000-0000-4000-8000-000000000005'
const ASSET_PNG = '00000000-0000-4000-8000-000000000006'
const ASSET_JPG = '00000000-0000-4000-8000-000000000007'
const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff'
const NOW = new Date('2026-09-04T10:00:00.000Z')
const LATER = new Date('2026-09-05T11:00:00.000Z')

/** Minimal but structurally valid PNG: 8-byte signature + IHDR width/height. */
function pngWithSize(width: number, height: number, tail: readonly number[] = [1, 2, 3, 4]): Uint8Array {
  const be = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ...be(width), ...be(height), 0x08, 0x02, 0x00, 0x00, 0x00,
    ...tail,
  ])
}

/** Minimal but structurally valid JPEG: SOI + SOF0 with height/width. */
function jpegWithSize(width: number, height: number, tail: readonly number[] = [1, 2, 3]): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    ...tail,
  ])
}

const PNG_BYTES = pngWithSize(4, 4)
const PNG_BYTES_ALT = pngWithSize(5, 5)
const JPG_BYTES = jpegWithSize(4, 4)
const WEBP_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])

type MutableJson = Record<string, unknown>

function enc(value: string): Uint8Array {
  return new TextEncoder().encode(value)
}

function text(bytes: Uint8Array | undefined): string {
  return new TextDecoder().decode(bytes)
}

function jsonOf(archive: Map<string, Uint8Array>, name: string): MutableJson {
  return JSON.parse(text(archive.get(name))) as MutableJson
}

function arr(value: unknown): MutableJson[] {
  return value as MutableJson[]
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer)
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('')
}

function runtime(...ids: string[]): Partial<CreatorRuntime> {
  let index = 0
  return {
    createUuid: () => {
      const id = ids[index]
      index += 1
      if (!id) throw new Error('Test UUID queue exhausted')
      return id
    },
    now: () => NOW,
  }
}

function apply(state: CreatorProject, operation: CreatorOperation, ...ids: string[]): CreatorProject {
  const result = applyCreatorOperation(state, operation, ids.length ? runtime(...ids) : {})
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
  return result.state
}

function template() {
  return {
    name: 'Default',
    canvas: { width: 630, height: 880, backgroundColor: '#ffffff' as string | null },
    imageSlot: { bounds: { x: 20, y: 20, width: 590, height: 500 }, fit: 'cover' as const },
    nameField: null,
    textFields: [
      {
        name: 'Body',
        bounds: { x: 20, y: 540, width: 590, height: 40 },
        style: {
          fontSize: 16,
          minFontSize: 10,
          fontFamily: 'sans-serif',
          fontWeight: 400,
          color: '#111111',
          horizontalAlign: 'left' as const,
          verticalAlign: 'top' as const,
          wrap: true,
          autoShrink: true,
        },
      },
    ],
  }
}

function emptyProject(): CreatorProject {
  return createCreatorProject({ creatorVersion: '1.0.0' }, runtime(PROJECT_ID))
}

/** A valid project exercising every editing detail Stage 3 must round-trip. */
async function validProject(): Promise<CreatorProject> {
  let state = apply(
    emptyProject(),
    { type: 'addTemplate', template: template() },
    TEMPLATE_ID,
    FIELD_ID,
  )
  state = apply(state, { type: 'addCardContent' }, CARD_A)
  state = apply(state, { type: 'addCardContent' }, CARD_B)
  state = apply(
    state,
    {
      type: 'registerAsset',
      fileName: 'front.png',
      mediaType: 'image/png',
      hash: await sha256Hex(PNG_BYTES),
    },
    ASSET_PNG,
  )
  state = apply(
    state,
    {
      type: 'registerAsset',
      fileName: 'spare.jpeg',
      mediaType: 'image/jpeg',
      hash: await sha256Hex(JPG_BYTES),
    },
    ASSET_JPG,
  )
  state = apply(state, {
    type: 'setDeckEntryCount',
    cardContentId: asCardContentId(CARD_B),
    count: 2,
  })
  state = apply(state, {
    type: 'reorderCardContents',
    cardContentIds: [asCardContentId(CARD_B), asCardContentId(CARD_A)],
  })

  const built = freezeCreatorProject({
    ...state,
    cardContents: {
      ...state.cardContents,
      [CARD_A]: {
        ...state.cardContents[CARD_A],
        name: 'Alpha',
        imageAssetId: asCreatorAssetId(ASSET_PNG),
        fields: { [FIELD_ID]: 'Template body text' },
        useTemplate: true,
        templateId: state.templates[TEMPLATE_ID].templateId,
        customLayout: null,
      },
      [CARD_B]: {
        ...state.cardContents[CARD_B],
        name: 'Beta',
        fields: { [FIELD_ID]: 'Custom body text' },
        useTemplate: false,
        templateId: null,
        customLayout: state.templates[TEMPLATE_ID],
      },
    },
  })
  expect(inspectCreatorProject(built)).toEqual([])
  return built
}

const BYTES_BY_ID: Readonly<Record<string, Uint8Array>> = {
  [ASSET_PNG]: PNG_BYTES,
  [ASSET_JPG]: JPG_BYTES,
}

function exportOptions(overrides: Partial<SerializeCgnlpOptions> = {}): SerializeCgnlpOptions {
  return {
    creatorVersion: '1.2.0',
    resolveAssetBytes: (assetId) => BYTES_BY_ID[assetId],
    now: () => NOW,
    ...overrides,
  }
}

async function exportBytes(
  project: CreatorProject,
  overrides: Partial<SerializeCgnlpOptions> = {},
): Promise<Uint8Array> {
  const result = await serializeCgnlp(project, exportOptions(overrides))
  if (!result.ok) throw new Error(`export failed: ${result.error.code}`)
  return result.bytes
}

async function readArchive(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false })
  const map = new Map<string, Uint8Array>()
  for (const entry of await reader.getEntries()) {
    if (entry.directory || !entry.getData) continue
    map.set(entry.filename, await entry.getData(new Uint8ArrayWriter(), { useWebWorkers: false }))
  }
  await reader.close()
  return map
}

async function rebuildArchive(pairs: Iterable<readonly [string, Uint8Array]>): Promise<Uint8Array> {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false })
  for (const [name, bytes] of pairs) {
    await writer.add(name, new Uint8ArrayReader(bytes), { useWebWorkers: false, level: 0 })
  }
  return writer.close()
}

/** Rebuilds `base` with `replacements` applied (an `undefined` value deletes the entry). */
async function tamper(
  base: Map<string, Uint8Array>,
  replacements: Readonly<Record<string, Uint8Array | undefined>>,
): Promise<Uint8Array> {
  const next = new Map(base)
  for (const [name, value] of Object.entries(replacements)) {
    if (value === undefined) next.delete(name)
    else next.set(name, value)
  }
  return rebuildArchive(next)
}

/** Renames every local-header and central-directory occurrence of `from` to `to` (equal length). */
function renameEntry(source: Uint8Array, from: string, to: string): Uint8Array {
  if (from.length !== to.length) throw new Error('renameEntry requires equal-length names')
  const output = new Uint8Array(source)
  const view = new DataView(output.buffer)
  const decoder = new TextDecoder()
  const replacement = new TextEncoder().encode(to)
  for (let offset = 0; offset <= output.length - 4; offset += 1) {
    const signature = view.getUint32(offset, true)
    if (signature === 0x04034b50) {
      const nameLength = view.getUint16(offset + 26, true)
      const name = decoder.decode(output.subarray(offset + 30, offset + 30 + nameLength))
      if (name === from) output.set(replacement, offset + 30)
    } else if (signature === 0x02014b50) {
      const nameLength = view.getUint16(offset + 28, true)
      const name = decoder.decode(output.subarray(offset + 46, offset + 46 + nameLength))
      if (name === from) output.set(replacement, offset + 46)
    }
  }
  return output
}

function patchCentralDirectory(
  source: Uint8Array,
  filename: string,
  patch: {
    readonly compressionMethod?: number
    readonly compressedSize?: number
    readonly uncompressedSize?: number
  },
): Uint8Array {
  const output = new Uint8Array(source)
  const view = new DataView(output.buffer)
  const decoder = new TextDecoder()
  for (let offset = 0; offset <= output.length - 46; offset += 1) {
    if (view.getUint32(offset, true) !== 0x02014b50) continue
    const nameLength = view.getUint16(offset + 28, true)
    const name = decoder.decode(output.subarray(offset + 46, offset + 46 + nameLength))
    if (name !== filename) continue
    if (patch.compressionMethod !== undefined) {
      view.setUint16(offset + 10, patch.compressionMethod, true)
    }
    if (patch.compressedSize !== undefined) view.setUint32(offset + 20, patch.compressedSize, true)
    if (patch.uncompressedSize !== undefined) {
      view.setUint32(offset + 24, patch.uncompressedSize, true)
    }
    return output
  }
  throw new Error(`central directory entry not found: ${filename}`)
}

function expectFailure(result: Awaited<ReturnType<typeof importCgnlp>>, code: string): void {
  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.error.code).toBe(code)
  expect('project' in result).toBe(false)
  expect('assets' in result).toBe(false)
}

function expectDeepFrozen(value: unknown, seen = new Set<object>()): void {
  if (value === null || typeof value !== 'object' || seen.has(value)) return
  seen.add(value)
  expect(Object.isFrozen(value)).toBe(true)
  for (const nested of Object.values(value as Record<string, unknown>)) {
    expectDeepFrozen(nested, seen)
  }
}

function entityView(project: CreatorProject): unknown {
  return {
    cardContents: project.cardContents,
    deck: project.deck,
    assets: project.assets,
    templates: project.templates,
    cardOrder: project.cardOrder,
  }
}

async function validArchiveEntries(): Promise<Map<string, Uint8Array>> {
  return readArchive(await exportBytes(await validProject()))
}

describe('.cgnlp v1 import — normal restore and round-trip', () => {
  it('restores an empty project with no Asset binaries', async () => {
    const bytes = await exportBytes(emptyProject(), { requestedProjectName: 'Empty' })
    const result = await importCgnlp(bytes)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.project).toMatchObject({
      formatVersion: 2,
      projectId: PROJECT_ID,
      projectName: 'Empty',
      creatorVersion: '1.2.0',
      revision: 1,
      notes: '',
      defaultTemplateId: null,
    })
    expect(result.project.fieldDefinitions).toEqual([])
    expect(Object.keys(result.project.cardContents)).toEqual([])
    expect(Object.keys(result.project.templates)).toEqual([])
    expect(Object.keys(result.project.assets)).toEqual([])
    expect(result.project.deck).toEqual({ entries: {}, order: [] })
    expect(result.assets.size).toBe(0)
    expect(inspectCreatorProject(result.project)).toEqual([])
    expectDeepFrozen(result.project)
  })

  it('restores CardContent, count-0 cards, cardOrder, deck.order, Template, customLayout, fields, and unused Assets', async () => {
    const result = await importCgnlp(await exportBytes(await validProject()))

    expect(result.ok).toBe(true)
    if (!result.ok) return
    const project = result.project

    expect(project.cardOrder).toEqual([CARD_B, CARD_A])
    expect(project.cardContents[CARD_A]).toMatchObject({
      name: 'Alpha',
      imageAssetId: ASSET_PNG,
      useTemplate: true,
      templateId: TEMPLATE_ID,
      customLayout: null,
      fields: { [FIELD_ID]: 'Template body text' },
    })
    expect(project.cardContents[CARD_B]).toMatchObject({
      name: 'Beta',
      imageAssetId: null,
      useTemplate: false,
      templateId: null,
      fields: { [FIELD_ID]: 'Custom body text' },
    })
    expect(project.cardContents[CARD_B].customLayout).not.toBeNull()

    expect(project.deck.entries[CARD_A]).toEqual({ cardContentId: CARD_A, count: 0 })
    expect(project.deck.entries[CARD_B]).toEqual({ cardContentId: CARD_B, count: 2 })
    expect(project.deck.order).toEqual([CARD_B, CARD_B])

    expect(Object.keys(project.templates)).toEqual([TEMPLATE_ID])
    expect(project.templates[TEMPLATE_ID].textFields[0]).toMatchObject({ fieldId: FIELD_ID })
    expect(project.templates[TEMPLATE_ID].textFields[0]).not.toHaveProperty('name')
    // Model v2 — the label lives on the Project Field definition.
    expect(project.fieldDefinitions).toContainEqual({ fieldId: FIELD_ID, label: 'Body' })

    expect(Object.keys(project.assets).sort()).toEqual([ASSET_PNG, ASSET_JPG].sort())
    expect(project.assets[ASSET_JPG]).toMatchObject({
      fileName: 'spare.jpeg',
      mediaType: 'image/jpeg',
    })

    expect([...result.assets.keys()].sort()).toEqual([ASSET_PNG, ASSET_JPG].sort())
    expect(result.assets.get(asCreatorAssetId(ASSET_PNG))).toEqual(PNG_BYTES)
    expect(result.assets.get(asCreatorAssetId(ASSET_JPG))).toEqual(JPG_BYTES)
    expect(inspectCreatorProject(project)).toEqual([])
  })

  it('round-trips project → serialize → import with a semantically identical project', async () => {
    const exported = await serializeCgnlp(await validProject(), exportOptions())
    expect(exported.ok).toBe(true)
    if (!exported.ok) return
    const imported = await importCgnlp(exported.bytes)
    expect(imported.ok).toBe(true)
    if (!imported.ok) return
    expect(imported.project).toEqual(exported.project)
  })

  it('is stable across Export → Import → Export → Import, advancing only save metadata', async () => {
    const first = await importCgnlp(await exportBytes(await validProject()))
    expect(first.ok).toBe(true)
    if (!first.ok) return

    const reExported = await serializeCgnlp(first.project, {
      creatorVersion: '1.3.0',
      now: () => LATER,
      resolveAssetBytes: (assetId) => first.assets.get(asCreatorAssetId(assetId)),
    })
    expect(reExported.ok).toBe(true)
    if (!reExported.ok) return

    const second = await importCgnlp(reExported.bytes)
    expect(second.ok).toBe(true)
    if (!second.ok) return

    expect(entityView(second.project)).toEqual(entityView(first.project))
    expect(second.project).toEqual(reExported.project)
    expect(second.project.revision).toBe(first.project.revision + 1)
    expect(second.project.creatorVersion).toBe('1.3.0')
    expect(second.project.updatedAt).toBe(LATER.toISOString())
    expect(second.project.createdAt).toBe(first.project.createdAt)
  })

  it.each(['Uint8Array', 'ArrayBuffer', 'Blob'] as const)('accepts a %s source', async (kind) => {
    const copy = new Uint8Array(await exportBytes(await validProject()))
    const source = kind === 'Uint8Array' ? copy : kind === 'ArrayBuffer' ? copy.buffer : new Blob([copy])
    expect((await importCgnlp(source)).ok).toBe(true)
  })
})

describe('.cgnlp v1 import — ZIP safety', () => {
  it('rejects non-ZIP bytes without throwing', async () => {
    expectFailure(await importCgnlp(new Uint8Array([1, 2, 3, 4, 5])), 'MALFORMED_ARCHIVE')
  })

  it('rejects a missing required JSON entry', async () => {
    const archive = await tamper(await validArchiveEntries(), { 'deck.json': undefined })
    expectFailure(await importCgnlp(archive), 'MISSING_REQUIRED_ENTRY')
  })

  it.each(['../evil.txt', 'nested\\evil.txt', 'C:/evil.txt'])(
    'rejects an unsafe entry path: %s',
    async (name) => {
      const archive = await tamper(await validArchiveEntries(), { [name]: enc('x') })
      const result = await importCgnlp(archive)
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(['UNSAFE_ARCHIVE_PATH', 'MALFORMED_ARCHIVE']).toContain(result.error.code)
    },
  )

  it('rejects a duplicate archive entry', async () => {
    // Build with a distinct 10-char name, then rename it onto "cards.json".
    const withExtra = await rebuildArchive([
      ...(await validArchiveEntries()),
      ['dupey.json', enc('{"unused":1}')],
    ])
    const archive = renameEntry(withExtra, 'dupey.json', 'cards.json')
    const result = await importCgnlp(archive)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(['DUPLICATE_ARCHIVE_ENTRY', 'MALFORMED_ARCHIVE']).toContain(result.error.code)
  })

  it('rejects an unsupported compression method', async () => {
    const archive = patchCentralDirectory(await exportBytes(await validProject()), 'assets.json', {
      compressionMethod: 7,
    })
    expectFailure(await importCgnlp(archive), 'UNSUPPORTED_ARCHIVE')
  })

  it('rejects a corrupted entry whose central directory disagrees with its local header', async () => {
    const archive = patchCentralDirectory(await exportBytes(await validProject()), 'deck.json', {
      compressedSize: 41,
    })
    const result = await importCgnlp(archive)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(['MALFORMED_ARCHIVE', 'ARCHIVE_LIMIT_EXCEEDED']).toContain(result.error.code)
  })
})

describe('.cgnlp v1 import — JSON and schema', () => {
  it('rejects malformed JSON', async () => {
    const archive = await tamper(await validArchiveEntries(), { 'project.json': enc('{ not json') })
    expectFailure(await importCgnlp(archive), 'MALFORMED_JSON')
  })

  it('rejects a schema-shape violation', async () => {
    const archive = await tamper(await validArchiveEntries(), {
      'templates.json': enc('{"templates":"nope"}'),
    })
    expectFailure(await importCgnlp(archive), 'INVALID_SCHEMA')
  })

  it('rejects an unsupported formatVersion', async () => {
    const base = await validArchiveEntries()
    const project = jsonOf(base, 'project.json')
    project.formatVersion = 3
    const archive = await tamper(base, { 'project.json': enc(JSON.stringify(project)) })
    expectFailure(await importCgnlp(archive), 'UNSUPPORTED_FORMAT_VERSION')
  })

  it('rejects a non-UUID projectId', async () => {
    const base = await validArchiveEntries()
    const project = jsonOf(base, 'project.json')
    project.projectId = 'not-a-uuid'
    const archive = await tamper(base, { 'project.json': enc(JSON.stringify(project)) })
    expectFailure(await importCgnlp(archive), 'INVALID_ID')
  })

  it.each(['', '   '])('rejects a blank projectName: %j', async (projectName) => {
    const base = await validArchiveEntries()
    const project = jsonOf(base, 'project.json')
    project.projectName = projectName
    const archive = await tamper(base, { 'project.json': enc(JSON.stringify(project)) })
    expectFailure(await importCgnlp(archive), 'INVALID_PROJECT_NAME')
  })

  it('rejects a broken Card → Asset reference', async () => {
    const base = await validArchiveEntries()
    const cards = jsonOf(base, 'cards.json')
    arr(cards.cards)[1].imageAssetId = UNKNOWN_ID
    const archive = await tamper(base, { 'cards.json': enc(JSON.stringify(cards)) })
    expectFailure(await importCgnlp(archive), 'BROKEN_REFERENCE')
  })

  it('rejects a broken Card → Template reference', async () => {
    const base = await validArchiveEntries()
    const cards = jsonOf(base, 'cards.json')
    arr(cards.cards)[1].templateId = UNKNOWN_ID
    const archive = await tamper(base, { 'cards.json': enc(JSON.stringify(cards)) })
    expectFailure(await importCgnlp(archive), 'BROKEN_REFERENCE')
  })

  it('rejects a broken Deck → Card reference', async () => {
    const base = await validArchiveEntries()
    const deck = jsonOf(base, 'deck.json')
    arr(deck.entries).push({ cardContentId: UNKNOWN_ID, count: 0 })
    const archive = await tamper(base, { 'deck.json': enc(JSON.stringify(deck)) })
    expectFailure(await importCgnlp(archive), 'BROKEN_REFERENCE')
  })

  it('rejects a cardOrder that omits a card', async () => {
    const base = await validArchiveEntries()
    const cards = jsonOf(base, 'cards.json')
    cards.cardOrder = [CARD_B]
    const archive = await tamper(base, { 'cards.json': enc(JSON.stringify(cards)) })
    expectFailure(await importCgnlp(archive), 'BROKEN_REFERENCE')
  })

  it('rejects a deck.order occurrence/count mismatch', async () => {
    const base = await validArchiveEntries()
    const deck = jsonOf(base, 'deck.json')
    deck.order = [CARD_B]
    const archive = await tamper(base, { 'deck.json': enc(JSON.stringify(deck)) })
    expectFailure(await importCgnlp(archive), 'DECK_ORDER_MISMATCH')
  })

  it('rejects a prototype-polluting fields key', async () => {
    const base = await validArchiveEntries()
    const cards = jsonOf(base, 'cards.json')
    arr(cards.cards)[0].fields = JSON.parse('{"__proto__":"polluted"}') as MutableJson
    const archive = await tamper(base, { 'cards.json': enc(JSON.stringify(cards)) })
    const result = await importCgnlp(archive)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(['INVALID_ID', 'INVALID_SCHEMA']).toContain(result.error.code)
  })
})

describe('.cgnlp v1 import — Asset integrity', () => {
  it('rejects a missing Asset binary', async () => {
    const archive = await tamper(await validArchiveEntries(), {
      [`assets/${ASSET_JPG}.jpg`]: undefined,
    })
    expectFailure(await importCgnlp(archive), 'MISSING_ASSET_BINARY')
  })

  it('rejects an Asset whose bytes do not match the recorded SHA-256', async () => {
    const archive = await tamper(await validArchiveEntries(), {
      [`assets/${ASSET_PNG}.png`]: PNG_BYTES_ALT,
    })
    expectFailure(await importCgnlp(archive), 'ASSET_HASH_MISMATCH')
  })

  it('rejects an Asset whose bytes do not match the declared media type', async () => {
    const archive = await tamper(await validArchiveEntries(), {
      [`assets/${ASSET_PNG}.png`]: JPG_BYTES,
    })
    expectFailure(await importCgnlp(archive), 'ASSET_MIME_MISMATCH')
  })

  it('rejects an Asset that is not a PNG or JPEG', async () => {
    const archive = await tamper(await validArchiveEntries(), {
      [`assets/${ASSET_PNG}.png`]: WEBP_BYTES,
    })
    expectFailure(await importCgnlp(archive), 'UNSUPPORTED_IMAGE_FORMAT')
  })

  it('rejects an assets.json path that is not the assetId-derived path', async () => {
    const base = await validArchiveEntries()
    const assets = jsonOf(base, 'assets.json')
    arr(assets.assets)[0].path = 'assets/attacker-chosen.png'
    const archive = await tamper(base, { 'assets.json': enc(JSON.stringify(assets)) })
    expectFailure(await importCgnlp(archive), 'ASSET_PATH_MISMATCH')
  })

  it('rejects an assets.json hash that is not lowercase hex SHA-256', async () => {
    const base = await validArchiveEntries()
    const assets = jsonOf(base, 'assets.json')
    arr(assets.assets)[0].hash = 'not-a-real-hash'
    const archive = await tamper(base, { 'assets.json': enc(JSON.stringify(assets)) })
    expectFailure(await importCgnlp(archive), 'INVALID_SCHEMA')
  })
})

describe('.cgnlp v1 import — atomicity and isolation', () => {
  it('returns only { ok:false, error } on failure', async () => {
    const result = await importCgnlp(new Uint8Array([9, 9, 9]))
    expect(result).toEqual({
      ok: false,
      error: expect.objectContaining({ code: 'MALFORMED_ARCHIVE' }),
    })
  })

  it('deep-freezes the restored project', async () => {
    const result = await importCgnlp(await exportBytes(await validProject()))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expectDeepFrozen(result.project)
    expect(Object.isFrozen(result.project.cardContents)).toBe(true)
  })

  it('isolates returned Asset bytes from the archive source and from each other', async () => {
    const bytes = await exportBytes(await validProject())
    const first = await importCgnlp(bytes)
    expect(first.ok).toBe(true)
    if (!first.ok) return

    first.assets.get(asCreatorAssetId(ASSET_PNG))?.fill(0)
    first.assets.get(asCreatorAssetId(ASSET_JPG))?.fill(1)

    const second = await importCgnlp(bytes)
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.assets.get(asCreatorAssetId(ASSET_PNG))).toEqual(PNG_BYTES)
    expect(second.assets.get(asCreatorAssetId(ASSET_JPG))).toEqual(JPG_BYTES)
    expect(inspectCreatorProject(second.project)).toEqual([])
  })

  it('surfaces Stage 1 invariant failures as INVALID_NORMALIZED_PROJECT', async () => {
    const base = await validArchiveEntries()
    const cards = jsonOf(base, 'cards.json')
    const templates = jsonOf(base, 'templates.json')
    const cardA = arr(cards.cards).find((card) => card.cardContentId === CARD_A)
    if (cardA) cardA.customLayout = arr(templates.templates)[0]
    const archive = await tamper(base, { 'cards.json': enc(JSON.stringify(cards)) })
    expectFailure(await importCgnlp(archive), 'INVALID_NORMALIZED_PROJECT')
  })
})
