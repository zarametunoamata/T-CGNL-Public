import {
  TextReader,
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipReader,
  ZipWriter,
  type ZipWriterAddDataOptions,
} from '@zip.js/zip.js'
import { describe, expect, it } from 'vitest'
import {
  applyOperation,
  asContentId,
  asInstanceId,
  createInitialTableState,
  inspectTableState,
  type CardContent,
  type TableState,
} from '../../src/core'
import {
  CGNLD_IMPORT_LIMITS,
  importCgnld,
  type CgnldImportErrorCode,
  type CgnldImportOptions,
  type CgnldImportResult,
  type CgnldImportSource,
} from '../../src/import'

interface ArchiveEntryFixture {
  readonly name: string
  readonly content?: string | Uint8Array
  readonly options?: ZipWriterAddDataOptions
}

interface PackageFixture {
  readonly manifest?: unknown
  readonly cards?: unknown
  readonly deck?: unknown
  readonly omit?: readonly ('manifest.json' | 'cards.json' | 'deck.json' | 'assets/')[]
  readonly assetFiles?: readonly ArchiveEntryFixture[]
  readonly extraEntries?: readonly ArchiveEntryFixture[]
  readonly rawJson?: Readonly<
    Partial<Record<'manifest.json' | 'cards.json' | 'deck.json', string | Uint8Array>>
  >
}

const validPngBytes = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0,
  0, 1, 8, 4, 0, 0, 0, 181, 28, 12, 2, 0, 0, 0, 11, 73, 68, 65, 84, 120, 218, 99,
  252, 255, 31, 0, 3, 3, 2, 0, 238, 254, 95, 232, 0, 0, 0, 0, 73, 69, 78, 68, 174,
  66, 96, 130,
])
const validPngSha256 = '592479b960a85cffbda7e706ec931e73f4ef45e6bb3b91a14e838a1e49332292'

const defaultManifest = {
  formatId: 'cgnl-deck',
  formatVersion: 1,
  deckName: 'Stage 5 sample',
  assets: [
    {
      assetId: 'asset-back',
      kind: 'image',
      path: 'assets/back.png',
      mimeType: 'image/png',
      sha256: validPngSha256,
    },
    {
      assetId: 'asset-front',
      kind: 'image',
      path: 'assets/front.png',
      mimeType: 'image/png',
      sha256: validPngSha256,
    },
  ],
}

const defaultCards = {
  cards: [
    {
      contentId: 'content-a',
      name: 'Card A',
      images: ['asset-back', 'asset-front'],
      primaryImageIndex: 1,
    },
    {
      contentId: 'content-b',
      name: 'Card B',
      images: [],
      primaryImageIndex: null,
    },
  ],
}

const defaultDeck = { entries: ['content-a', 'content-b', 'content-b'] }
const defaultAssetFiles: readonly ArchiveEntryFixture[] = [
  { name: 'assets/back.png', content: validPngBytes },
  { name: 'assets/front.png', content: validPngBytes },
]

function json(value: unknown): string {
  return JSON.stringify(value)
}

async function addEntry(
  writer: ZipWriter<Uint8Array<ArrayBuffer>>,
  entry: ArchiveEntryFixture,
): Promise<void> {
  const content = entry.content
  const reader =
    typeof content === 'string'
      ? new TextReader(content)
      : content instanceof Uint8Array
        ? new Uint8ArrayReader(content)
        : undefined
  await writer.add(entry.name, reader, { useWebWorkers: false, ...entry.options })
}

async function createArchive(fixture: PackageFixture = {}): Promise<Uint8Array> {
  const omitted = new Set(fixture.omit ?? [])
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false })

  if (!omitted.has('manifest.json')) {
    await addEntry(writer, {
      name: 'manifest.json',
      content: fixture.rawJson?.['manifest.json'] ?? json(fixture.manifest ?? defaultManifest),
    })
  }
  if (!omitted.has('cards.json')) {
    await addEntry(writer, {
      name: 'cards.json',
      content: fixture.rawJson?.['cards.json'] ?? json(fixture.cards ?? defaultCards),
    })
  }
  if (!omitted.has('deck.json')) {
    await addEntry(writer, {
      name: 'deck.json',
      content: fixture.rawJson?.['deck.json'] ?? json(fixture.deck ?? defaultDeck),
    })
  }
  if (!omitted.has('assets/')) {
    await addEntry(writer, { name: 'assets/', options: { directory: true } })
  }
  for (const entry of fixture.assetFiles ?? defaultAssetFiles) await addEntry(writer, entry)
  for (const entry of fixture.extraEntries ?? []) await addEntry(writer, entry)

  return writer.close()
}

