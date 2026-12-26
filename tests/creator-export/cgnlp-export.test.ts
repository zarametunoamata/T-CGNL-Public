import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js'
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
import {
  serializeCgnlp,
  type CreatorAssetBytesResolver,
  type SerializeCgnlpOptions,
} from '../../src/creator-export'
import { importCgnlp } from '../../src/creator-import'

const PROJECT_ID = '00000000-0000-4000-8000-000000000001'
const CARD_A = '00000000-0000-4000-8000-000000000002'
const CARD_B = '00000000-0000-4000-8000-000000000003'
const TEMPLATE_ID = '00000000-0000-4000-8000-000000000004'
const FIELD_ID = '00000000-0000-4000-8000-000000000005'
const ASSET_PNG = '00000000-0000-4000-8000-000000000006'
const ASSET_JPG = '00000000-0000-4000-8000-000000000007'
const NOW = new Date('2026-09-04T10:00:00.000Z')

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
const JPG_BYTES = jpegWithSize(4, 4)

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

function newProject(): CreatorProject {
  return createCreatorProject({ creatorVersion: '1.0.0' }, runtime(PROJECT_ID))
}

function applySuccess(
  state: CreatorProject,
  operation: CreatorOperation,
  ...ids: string[]
): CreatorProject {
  const result = applyCreatorOperation(state, operation, ids.length ? runtime(...ids) : {})
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
  return result.state
}

const layoutShape = {
  canvas: { width: 630, height: 880, backgroundColor: '#ffffff' as string | null },
  imageSlot: { bounds: { x: 20, y: 20, width: 590, height: 500 }, fit: 'cover' as const },
  nameField: null,
}

function template() {
  return {
    name: 'Default',
    ...layoutShape,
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

function options(overrides: Partial<SerializeCgnlpOptions> = {}): SerializeCgnlpOptions {
  return {
    creatorVersion: '1.2.0',
    resolveAssetBytes: () => undefined,
    now: () => NOW,
    ...overrides,
  }
}

function resolver(map: Readonly<Record<string, Uint8Array>>): CreatorAssetBytesResolver {
  return (assetId) => map[assetId]
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer)
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('')
}

const PNG_HASH = await sha256Hex(PNG_BYTES)
const JPG_HASH = await sha256Hex(JPG_BYTES)

async function readArchive(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false })
  const out = new Map<string, Uint8Array>()
  for (const entry of await reader.getEntries()) {
    if (entry.directory || !entry.getData) continue
    out.set(entry.filename, await entry.getData(new Uint8ArrayWriter(), { useWebWorkers: false }))
  }
  await reader.close()
  return out
}

function text(bytes: Uint8Array | undefined): string {
  return new TextDecoder().decode(bytes)
}

function jsonEntry(archive: Map<string, Uint8Array>, name: string): Record<string, unknown> {
  return JSON.parse(text(archive.get(name))) as Record<string, unknown>
}