async function listArchiveEntryNames(source: Uint8Array): Promise<readonly string[]> {
  const reader = new ZipReader(new Uint8ArrayReader(source), { useWebWorkers: false })
  try {
    return (await reader.getEntries()).map((entry) => entry.filename)
  } finally {
    await reader.close()
  }
}

async function expectReadableWithBalancedZipRules(source: Uint8Array): Promise<void> {
  const reader = new ZipReader(new Uint8ArrayReader(source), {
    strictness: 'balanced',
    useWebWorkers: false,
  })
  try {
    expect((await reader.getEntries()).length).toBeGreaterThan(0)
  } finally {
    await reader.close()
  }
}

function deterministicOptions(prefix = 'runtime'): CgnldImportOptions {
  let nextId = 0
  return {
    deckPosition: { x: 500, y: 300 },
    cardSize: { width: 126, height: 176 },
    createInstanceId: () => asInstanceId(`${prefix}-${(nextId += 1)}`),
    decodeImage: async () => ({ width: 1, height: 1 }),
  }
}

function defaultOptions(): CgnldImportOptions {
  return {
    deckPosition: { x: 500, y: 300 },
    cardSize: { width: 126, height: 176 },
    decodeImage: async () => ({ width: 1, height: 1 }),
  }
}

function expectAtomicFailure(
  result: CgnldImportResult,
  input: TableState,
  code: CgnldImportErrorCode,
  serializedBefore: string,
): void {
  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.error.code).toBe(code)
  expect(result.state).toBe(input)
  expect(result.events).toEqual([])
  expect(JSON.stringify(input)).toBe(serializedBefore)
}

async function expectArchiveFailure(
  fixture: PackageFixture,
  code: CgnldImportErrorCode,
): Promise<void> {
  const input = createInitialTableState()
  const before = JSON.stringify(input)
  const result = await importCgnld(input, await createArchive(fixture), deterministicOptions())
  expectAtomicFailure(result, input, code, before)
}

function expectDeepFrozen(value: unknown, seen = new Set<object>()): void {
  if (value === null || typeof value !== 'object' || seen.has(value)) return
  seen.add(value)
  expect(Object.isFrozen(value)).toBe(true)
  for (const nested of Object.values(value as Record<string, unknown>)) {
    expectDeepFrozen(nested, seen)
  }
}

function patchCentralDirectoryEntry(
  source: Uint8Array,
  filename: string,
  patch: {
    readonly compressedSize?: number
    readonly uncompressedSize?: number
    readonly compressionMethod?: number
  },
): Uint8Array {
  const output = new Uint8Array(source)
  const view = new DataView(output.buffer, output.byteOffset, output.byteLength)
  const decoder = new TextDecoder()
  let matched = false

  for (let offset = 0; offset <= output.length - 46; offset += 1) {
    if (view.getUint32(offset, true) !== 0x02014b50) continue
    const nameLength = view.getUint16(offset + 28, true)
    const nameStart = offset + 46
    const name = decoder.decode(output.subarray(nameStart, nameStart + nameLength))
    if (name !== filename) continue

    if (patch.compressionMethod !== undefined) {
      view.setUint16(offset + 10, patch.compressionMethod, true)
    }
    if (patch.compressedSize !== undefined) {
      view.setUint32(offset + 20, patch.compressedSize, true)
    }
    if (patch.uncompressedSize !== undefined) {
      view.setUint32(offset + 24, patch.uncompressedSize, true)
    }
    matched = true
    break
  }

  expect(matched, `central directory entry ${filename}`).toBe(true)
  return output
}

function corruptStoredEntryData(source: Uint8Array, filename: string): Uint8Array {
  const output = new Uint8Array(source)
  const view = new DataView(output.buffer, output.byteOffset, output.byteLength)
  const decoder = new TextDecoder()
  let matched = false

  for (let offset = 0; offset <= output.length - 30; offset += 1) {
    if (view.getUint32(offset, true) !== 0x04034b50) continue
    const compressionMethod = view.getUint16(offset + 8, true)
    const nameLength = view.getUint16(offset + 26, true)
    const extraLength = view.getUint16(offset + 28, true)
    const nameStart = offset + 30
    const name = decoder.decode(output.subarray(nameStart, nameStart + nameLength))
    if (name !== filename) continue

    expect(compressionMethod).toBe(0)
    const dataOffset = nameStart + nameLength + extraLength
    output[dataOffset] ^= 0xff
    matched = true
    break
  }

  expect(matched, `stored entry ${filename}`).toBe(true)
  return output
}

function patchLocalDirectoryCompressionMethod(
  source: Uint8Array,
  filename: string,
  compressionMethod: number,
): Uint8Array {
  const output = new Uint8Array(source)
  const view = new DataView(output.buffer, output.byteOffset, output.byteLength)
  const decoder = new TextDecoder()
  let matched = false

  for (let offset = 0; offset <= output.length - 30; offset += 1) {
    if (view.getUint32(offset, true) !== 0x04034b50) continue
    const nameLength = view.getUint16(offset + 26, true)
    const nameStart = offset + 30
    const name = decoder.decode(output.subarray(nameStart, nameStart + nameLength))
    if (name !== filename) continue
    view.setUint16(offset + 8, compressionMethod, true)
    matched = true
    break
  }

  expect(matched, `local directory entry ${filename}`).toBe(true)
  return output
}

function replaceEntryFilename(
  source: Uint8Array,
  originalFilename: string,
  replacementFilename: string,
): Uint8Array {
  const original = new TextEncoder().encode(originalFilename)
  const replacement = new TextEncoder().encode(replacementFilename)
  expect(replacement).toHaveLength(original.length)

  const output = new Uint8Array(source)
  const view = new DataView(output.buffer, output.byteOffset, output.byteLength)
  const decoder = new TextDecoder()
  let localMatched = false
  let centralMatched = false

  for (let offset = 0; offset <= output.length - 30; offset += 1) {
    if (view.getUint32(offset, true) !== 0x04034b50) continue
    const nameLength = view.getUint16(offset + 26, true)
    const nameStart = offset + 30
    const name = decoder.decode(output.subarray(nameStart, nameStart + nameLength))
    if (name !== originalFilename) continue
    output.set(replacement, nameStart)
    localMatched = true
    break
  }

  for (let offset = 0; offset <= output.length - 46; offset += 1) {
    if (view.getUint32(offset, true) !== 0x02014b50) continue
    const nameLength = view.getUint16(offset + 28, true)
    const nameStart = offset + 46
    const name = decoder.decode(output.subarray(nameStart, nameStart + nameLength))
    if (name !== originalFilename) continue
    output.set(replacement, nameStart)
    centralMatched = true
    break
  }

  expect(localMatched).toBe(true)
  expect(centralMatched).toBe(true)
  return output
}

function concatenateBytes(...parts: readonly Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of parts) {
    result.set(part, offset)
    offset += part.length
  }
  return result
}

function registeredState(): TableState {
  const contentId = asContentId('existing-content')
  const instanceId = asInstanceId('existing-instance')
  const content: CardContent = {
    contentId,
    name: 'Existing card',
    notes: [],
  }
  const result = applyOperation(createInitialTableState(), {
    type: 'registerDeck',
    cardContents: [content],
    cardInstances: [{ contentId, instanceId }],
    initialOrder: [instanceId],
    deckPosition: { x: 1, y: 2 },
    cardSize: { width: 100, height: 140 },
  })
  if (!result.ok) throw new Error(result.error.message)
  return result.state
}