/** A valid project exercising every editing detail Stage 2 must preserve. */
async function complexProject(): Promise<CreatorProject> {
  let state = applySuccess(newProject(), { type: 'addTemplate', template: template() }, TEMPLATE_ID, FIELD_ID)
  state = applySuccess(state, { type: 'addCardContent' }, CARD_A)
  state = applySuccess(state, { type: 'addCardContent' }, CARD_B)
  state = applySuccess(
    state,
    { type: 'registerAsset', fileName: 'user picture.png', mediaType: 'image/png', hash: PNG_HASH },
    ASSET_PNG,
  )
  state = applySuccess(
    state,
    { type: 'registerAsset', fileName: 'front.jpeg', mediaType: 'image/jpeg', hash: JPG_HASH },
    ASSET_JPG,
  )
  state = applySuccess(state, {
    type: 'setDeckEntryCount',
    cardContentId: asCardContentId(CARD_B),
    count: 2,
  })
  state = applySuccess(state, {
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
        imageAssetId: asCreatorAssetId(ASSET_JPG),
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

describe('.cgnlp v1 serializer output', () => {
  it('writes the six required JSON entries and no asset binaries for an empty project', async () => {
    const result = await serializeCgnlp(newProject(), options({ requestedProjectName: 'Empty' }))

    expect(result.ok).toBe(true)
    if (!result.ok) return
    const archive = await readArchive(result.bytes)
    expect([...archive.keys()].sort()).toEqual([
      'assets.json',
      'cards.json',
      'deck.json',
      'fields.json',
      'project.json',
      'templates.json',
    ])
    expect(jsonEntry(archive, 'assets.json')).toEqual({ assets: [] })
    expect(jsonEntry(archive, 'cards.json')).toEqual({ cardOrder: [], cards: [] })
    expect(jsonEntry(archive, 'deck.json')).toEqual({ entries: [], order: [] })
    expect(jsonEntry(archive, 'fields.json')).toEqual({ fields: [] })
    expect(jsonEntry(archive, 'templates.json')).toEqual({ templates: [] })
  })

  it('serializes project metadata without runtime-only state', async () => {
    const result = await serializeCgnlp(newProject(), options({ requestedProjectName: 'My Deck' }))
    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(jsonEntry(await readArchive(result.bytes), 'project.json')).toEqual({
      formatVersion: 2,
      projectId: PROJECT_ID,
      projectName: 'My Deck',
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
      creatorVersion: '1.2.0',
      revision: 1,
      notes: '',
      defaultTemplateId: null,
    })
  })

  it('preserves CardContent detail, cardOrder, count-0 cards, deck.order, and Templates', async () => {
    const project = await complexProject()
    const result = await serializeCgnlp(
      project,
      options({ resolveAssetBytes: resolver({ [ASSET_PNG]: PNG_BYTES, [ASSET_JPG]: JPG_BYTES }) }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const archive = await readArchive(result.bytes)

    const cards = jsonEntry(archive, 'cards.json') as {
      cardOrder: string[]
      cards: Array<Record<string, unknown>>
    }
    expect(cards.cardOrder).toEqual([CARD_B, CARD_A])
    expect(cards.cards.map((card) => card.cardContentId)).toEqual([CARD_B, CARD_A])
    expect(cards.cards[0]).toMatchObject({
      cardContentId: CARD_B,
      name: 'Beta',
      imageAssetId: null,
      useTemplate: false,
      templateId: null,
      fields: { [FIELD_ID]: 'Custom body text' },
    })
    expect(cards.cards[0].customLayout).not.toBeNull()
    expect(cards.cards[1]).toMatchObject({
      cardContentId: CARD_A,
      name: 'Alpha',
      imageAssetId: ASSET_JPG,
      useTemplate: true,
      templateId: TEMPLATE_ID,
      customLayout: null,
      fields: { [FIELD_ID]: 'Template body text' },
    })

    const deck = jsonEntry(archive, 'deck.json') as {
      entries: Array<{ cardContentId: string; count: number }>
      order: string[]
    }
    expect(deck.entries).toEqual([
      { cardContentId: CARD_B, count: 2 },
      { cardContentId: CARD_A, count: 0 },
    ])
    expect(deck.order).toEqual([CARD_B, CARD_B])

    const templates = jsonEntry(archive, 'templates.json') as {
      templates: Array<Record<string, unknown>>
    }
    expect(templates.templates).toHaveLength(1)
    expect(templates.templates[0]).toMatchObject({ templateId: TEMPLATE_ID, name: 'Default' })
    const textFields = templates.templates[0].textFields as Array<Record<string, unknown>>
    // Model v2 — a placement is a fieldId + geometry; the label lives in fields.json.
    expect(textFields[0]).toMatchObject({ fieldId: FIELD_ID })
    expect(textFields[0]).not.toHaveProperty('name')
    expect(textFields[0].style).toMatchObject({ fontSize: 16, minFontSize: 10 })

    const fields = jsonEntry(archive, 'fields.json') as {
      fields: Array<{ fieldId: string; label: string }>
    }
    expect(fields.fields).toContainEqual({ fieldId: FIELD_ID, label: 'Body' })
  })

  it('keeps unused Assets and stores every Asset binary under an assetId-based path', async () => {
    const project = await complexProject()
    const result = await serializeCgnlp(
      project,
      options({ resolveAssetBytes: resolver({ [ASSET_PNG]: PNG_BYTES, [ASSET_JPG]: JPG_BYTES }) }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const archive = await readArchive(result.bytes)

    const assets = jsonEntry(archive, 'assets.json') as { assets: Array<Record<string, unknown>> }
    expect(assets.assets).toEqual([
      {
        assetId: ASSET_PNG,
        fileName: 'user picture.png',
        mediaType: 'image/png',
        hash: PNG_HASH,
        path: `assets/${ASSET_PNG}.png`,
      },
      {
        assetId: ASSET_JPG,
        fileName: 'front.jpeg',
        mediaType: 'image/jpeg',
        hash: JPG_HASH,
        path: `assets/${ASSET_JPG}.jpg`,
      },
    ])
    expect(archive.get(`assets/${ASSET_PNG}.png`)).toEqual(PNG_BYTES)
    expect(archive.get(`assets/${ASSET_JPG}.jpg`)).toEqual(JPG_BYTES)
  })

  it('never uses the user-supplied fileName as the ZIP path', async () => {
    let state = applySuccess(newProject(), { type: 'addCardContent' }, CARD_A)
    state = applySuccess(
      state,
      {
        type: 'registerAsset',
        fileName: '../../etc/passwd',
        mediaType: 'image/png',
        hash: PNG_HASH,
      },
      ASSET_PNG,
    )
    const result = await serializeCgnlp(state, options({ resolveAssetBytes: resolver({ [ASSET_PNG]: PNG_BYTES }) }))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const archive = await readArchive(result.bytes)
    expect([...archive.keys()]).toContain(`assets/${ASSET_PNG}.png`)
    expect([...archive.keys()].every((name) => !name.includes('..'))).toBe(true)
    const assets = jsonEntry(archive, 'assets.json') as { assets: Array<Record<string, unknown>> }
    expect(assets.assets[0].fileName).toBe('../../etc/passwd')
  })

  it('produces byte-identical JSON entries for the same project and options', async () => {
    const project = await complexProject()
    const make = () =>
      serializeCgnlp(
        project,
        options({ resolveAssetBytes: resolver({ [ASSET_PNG]: PNG_BYTES, [ASSET_JPG]: JPG_BYTES }) }),
      )
    const first = await make()
    const second = await make()
    expect(first.ok && second.ok).toBe(true)
    if (!first.ok || !second.ok) return
    const a = await readArchive(first.bytes)
    const b = await readArchive(second.bytes)
    for (const name of ['project.json', 'templates.json', 'cards.json', 'deck.json', 'assets.json']) {
      expect(text(a.get(name))).toBe(text(b.get(name)))
    }
  })
})

describe('.cgnlp v1 explicit-save metadata', () => {
  it('keeps revision 1 on the first save and advances it on later saves', async () => {
    const first = await serializeCgnlp(
      newProject(),
      options({ creatorVersion: '2.0.0', now: () => new Date('2026-09-04T00:00:00.000Z') }),
    )
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.project.revision).toBe(1)
    expect(first.project.updatedAt).toBe('2026-09-04T00:00:00.000Z')
    expect(first.project.creatorVersion).toBe('2.0.0')
    expect(first.project.createdAt).toBe(NOW.toISOString())

    const second = await serializeCgnlp(
      first.project,
      options({ creatorVersion: '2.1.0', now: () => new Date('2026-09-05T00:00:00.000Z') }),
    )
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.project.revision).toBe(2)
    expect(second.project.updatedAt).toBe('2026-09-05T00:00:00.000Z')
    expect(second.project.creatorVersion).toBe('2.1.0')

    const third = await serializeCgnlp(second.project, options())
    expect(third.ok && third.project.revision).toBe(3)
  })

  it('confirms projectName from an explicit name, a blank fallback, and a collision resolver', async () => {
    const explicit = await serializeCgnlp(
      newProject(),
      options({ requestedProjectName: '  Trimmed Deck  ' }),
    )
    expect(explicit.ok && explicit.project.projectName).toBe('Trimmed Deck')

    const blank = await serializeCgnlp(newProject(), options({ requestedProjectName: '   ' }))
    expect(blank.ok && blank.project.projectName).toBe('新規')

    let calls = 0
    const collided = await serializeCgnlp(
      newProject(),
      options({
        requestedProjectName: null,
        resolveProjectName: (candidate) => {
          calls += 1
          return `${candidate}(${calls})`
        },
      }),
    )
    expect(collided.ok && collided.project.projectName).toBe('新規(1)')
  })

  it('keeps an already-confirmed projectName when no new name is requested', async () => {
    const first = await serializeCgnlp(newProject(), options({ requestedProjectName: 'Stable' }))
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const second = await serializeCgnlp(first.project, options())
    expect(second.ok && second.project.projectName).toBe('Stable')
  })

  it('trims a padded resolveProjectName result before confirming it', async () => {
    const result = await serializeCgnlp(
      newProject(),
      options({ requestedProjectName: null, resolveProjectName: () => '  新規(1)  ' }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.project.projectName).toBe('新規(1)')
    expect(jsonEntry(await readArchive(result.bytes), 'project.json').projectName).toBe('新規(1)')
  })
})

describe('.cgnlp v1 export atomicity and validation', () => {
  function expectUnchangedFailure(
    result: Awaited<ReturnType<typeof serializeCgnlp>>,
    project: CreatorProject,
    before: string,
    code: string,
  ): void {
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe(code)
    expect(result.project).toBe(project)
    expect(JSON.stringify(project)).toBe(before)
  }

  it('rejects a CreatorProject that already violates Stage 1 invariants', async () => {
    const invalid = freezeCreatorProject({ ...newProject(), revision: 0 })
    const before = JSON.stringify(invalid)
    const result = await serializeCgnlp(invalid, options())
    expectUnchangedFailure(result, invalid, before, 'INVALID_PROJECT')
    if (!result.ok) expect(result.error.violations?.length).toBeGreaterThan(0)
  })

  it('rejects an empty creatorVersion through saved-metadata validation', async () => {
    const project = newProject()
    const before = JSON.stringify(project)
    const result = await serializeCgnlp(project, options({ creatorVersion: '' }))
    expectUnchangedFailure(result, project, before, 'INVALID_PROJECT')
  })

  it.each([
    ['an empty string', () => ''],
    ['a whitespace-only string', () => '   '],
    ['a non-string value', () => 42 as unknown as string],
  ])('rejects a resolveProjectName result that is %s without advancing metadata', async (_label, resolveProjectName) => {
    const project = newProject()
    const before = JSON.stringify(project)
    const result = await serializeCgnlp(
      project,
      options({ requestedProjectName: null, resolveProjectName }),
    )
    expectUnchangedFailure(result, project, before, 'INVALID_PROJECT_NAME')
    if (!result.ok) {
      expect(result.project.projectName).toBeNull()
      expect(result.project.updatedAt).toBeNull()
      expect(result.project.revision).toBe(1)
      expect(result.project.creatorVersion).toBe('1.0.0')
    }
  })

  it('rejects a blank resolveProjectName result applied to an explicit requested name', async () => {
    const project = newProject()
    const before = JSON.stringify(project)
    const result = await serializeCgnlp(
      project,
      options({ requestedProjectName: 'My Deck', resolveProjectName: () => '\t\n ' }),
    )
    expectUnchangedFailure(result, project, before, 'INVALID_PROJECT_NAME')
  })

  it('fails without advancing metadata when Asset bytes are missing', async () => {
    let state = applySuccess(newProject(), { type: 'addCardContent' }, CARD_A)
    state = applySuccess(
      state,
      { type: 'registerAsset', fileName: 'a.png', mediaType: 'image/png', hash: 'hash-a' },
      ASSET_PNG,
    )
    const before = JSON.stringify(state)
    const result = await serializeCgnlp(state, options({ resolveAssetBytes: () => undefined }))
    expectUnchangedFailure(result, state, before, 'ASSET_BYTES_UNAVAILABLE')
    if (!result.ok) expect(result.error.assetId).toBe(ASSET_PNG)
  })

  it('maps a throwing Asset resolver to ASSET_BYTES_RESOLVER_FAILED', async () => {
    let state = applySuccess(newProject(), { type: 'addCardContent' }, CARD_A)
    state = applySuccess(
      state,
      { type: 'registerAsset', fileName: 'a.png', mediaType: 'image/png', hash: 'hash-a' },
      ASSET_PNG,
    )
    const before = JSON.stringify(state)
    const result = await serializeCgnlp(
      state,
      options({
        resolveAssetBytes: () => {
          throw new Error('backing store offline')
        },
      }),
    )
    expectUnchangedFailure(result, state, before, 'ASSET_BYTES_RESOLVER_FAILED')
  })

  it('treats empty Asset bytes as missing', async () => {
    let state = applySuccess(newProject(), { type: 'addCardContent' }, CARD_A)
    state = applySuccess(
      state,
      { type: 'registerAsset', fileName: 'a.png', mediaType: 'image/png', hash: 'hash-a' },
      ASSET_PNG,
    )
    const before = JSON.stringify(state)
    const result = await serializeCgnlp(
      state,
      options({ resolveAssetBytes: resolver({ [ASSET_PNG]: new Uint8Array() }) }),
    )
    expectUnchangedFailure(result, state, before, 'ASSET_BYTES_UNAVAILABLE')
  })

  it('never advances the project when the metadata clock throws', async () => {
    const project = newProject()
    const before = JSON.stringify(project)
    const result = await serializeCgnlp(
      project,
      options({
        now: () => {
          throw new Error('no clock')
        },
      }),
    )
    expectUnchangedFailure(result, project, before, 'INTERNAL_EXPORT_ERROR')
  })

  it('does not read Asset bytes until the project passes validation', async () => {
    const invalid = freezeCreatorProject({ ...newProject(), revision: -5 })
    let touched = false
    const result = await serializeCgnlp(
      invalid,
      options({
        resolveAssetBytes: () => {
          touched = true
          return PNG_BYTES
        },
      }),
    )
    expect(result.ok).toBe(false)
    expect(touched).toBe(false)
  })

  it('snapshots Asset bytes so later caller mutation cannot corrupt the archive', async () => {
    const mutable = new Uint8Array([1, 2, 3, 4])
    let state = applySuccess(newProject(), { type: 'addCardContent' }, CARD_A)
    state = applySuccess(
      state,
      {
        type: 'registerAsset',
        fileName: 'a.png',
        mediaType: 'image/png',
        hash: await sha256Hex(mutable),
      },
      ASSET_PNG,
    )
    const result = await serializeCgnlp(
      state,
      options({ resolveAssetBytes: () => mutable }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    mutable.fill(0)
    const archive = await readArchive(result.bytes)
    expect(archive.get(`assets/${ASSET_PNG}.png`)).toEqual(new Uint8Array([1, 2, 3, 4]))
  })
})

describe('.cgnlp v1 export Asset hash gate', () => {
  function oneAssetProject(hash: string): CreatorProject {
    let state = applySuccess(newProject(), { type: 'addCardContent' }, CARD_A)
    state = applySuccess(
      state,
      { type: 'registerAsset', fileName: 'a.png', mediaType: 'image/png', hash },
      ASSET_PNG,
    )
    return state
  }

  it('Case A — fails Export when the metadata hash is not a lowercase hex SHA-256', async () => {
    const project = oneAssetProject('dummy-hash')
    expect(inspectCreatorProject(project)).toEqual([])
    const before = JSON.stringify(project)

    const result = await serializeCgnlp(
      project,
      options({ resolveAssetBytes: resolver({ [ASSET_PNG]: PNG_BYTES }) }),
    )

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('INVALID_ASSET_HASH')
    expect(result.error.assetId).toBe(ASSET_PNG)
    expect(result.project).toBe(project)
    expect(JSON.stringify(project)).toBe(before)
    expect(result.project.projectName).toBeNull()
    expect(result.project.updatedAt).toBeNull()
    expect(result.project.revision).toBe(1)
    expect(result.project.creatorVersion).toBe('1.0.0')
  })

  it('Case B — fails Export when a valid-shape hash does not match the real bytes', async () => {
    const project = oneAssetProject(JPG_HASH)
    const before = JSON.stringify(project)

    const result = await serializeCgnlp(
      project,
      options({ resolveAssetBytes: resolver({ [ASSET_PNG]: PNG_BYTES }) }),
    )

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ASSET_HASH_MISMATCH')
    expect(result.error.assetId).toBe(ASSET_PNG)
    expect(result.project).toBe(project)
    expect(JSON.stringify(project)).toBe(before)
  })

  it('Case C — succeeds with a matching hash and the archive imports cleanly in Stage 3', async () => {
    const project = oneAssetProject(PNG_HASH)
    const result = await serializeCgnlp(
      project,
      options({
        requestedProjectName: 'Hash gate',
        resolveAssetBytes: resolver({ [ASSET_PNG]: PNG_BYTES }),
      }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const imported = await importCgnlp(result.bytes)
    expect(imported.ok).toBe(true)
    if (!imported.ok) return
    expect(imported.project.assets[ASSET_PNG]).toMatchObject({ mediaType: 'image/png', hash: PNG_HASH })
    expect(imported.assets.get(asCreatorAssetId(ASSET_PNG))).toEqual(PNG_BYTES)
  })

  it('Case D — accepts matching hashes for both PNG and JPEG Assets and round-trips', async () => {
    const project = await complexProject()
    const exported = await serializeCgnlp(
      project,
      options({ resolveAssetBytes: resolver({ [ASSET_PNG]: PNG_BYTES, [ASSET_JPG]: JPG_BYTES }) }),
    )
    expect(exported.ok).toBe(true)
    if (!exported.ok) return

    const imported = await importCgnlp(exported.bytes)
    expect(imported.ok).toBe(true)
    if (!imported.ok) return
    expect(imported.project).toEqual(exported.project)
    expect(imported.assets.get(asCreatorAssetId(ASSET_PNG))).toEqual(PNG_BYTES)
    expect(imported.assets.get(asCreatorAssetId(ASSET_JPG))).toEqual(JPG_BYTES)
  })
})

describe('.cgnlp v1 export Asset hash TOCTOU', () => {
  it('hashes and stores one immutable snapshot even if the resolver array mutates during digest', async () => {
    const live = new Uint8Array(PNG_BYTES) // the resolver's backing array
    const hash = await sha256Hex(PNG_BYTES)
    let state = applySuccess(newProject(), { type: 'addCardContent' }, CARD_A)
    state = applySuccess(
      state,
      { type: 'registerAsset', fileName: 'a.png', mediaType: 'image/png', hash },
      ASSET_PNG,
    )

    const result = await serializeCgnlp(
      state,
      options({
        resolveAssetBytes: () => {
          // Overwrite the backing array a couple of microtasks later — after
          // serializeCgnlp has taken its snapshot, while it awaits the async
          // SHA-256 digest. The double queueMicrotask defers past the point
          // where serializeCgnlp resumes and slices its snapshot.
          queueMicrotask(() => queueMicrotask(() => live.fill(0)))
          return live
        },
      }),
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return

    const archive = await readArchive(result.bytes)
    // the stored bytes are the verified snapshot, not the mutated (zeroed) array
    expect(archive.get(`assets/${ASSET_PNG}.png`)).toEqual(PNG_BYTES)
    expect(live).toEqual(new Uint8Array(PNG_BYTES.length)) // the resolver's array really was zeroed

    // Export success therefore implies a clean Stage 3 import (hash + MIME hold)
    const imported = await importCgnlp(result.bytes)
    expect(imported.ok).toBe(true)
    if (!imported.ok) return
    expect(imported.assets.get(asCreatorAssetId(ASSET_PNG))).toEqual(PNG_BYTES)
  })
})

describe('.cgnlp v1 export projectName contract', () => {
  it('does not Export a project whose confirmed projectName is whitespace only', async () => {
    const project = freezeCreatorProject({ ...newProject(), projectName: '   ' })
    const before = JSON.stringify(project)
    const result = await serializeCgnlp(project, options())

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('INVALID_PROJECT')
    expect(result.error.violations?.some((v) => v.code === 'INVALID_PROJECT_NAME')).toBe(true)
    expect(result.project).toBe(project)
    expect(JSON.stringify(project)).toBe(before)
    expect(result.project.updatedAt).toBeNull()
    expect(result.project.revision).toBe(1)
  })

  it('Exports and re-imports a project once its projectName is confirmed non-empty', async () => {
    const first = await serializeCgnlp(newProject(), options({ requestedProjectName: 'Round trip' }))
    expect(first.ok).toBe(true)
    if (!first.ok) return
    // re-save uses the established-projectName path
    const second = await serializeCgnlp(first.project, options())
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.project.projectName).toBe('Round trip')
    expect((await importCgnlp(second.bytes)).ok).toBe(true)
  })
})