describe('.cgnld v1 minimal import', () => {
  it('normalizes A/B/B, issues unique instances, and atomically registers index 0 as top', async () => {
    const input = createInitialTableState()
    const before = JSON.stringify(input)
    const result = await importCgnld(input, await createArchive(), deterministicOptions())

    expect(result.ok).toBe(true)
    if (!result.ok) return
    const order = result.state.deck?.instanceIds ?? []
    expect(order).toEqual([
      asInstanceId('runtime-1'),
      asInstanceId('runtime-2'),
      asInstanceId('runtime-3'),
    ])
    expect(new Set(order)).toHaveLength(3)
    expect(order.map((id) => result.state.cardInstances[id].contentId)).toEqual([
      asContentId('content-a'),
      asContentId('content-b'),
      asContentId('content-b'),
    ])
    expect(result.state.registeredDeckBaseline?.initialInstanceIds).toEqual(order)
    expect(result.state.cardContents['content-a'].imageAssetId).toBe('asset-front')
    expect(result.state.cardContents['content-b'].imageAssetId).toBeUndefined()
    expect(result.model.deckName).toBe('Stage 5 sample')
    expect(result.model.assets.map((asset) => asset.assetId)).toEqual([
      'asset-back',
      'asset-front',
    ])
    expect(result.events).toEqual([{ type: 'deckRegistered', initialOrder: order }])
    expect(inspectTableState(result.state)).toEqual([])
    expect(JSON.stringify(input)).toBe(before)
    expectDeepFrozen(result.state)
    expectDeepFrozen(result.model)
  })

  it('imports an image-less card with null primaryImageIndex', async () => {
    const manifest = { ...defaultManifest, assets: [] }
    const cards = {
      cards: [
        { contentId: 'plain-card', name: 'Plain', images: [], primaryImageIndex: null },
      ],
    }
    const result = await importCgnld(
      createInitialTableState(),
      await createArchive({ manifest, cards, deck: { entries: ['plain-card'] }, assetFiles: [] }),
      deterministicOptions(),
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.state.cardContents['plain-card']).toMatchObject({ name: 'Plain', notes: [] })
    expect(result.state.cardContents['plain-card'].imageAssetId).toBeUndefined()
  })

  it('imports an empty deck without inventing instances', async () => {
    const result = await importCgnld(
      createInitialTableState(),
      await createArchive({ deck: { entries: [] } }),
      deterministicOptions(),
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.state.deck?.instanceIds).toEqual([])
    expect(result.state.cardInstances).toEqual({})
    expect(result.state.registeredDeckBaseline?.initialInstanceIds).toEqual([])
    expect(inspectTableState(result.state)).toEqual([])
  })

  it('imports an asset file without a literal assets/ directory entry', async () => {
    const manifest = {
      ...defaultManifest,
      assets: [
        {
          assetId: 'asset-x',
          kind: 'image',
          path: 'assets/x.png',
          mimeType: 'image/png',
          sha256: validPngSha256,
        },
      ],
    }
    const cards = {
      cards: [
        {
          contentId: 'content-x',
          name: 'Card X',
          images: ['asset-x'],
          primaryImageIndex: 0,
        },
      ],
    }
    const archive = await createArchive({
      manifest,
      cards,
      deck: { entries: ['content-x'] },
      omit: ['assets/'],
      assetFiles: [{ name: 'assets/x.png', content: validPngBytes }],
    })
    expect(await listArchiveEntryNames(archive)).not.toContain('assets/')
    const result = await importCgnld(
      createInitialTableState(),
      archive,
      deterministicOptions(),
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.state.cardContents['content-x'].imageAssetId).toBe('asset-x')
  })

  it('imports a zero-asset package without a literal assets/ directory entry', async () => {
    const archive = await createArchive({
      manifest: { ...defaultManifest, assets: [] },
      cards: { cards: [] },
      deck: { entries: [] },
      omit: ['assets/'],
      assetFiles: [],
    })
    expect(await listArchiveEntryNames(archive)).not.toContain('assets/')
    const result = await importCgnld(
      createInitialTableState(),
      archive,
      deterministicOptions(),
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.model.assets).toEqual([])
    expect(result.state.deck?.instanceIds).toEqual([])
  })

  it('issues different default runtime IDs for the same package imported twice', async () => {
    const archive = await createArchive()
    const first = await importCgnld(createInitialTableState(), archive, defaultOptions())
    const second = await importCgnld(createInitialTableState(), archive, defaultOptions())

    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
    if (!first.ok || !second.ok) return
    expect(first.state.deck?.instanceIds).not.toEqual(second.state.deck?.instanceIds)
    expect(new Set(first.state.deck?.instanceIds)).toHaveLength(3)
    expect(new Set(second.state.deck?.instanceIds)).toHaveLength(3)
  })

  it.each(['Uint8Array', 'ArrayBuffer', 'Blob'] as const)(
    'accepts a browser-compatible %s source',
    async (sourceType) => {
      const bytes = await createArchive()
      const copied = new Uint8Array(bytes)
      let source: CgnldImportSource
      if (sourceType === 'Uint8Array') {
        source = copied
      } else if (sourceType === 'ArrayBuffer') {
        source = copied.buffer
      } else {
        source = new Blob([copied.buffer])
      }
      const result = await importCgnld(
        createInitialTableState(),
        source,
        deterministicOptions(sourceType),
      )
      expect(result.ok).toBe(true)
    },
  )

  it('ignores safe unknown fields and additional package entries', async () => {
    const manifest = { ...defaultManifest, futureField: { enabled: true } }
    const cards = {
      cards: defaultCards.cards.map((card) => ({ ...card, futureCardField: 'ignored' })),
      futureRootField: 1,
    }
    const result = await importCgnld(
      createInitialTableState(),
      await createArchive({
        manifest,
        cards,
        extraEntries: [{ name: 'future/readme.txt', content: 'safe extension' }],
      }),
      deterministicOptions(),
    )
    expect(result.ok).toBe(true)
  })

  it('ignores prototype-named JSON fields without prototype pollution', async () => {
    const pollutionBefore = (Object.prototype as Record<string, unknown>).polluted
    const rawManifest = JSON.stringify(
      Object.fromEntries([
        ['formatId', 'cgnl-deck'],
        ['formatVersion', 1],
        ['deckName', 'Prototype field package'],
        ['assets', []],
        ['__proto__', { polluted: true }],
        ['constructor', { prototype: { polluted: true } }],
      ]),
    )
    const result = await importCgnld(
      createInitialTableState(),
      await createArchive({
        rawJson: { 'manifest.json': rawManifest },
        cards: { cards: [] },
        deck: { entries: [] },
        assetFiles: [],
      }),
      deterministicOptions(),
    )

    expect(result.ok).toBe(true)
    expect((Object.prototype as Record<string, unknown>).polluted).toBe(pollutionBefore)
  })

  it('safely registers prototype-named contentId and assetId values', async () => {
    const reserved = ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf']
    const assets = reserved.map((assetId, index) => ({
      assetId,
      kind: 'image',
      path: `assets/reserved-${index}.png`,
      mimeType: 'image/png',
      sha256: validPngSha256,
    }))
    const cards = {
      cards: reserved.map((contentId, index) => ({
        contentId,
        name: `Reserved ${index}`,
        images: [reserved[index]],
        primaryImageIndex: 0,
      })),
    }
    const assetFiles = assets.map((asset) => ({
      name: asset.path,
      content: validPngBytes,
    }))
    const pollutionBefore = (Object.prototype as Record<string, unknown>).polluted
    const result = await importCgnld(
      createInitialTableState(),
      await createArchive({
        manifest: { ...defaultManifest, assets },
        cards,
        deck: { entries: reserved },
        assetFiles,
      }),
      deterministicOptions('reserved-runtime'),
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    for (const contentId of reserved) {
      expect(Object.hasOwn(result.state.cardContents, contentId)).toBe(true)
      expect(result.state.cardContents[contentId].contentId).toBe(contentId)
    }
    expect((Object.prototype as Record<string, unknown>).polluted).toBe(pollutionBefore)
    expect(inspectTableState(result.state)).toEqual([])
  })
})

describe('.cgnld structure and reference validation', () => {
  it('rejects duplicate contentId values atomically', async () => {
    await expectArchiveFailure(
      { cards: { cards: [defaultCards.cards[0], defaultCards.cards[0]] } },
      'DUPLICATE_CONTENT_ID',
    )
  })

  it('rejects duplicate assetId values atomically', async () => {
    await expectArchiveFailure(
      { manifest: { ...defaultManifest, assets: [defaultManifest.assets[0], defaultManifest.assets[0]] } },
      'DUPLICATE_ASSET_ID',
    )
  })

  it('rejects a broken deck content reference atomically', async () => {
    await expectArchiveFailure({ deck: { entries: ['missing-content'] } }, 'BROKEN_DECK_REFERENCE')
  })

  it('rejects a broken card asset reference atomically', async () => {
    const cards = {
      cards: [
        { contentId: 'broken', name: 'Broken', images: ['missing'], primaryImageIndex: 0 },
      ],
    }
    await expectArchiveFailure({ cards, deck: { entries: ['broken'] } }, 'BROKEN_ASSET_REFERENCE')
  })

  it.each([
    { images: [], primaryImageIndex: 0 },
    { images: ['asset-front'], primaryImageIndex: null },
    { images: ['asset-front'], primaryImageIndex: -1 },
    { images: ['asset-front'], primaryImageIndex: 1 },
    { images: ['asset-front'], primaryImageIndex: 0.5 },
  ])('rejects invalid primaryImageIndex: $primaryImageIndex', async (values) => {
    const cards = {
      cards: [{ contentId: 'invalid-primary', name: 'Invalid', ...values }],
    }
    await expectArchiveFailure(
      { cards, deck: { entries: ['invalid-primary'] } },
      'INVALID_PRIMARY_IMAGE_INDEX',
    )
  })

  it.each(['', '   ', 42, null])('rejects invalid deckName: %s', async (deckName) => {
    await expectArchiveFailure(
      { manifest: { ...defaultManifest, deckName } },
      'INVALID_DECK_NAME',
    )
  })

  it('rejects an invalid card name', async () => {
    const cards = {
      cards: [{ ...defaultCards.cards[0], name: '   ' }],
    }
    await expectArchiveFailure({ cards, deck: { entries: ['content-a'] } }, 'INVALID_CARD_NAME')
  })

  it.each(['manifest.json', 'cards.json', 'deck.json'] as const)(
    'rejects malformed JSON in %s',
    async (entryName) => {
      await expectArchiveFailure(
        { rawJson: { [entryName]: '{not-json' } },
        'MALFORMED_JSON',
      )
    },
  )

  it('rejects non-UTF-8 JSON bytes', async () => {
    await expectArchiveFailure(
      { rawJson: { 'manifest.json': new Uint8Array([0xc3, 0x28]) } },
      'MALFORMED_JSON',
    )
  })

  it.each(['manifest.json', 'cards.json', 'deck.json'] as const)(
    'rejects a missing required entry: %s',
    async (entryName) => {
      await expectArchiveFailure({ omit: [entryName] }, 'MISSING_REQUIRED_ENTRY')
    },
  )

  it('rejects an invalid formatId', async () => {
    await expectArchiveFailure(
      { manifest: { ...defaultManifest, formatId: 'another-format' } },
      'INVALID_FORMAT_ID',
    )
  })

  it.each([0, 2, '1'])('rejects unsupported formatVersion: %s', async (formatVersion) => {
    await expectArchiveFailure(
      { manifest: { ...defaultManifest, formatVersion } },
      'UNSUPPORTED_FORMAT_VERSION',
    )
  })

  it.each(['../image.png', '/image.png', 'C:/image.png', '\\\\server\\image.png', 'assets\\image.png'])(
    'rejects an invalid manifest asset path: %s',
    async (path) => {
      const assets = [{ ...defaultManifest.assets[0], path }]
      await expectArchiveFailure(
        {
          manifest: { ...defaultManifest, assets },
          cards: {
            cards: [
              {
                contentId: 'content-a',
                name: 'A',
                images: ['asset-back'],
                primaryImageIndex: 0,
              },
            ],
          },
          deck: { entries: ['content-a'] },
        },
        'INVALID_ASSET',
      )
    },
  )

  it('rejects a missing asset file', async () => {
    await expectArchiveFailure(
      { assetFiles: [{ name: 'assets/front.png', content: new Uint8Array([1]) }] },
      'MISSING_ASSET_FILE',
    )
  })

  it.each(['abc', 'A'.repeat(64), `${'a'.repeat(63)}g`])(
    'rejects an invalid sha256 format: %s',
    async (sha256) => {
      const assets = [{ ...defaultManifest.assets[0], sha256 }]
      await expectArchiveFailure(
        {
          manifest: { ...defaultManifest, assets },
          cards: {
            cards: [
              {
                contentId: 'content-a',
                name: 'A',
                images: ['asset-back'],
                primaryImageIndex: 0,
              },
            ],
          },
          deck: { entries: ['content-a'] },
        },
        'INVALID_ASSET',
      )
    },
  )

  it.each(['text/plain', 'image/', 'image/png; charset=binary'])(
    'rejects an invalid image mimeType format: %s',
    async (mimeType) => {
      const assets = [{ ...defaultManifest.assets[0], mimeType }]
      await expectArchiveFailure(
        {
          manifest: { ...defaultManifest, assets },
          cards: {
            cards: [
              {
                contentId: 'content-a',
                name: 'A',
                images: ['asset-back'],
                primaryImageIndex: 0,
              },
            ],
          },
          deck: { entries: ['content-a'] },
        },
        'INVALID_ASSET',
      )
    },
  )
})

describe('.cgnld ZIP safety limits', () => {
  it('rejects malformed non-ZIP bytes without throwing', async () => {
    const input = createInitialTableState()
    const before = JSON.stringify(input)
    const result = await importCgnld(
      input,
      new Uint8Array([1, 2, 3, 4]),
      deterministicOptions(),
    )
    expectAtomicFailure(result, input, 'INVALID_ARCHIVE', before)
  })

  it('rejects duplicate filename records in actual ZIP bytes atomically', async () => {
    const source = await createArchive({
      extraEntries: [
        { name: 'duplicate-a.txt', content: 'first' },
        { name: 'duplicate-b.txt', content: 'second' },
      ],
    })
    const archive = replaceEntryFilename(source, 'duplicate-b.txt', 'duplicate-a.txt')
    const input = createInitialTableState()
    const before = JSON.stringify(input)
    const result = await importCgnld(input, archive, deterministicOptions())
    expectAtomicFailure(result, input, 'INVALID_ARCHIVE', before)
  })

  it.each(['appended', 'prepended'] as const)(
    'rejects %s data around actual ZIP bytes atomically',
    async (placement) => {
      const source = await createArchive()
      const marker = new Uint8Array([0xde, 0xad, 0xbe, 0xef])
      const archive =
        placement === 'appended'
          ? concatenateBytes(source, marker)
          : concatenateBytes(marker, source)
      await expectReadableWithBalancedZipRules(archive)
      const input = createInitialTableState()
      const before = JSON.stringify(input)
      const result = await importCgnld(input, archive, deterministicOptions())
      expectAtomicFailure(result, input, 'INVALID_ARCHIVE', before)
    },
  )

  it('rejects a CRC mismatch in actual ZIP bytes atomically', async () => {
    const source = await createArchive({
      extraEntries: [{ name: 'crc.txt', content: 'crc-check', options: { level: 0 } }],
    })
    const archive = corruptStoredEntryData(source, 'crc.txt')
    const input = createInitialTableState()
    const before = JSON.stringify(input)
    const result = await importCgnld(input, archive, deterministicOptions())
    expectAtomicFailure(result, input, 'INVALID_ARCHIVE', before)
  })

  it('rejects a local-header/central-directory mismatch atomically', async () => {
    const source = await createArchive()
    const archive = patchLocalDirectoryCompressionMethod(source, 'cards.json', 0)
    const input = createInitialTableState()
    const before = JSON.stringify(input)
    const result = await importCgnld(input, archive, deterministicOptions())
    expectAtomicFailure(result, input, 'INVALID_ARCHIVE', before)
  })

  it('rejects an oversized Blob before copying or reading it', async () => {
    let arrayBufferCalled = false
    class OversizedBlob extends Blob {
      override get size(): number {
        return CGNLD_IMPORT_LIMITS.maxSourceBytes + 1
      }

      override arrayBuffer(): Promise<ArrayBuffer> {
        arrayBufferCalled = true
        return Promise.reject(new Error('must not read oversized source'))
      }
    }

    const input = createInitialTableState()
    const before = JSON.stringify(input)
    const result = await importCgnld(input, new OversizedBlob(), deterministicOptions())
    expectAtomicFailure(result, input, 'ARCHIVE_LIMIT_EXCEEDED', before)
    expect(arrayBufferCalled).toBe(false)
  })

  it.each(['../escape.txt', '/absolute.txt', 'C:/drive.txt', '\\\\server\\share.txt'])(
    'rejects an unsafe archive entry path: %s',
    async (name) => {
      await expectArchiveFailure(
        { extraEntries: [{ name, content: 'unsafe' }] },
        'UNSAFE_ARCHIVE_PATH',
      )
    },
  )

  it('rejects more than the configured number of entries', async () => {
    const extras = Array.from(
      { length: CGNLD_IMPORT_LIMITS.maxEntries },
      (_, index): ArchiveEntryFixture => ({ name: `extra/${index}.txt`, content: '' }),
    )
    await expectArchiveFailure({ extraEntries: extras }, 'ARCHIVE_LIMIT_EXCEEDED')
  })

  it('rejects a single entry whose declared expanded size exceeds the limit', async () => {
    const archive = await createArchive({
      extraEntries: [{ name: 'large.bin', content: new Uint8Array([1]), options: { level: 0 } }],
    })
    const patched = patchCentralDirectoryEntry(archive, 'large.bin', {
      compressedSize: CGNLD_IMPORT_LIMITS.maxEntryUncompressedBytes + 1,
      uncompressedSize: CGNLD_IMPORT_LIMITS.maxEntryUncompressedBytes + 1,
    })
    const input = createInitialTableState()
    const result = await importCgnld(input, patched, deterministicOptions())
    expectAtomicFailure(result, input, 'ARCHIVE_LIMIT_EXCEEDED', JSON.stringify(input))
  })

  it('rejects a declared total expanded size over the limit before expansion', async () => {
    const names = Array.from({ length: 5 }, (_, index) => `total/${index}.bin`)
    let archive = await createArchive({
      extraEntries: names.map((name) => ({
        name,
        content: new Uint8Array([1]),
        options: { level: 0 },
      })),
    })
    const declaredSize = 14 * 1024 * 1024
    for (const name of names) {
      archive = patchCentralDirectoryEntry(archive, name, {
        compressedSize: declaredSize,
        uncompressedSize: declaredSize,
      })
    }
    const input = createInitialTableState()
    const result = await importCgnld(input, archive, deterministicOptions())
    expectAtomicFailure(result, input, 'ARCHIVE_LIMIT_EXCEEDED', JSON.stringify(input))
  })

  it('rejects an abnormal declared compression ratio before expansion', async () => {
    const source = await createArchive({
      extraEntries: [{ name: 'ratio.bin', content: new Uint8Array([1]), options: { level: 0 } }],
    })
    const archive = patchCentralDirectoryEntry(source, 'ratio.bin', {
      compressedSize: 100,
      uncompressedSize: CGNLD_IMPORT_LIMITS.maxCompressionRatio * 100 + 1,
    })
    const input = createInitialTableState()
    const result = await importCgnld(input, archive, deterministicOptions())
    expectAtomicFailure(result, input, 'ARCHIVE_LIMIT_EXCEEDED', JSON.stringify(input))
  })

  it('rejects an encrypted ZIP entry before reading its content', async () => {
    await expectArchiveFailure(
      {
        extraEntries: [
          {
            name: 'secret.txt',
            content: 'secret',
            options: { password: 'password' },
          },
        ],
      },
      'ENCRYPTED_ARCHIVE',
    )
  })

  it('rejects a declared unsupported compression method', async () => {
    const source = await createArchive({
      extraEntries: [{ name: 'unsupported.bin', content: new Uint8Array([1]) }],
    })
    const archive = patchCentralDirectoryEntry(source, 'unsupported.bin', {
      compressionMethod: 12,
    })
    const input = createInitialTableState()
    const result = await importCgnld(input, archive, deterministicOptions())
    expectAtomicFailure(result, input, 'UNSUPPORTED_ARCHIVE', JSON.stringify(input))
  })

  it('rejects a symbolic-link entry by archive attributes', async () => {
    await expectArchiveFailure(
      {
        extraEntries: [
          {
            name: 'link',
            content: '../target',
            options: { unixMode: 0o120777 },
          },
        ],
      },
      'UNSUPPORTED_ARCHIVE',
    )
  })
})

describe('.cgnld import atomicity', () => {
  it('rejects import into an existing table before parsing and preserves it exactly', async () => {
    const input = registeredState()
    const before = JSON.stringify(input)
    const result = await importCgnld(input, new Uint8Array([1, 2, 3]), deterministicOptions())
    expectAtomicFailure(result, input, 'TABLE_NOT_EMPTY', before)
  })

  it('maps a Core registration rejection and preserves the exact input', async () => {
    const input = createInitialTableState()
    const before = JSON.stringify(input)
    const result = await importCgnld(input, await createArchive(), {
      ...deterministicOptions(),
      cardSize: { width: 0, height: 176 },
    })
    expectAtomicFailure(result, input, 'IMPORT_COMMIT_FAILURE', before)
    if (!result.ok) expect(result.error.coreErrorCode).toBe('INVARIANT_VIOLATION')
  })

  it('rejects a colliding instanceId generator without partial registration', async () => {
    const input = createInitialTableState()
    const before = JSON.stringify(input)
    const result = await importCgnld(input, await createArchive(), {
      ...defaultOptions(),
      createInstanceId: () => asInstanceId('same-id'),
    })
    expectAtomicFailure(result, input, 'INSTANCE_ID_GENERATION_FAILED', before)
  })

  it('does not allow generated instance IDs to equal package content IDs', async () => {
    const input = createInitialTableState()
    const before = JSON.stringify(input)
    const result = await importCgnld(input, await createArchive(), {
      ...defaultOptions(),
      createInstanceId: () => asInstanceId('content-a'),
    })
    expectAtomicFailure(result, input, 'INSTANCE_ID_GENERATION_FAILED', before)
  })

  it('classifies an unexpected internal exception separately from Core commit failure', async () => {
    const input = createInitialTableState()
    const before = JSON.stringify(input)
    const options = Object.defineProperty(defaultOptions(), 'createInstanceId', {
      get(): never {
        throw new Error('unexpected option access failure')
      },
    })
    const result = await importCgnld(input, await createArchive(), options)
    expectAtomicFailure(result, input, 'INTERNAL_IMPORT_ERROR', before)
  })
})
