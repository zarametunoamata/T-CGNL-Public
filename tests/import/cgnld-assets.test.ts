import { TextReader, Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { asAssetId, asInstanceId, createInitialTableState, inspectTableState } from '../../src/core'
import type { CgnldArchiveContents } from '../../src/import/archive'
import { validateCgnldAssets } from '../../src/import/assets'
import {
  CGNLD_IMAGE_LIMITS,
  commitPreparedCgnldImport,
  importCgnld,
  prepareCgnldImport,
  readCgnldImageDimensions,
  sniffCgnldImageMimeType,
  type CgnldImageDecoder,
  type CgnldImportOptions,
  type NormalizedCgnldAsset,
  type PreparedCgnldImport,
} from '../../src/import'

const validPngBytes = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0,
  0, 1, 8, 4, 0, 0, 0, 181, 28, 12, 2, 0, 0, 0, 11, 73, 68, 65, 84, 120, 218, 99,
  252, 255, 31, 0, 3, 3, 2, 0, 238, 254, 95, 232, 0, 0, 0, 0, 73, 69, 78, 68, 174,
  66, 96, 130,
])
const validJpegBytes = Uint8Array.from(
  atob(
    '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAADAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDgqKKK/o0/Aj//2Q==',
  ),
  (character) => character.charCodeAt(0),
)

interface AssetFixture {
  readonly assetId: string
  readonly path: string
  readonly mimeType: string
  readonly bytes: Uint8Array
  readonly sha256?: string
}

interface CardFixture {
  readonly contentId: string
  readonly name: string
  readonly images: readonly string[]
  readonly primaryImageIndex: number | null
}

interface PackageFixture {
  readonly assets?: readonly AssetFixture[]
  readonly cards?: readonly CardFixture[]
  readonly entries?: readonly string[]
  readonly omitAssetPaths?: readonly string[]
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer)
  return [...new Uint8Array(digest)]
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('')
}

function pngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24)
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82])
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width, false)
  view.setUint32(20, height, false)
  return bytes
}

function jpegHeader(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >>> 8) & 0xff, height & 0xff,
    (width >>> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9,
  ])
}

function copyWithByte(bytes: Uint8Array, index: number, value: number): Uint8Array {
  const copy = bytes.slice()
  copy[index] = value
  return copy
}

function jpegSofSegment(marker = 0xc0, width = 2, height = 3): readonly number[] {
  return [
    0xff, marker, 0x00, 0x0b, 0x08,
    (height >>> 8) & 0xff, height & 0xff,
    (width >>> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
  ]
}

function jpegWithSegments(...segments: readonly (readonly number[])[]): Uint8Array {
  return new Uint8Array([0xff, 0xd8, ...segments.flat(), 0xff, 0xd9])
}

async function createArchive(fixture: PackageFixture = {}): Promise<Uint8Array> {
  const assets = fixture.assets ?? [
    {
      assetId: 'asset-primary',
      path: 'assets/primary.png',
      mimeType: 'image/png',
      bytes: validPngBytes,
    },
  ]
  const cards = fixture.cards ?? [
    {
      contentId: 'content-a',
      name: 'Card A',
      images: assets.length > 0 ? [assets[0].assetId] : [],
      primaryImageIndex: assets.length > 0 ? 0 : null,
    },
  ]
  const entries = fixture.entries ?? cards.map((card) => card.contentId)
  const manifestAssets = await Promise.all(
    assets.map(async (asset) => ({
      assetId: asset.assetId,
      kind: 'image',
      path: asset.path,
      mimeType: asset.mimeType,
      sha256: asset.sha256 ?? (await sha256(asset.bytes)),
    })),
  )
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false })
  await writer.add(
    'manifest.json',
    new TextReader(
      JSON.stringify({
        formatId: 'cgnl-deck',
        formatVersion: 1,
        deckName: 'Stage 6 fixture',
        assets: manifestAssets,
      }),
    ),
    { useWebWorkers: false },
  )
  await writer.add('cards.json', new TextReader(JSON.stringify({ cards })), {
    useWebWorkers: false,
  })
  await writer.add('deck.json', new TextReader(JSON.stringify({ entries })), {
    useWebWorkers: false,
  })
  const omitted = new Set(fixture.omitAssetPaths ?? [])
  for (const asset of assets) {
    if (!omitted.has(asset.path)) {
      await writer.add(asset.path, new Uint8ArrayReader(asset.bytes), { useWebWorkers: false })
    }
  }
  return writer.close()
}

function options(decodeImage?: CgnldImageDecoder): CgnldImportOptions {
  let nextId = 0
  return {
    deckPosition: { x: 100, y: 200 },
    cardSize: { width: 126, height: 176 },
    createInstanceId: () => asInstanceId(`stage6-${(nextId += 1)}`),
    decodeImage:
      decodeImage ??
      (async (bytes, mimeType) => {
        const dimensions = readCgnldImageDimensions(bytes, mimeType)
        if (!dimensions) throw new Error('fixture cannot decode')
        return dimensions
      }),
  }
}

function expectPreparationAtomic(
  state: ReturnType<typeof createInitialTableState>,
  before: string,
  events: readonly unknown[],
): void {
  expect(events).toEqual([])
  expect(JSON.stringify(state)).toBe(before)
  expect(state.deck).toBeNull()
  expect(state.registeredDeckBaseline).toBeNull()
  expect(state.removedInstanceIds).toEqual([])
  expect(Object.keys(state.cardContents)).toEqual([])
  expect(Object.keys(state.cardInstances)).toEqual([])
  expect(Object.keys(state.boardCards)).toEqual([])
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Stage 6 image header parser boundaries', () => {
  it.each([
    ['invalid IHDR type', copyWithByte(pngHeader(1, 1), 15, 0x53), 'ASSET_DECODE_FAILED'],
    ['invalid IHDR length', copyWithByte(pngHeader(1, 1), 11, 12), 'ASSET_DECODE_FAILED'],
    ['zero width', pngHeader(0, 1), 'ASSET_DECODE_FAILED'],
    ['zero height', pngHeader(1, 0), 'ASSET_DECODE_FAILED'],
    ['extreme uint32 dimensions', pngHeader(0xffffffff, 0xffffffff), 'ASSET_DIMENSIONS_EXCEEDED'],
    ['truncated header', pngHeader(1, 1).slice(0, 23), 'ASSET_DECODE_FAILED'],
  ] as const)(
    'rejects malformed PNG metadata without decoding: %s',
    async (_name, bytes, expectedWarning) => {
      const decodeImage = vi.fn(async () => ({ width: 1, height: 1 }))
      const input = createInitialTableState()
      const before = JSON.stringify(input)

      expect(() => readCgnldImageDimensions(bytes, 'image/png')).not.toThrow()
      const result = await prepareCgnldImport(
        input,
        await createArchive({
          assets: [
            { assetId: 'malformed-png', path: 'assets/x.png', mimeType: 'image/png', bytes },
          ],
        }),
        options(decodeImage),
      )

      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.warnings.map((warning) => warning.code)).toEqual([expectedWarning])
      expect(Object.keys(result.runtimeAssets)).toEqual([])
      expect(decodeImage).not.toHaveBeenCalled()
      expectPreparationAtomic(result.state, before, result.events)
    },
  )

  it.each([
    [
      'APPn segment',
      jpegWithSegments([0xff, 0xe1, 0x00, 0x04, 0xaa, 0xbb], jpegSofSegment()),
    ],
    [
      'COM segment',
      jpegWithSegments([0xff, 0xfe, 0x00, 0x04, 0xaa, 0xbb], jpegSofSegment()),
    ],
    [
      'fill bytes',
      jpegWithSegments([0xff, 0xff, ...jpegSofSegment().slice(1)]),
    ],
    [
      'restart marker',
      jpegWithSegments([0xff, 0xd0], jpegSofSegment()),
    ],
    [
      'progressive SOF2',
      jpegWithSegments(jpegSofSegment(0xc2)),
    ],
  ] as const)('reads JPEG dimensions after %s', (_name, bytes) => {
    expect(() => readCgnldImageDimensions(bytes, 'image/jpeg')).not.toThrow()
    expect(readCgnldImageDimensions(bytes, 'image/jpeg')).toEqual({ width: 2, height: 3 })
  })

  it.each([
    ['SOS before SOF', jpegWithSegments([0xff, 0xda, 0x00, 0x02])],
    ['truncated segment', jpegWithSegments([0xff, 0xe1, 0x00, 0x06, 0xaa])],
    ['segment length below two', jpegWithSegments([0xff, 0xe1, 0x00, 0x01])],
    ['extreme segment length', jpegWithSegments([0xff, 0xe1, 0xff, 0xff])],
  ] as const)(
    'rejects malformed JPEG metadata without decoding: %s',
    async (_name, bytes) => {
      const decodeImage = vi.fn(async () => ({ width: 2, height: 3 }))
      const input = createInitialTableState()
      const before = JSON.stringify(input)

      expect(() => readCgnldImageDimensions(bytes, 'image/jpeg')).not.toThrow()
      expect(readCgnldImageDimensions(bytes, 'image/jpeg')).toBeUndefined()
      const result = await prepareCgnldImport(
        input,
        await createArchive({
          assets: [
            { assetId: 'malformed-jpeg', path: 'assets/x.jpg', mimeType: 'image/jpeg', bytes },
          ],
        }),
        options(decodeImage),
      )

      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.warnings.map((warning) => warning.code)).toEqual(['ASSET_DECODE_FAILED'])
      expect(Object.keys(result.runtimeAssets)).toEqual([])
      expect(decodeImage).not.toHaveBeenCalled()
      expectPreparationAtomic(result.state, before, result.events)
    },
  )
})

describe('Stage 6 Asset validation pipeline', () => {
  it('accepts a matching, decodable PNG as one runtime Asset with no warning', async () => {
    const input = createInitialTableState()
    const before = JSON.stringify(input)
    const result = await prepareCgnldImport(input, await createArchive(), options())

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.state).toBe(input)
    expect(result.warnings).toEqual([])
    expect(Object.keys(result.runtimeAssets)).toEqual(['asset-primary'])
    expect(result.runtimeAssets['asset-primary']).toMatchObject({
      assetId: 'asset-primary',
      mimeType: 'image/png',
      width: 1,
      height: 1,
    })
    expect(result.runtimeAssets['asset-primary'].bytes).toBeInstanceOf(Uint8Array)
    expectPreparationAtomic(result.state, before, result.events)
  })

  it('accepts matching JPEG bytes when the browser decoder succeeds', async () => {
    const bytes = validJpegBytes
    expect(readCgnldImageDimensions(bytes, 'image/jpeg')).toEqual({ width: 2, height: 3 })
    const result = await prepareCgnldImport(
      createInitialTableState(),
      await createArchive({
        assets: [
          { assetId: 'jpeg', path: 'assets/card.jpg', mimeType: 'image/jpeg', bytes },
        ],
      }),
      options(),
    )

    expect(sniffCgnldImageMimeType(bytes)).toBe('image/jpeg')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.warnings).toEqual([])
    expect(result.runtimeAssets.jpeg).toMatchObject({
      mimeType: 'image/jpeg',
      width: 2,
      height: 3,
    })
  })

  it('uses createImageBitmap for the default browser decoder and closes the bitmap', async () => {
    const close = vi.fn()
    const createImageBitmap = vi.fn(async () => ({ width: 1, height: 1, close }))
    vi.stubGlobal('createImageBitmap', createImageBitmap)
    let nextId = 0
    const result = await prepareCgnldImport(
      createInitialTableState(),
      await createArchive(),
      {
        deckPosition: { x: 100, y: 200 },
        cardSize: { width: 126, height: 176 },
        createInstanceId: () => asInstanceId(`browser-${(nextId += 1)}`),
      },
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.warnings).toEqual([])
    expect(createImageBitmap).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  })

  it('returns a hash mismatch warning, discards bytes, and leaves Core unchanged', async () => {
    const input = createInitialTableState()
    const before = JSON.stringify(input)
    const result = await prepareCgnldImport(
      input,
      await createArchive({
        assets: [
          {
            assetId: 'bad-hash',
            path: 'assets/card.png',
            mimeType: 'image/png',
            bytes: validPngBytes,
            sha256: '0'.repeat(64),
          },
        ],
      }),
      options(),
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.warnings.map((item) => item.code)).toEqual(['ASSET_HASH_MISMATCH'])
    expect(Object.keys(result.runtimeAssets)).toEqual([])
    expectPreparationAtomic(result.state, before, result.events)
  })

  it('rejects declared PNG with JPEG bytes as a recoverable MIME warning', async () => {
    const bytes = jpegHeader(640, 890)
    const result = await prepareCgnldImport(
      createInitialTableState(),
      await createArchive({
        assets: [{ assetId: 'mismatch', path: 'assets/x.png', mimeType: 'image/png', bytes }],
      }),
      options(),
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.warnings).toContainEqual(
      expect.objectContaining({
        code: 'ASSET_MIME_MISMATCH',
        declaredMimeType: 'image/png',
        detectedMimeType: 'image/jpeg',
      }),
    )
    expect(Object.keys(result.runtimeAssets)).toEqual([])
  })

  it.each([
    { mimeType: 'image/webp', bytes: new Uint8Array([0x52, 0x49, 0x46, 0x46]) },
    { mimeType: 'image/png', bytes: new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39]) },
  ])('marks unsupported declared or detected formats unusable', async ({ mimeType, bytes }) => {
    const result = await prepareCgnldImport(
      createInitialTableState(),
      await createArchive({
        assets: [{ assetId: 'unsupported', path: 'assets/x.bin', mimeType, bytes }],
      }),
      options(),
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.warnings.map((item) => item.code)).toContain(
      'ASSET_UNSUPPORTED_IMAGE_FORMAT',
    )
    expect(Object.keys(result.runtimeAssets)).toEqual([])
  })

  it('turns browser decode failure into a recoverable warning and name fallback data', async () => {
    const decode = vi.fn<CgnldImageDecoder>(async () => {
      throw new Error('broken image')
    })
    const result = await prepareCgnldImport(
      createInitialTableState(),
      await createArchive(),
      options(decode),
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.warnings.map((item) => item.code)).toEqual(['ASSET_DECODE_FAILED'])
    expect(Object.keys(result.runtimeAssets)).toEqual([])
    expect(result.model.cardContents[0]).toMatchObject({ name: 'Card A' })
  })

  it('classifies a supported signature without valid dimensions as decode failure', async () => {
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    const decode = vi.fn<CgnldImageDecoder>()
    const result = await prepareCgnldImport(
      createInitialTableState(),
      await createArchive({
        assets: [{ assetId: 'truncated', path: 'assets/x.png', mimeType: 'image/png', bytes }],
      }),
      options(decode),
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.warnings.map((item) => item.code)).toEqual(['ASSET_DECODE_FAILED'])
    expect(decode).not.toHaveBeenCalled()
  })

  it.each([
    [1890, 2640],
    [2640, 1890],
    [1800, 2500],
  ])('accepts dimensions %d x %d within orientation-independent limits', async (width, height) => {
    const bytes = pngHeader(width, height)
    const result = await prepareCgnldImport(
      createInitialTableState(),
      await createArchive({
        assets: [{ assetId: 'boundary', path: 'assets/x.png', mimeType: 'image/png', bytes }],
      }),
      options(),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.warnings).toEqual([])
    expect(result.runtimeAssets.boundary).toMatchObject({ width, height })
  })

  it.each([
    [1891, 2640],
    [1890, 2641],
    [2000, 2500],
    [2640, 1891],
    [2641, 1890],
  ])('rejects dimensions %d x %d before browser decode', async (width, height) => {
    const bytes = pngHeader(width, height)
    const decode = vi.fn<CgnldImageDecoder>()
    const result = await prepareCgnldImport(
      createInitialTableState(),
      await createArchive({
        assets: [{ assetId: 'large', path: 'assets/x.png', mimeType: 'image/png', bytes }],
      }),
      options(decode),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.warnings).toContainEqual(
      expect.objectContaining({ code: 'ASSET_DIMENSIONS_EXCEEDED', width, height }),
    )
    expect(decode).not.toHaveBeenCalled()
    expect(Object.keys(result.runtimeAssets)).toEqual([])
  })

  it('keeps image-less cards valid without decoding or creating runtime Assets', async () => {
    const decode = vi.fn<CgnldImageDecoder>()
    const result = await prepareCgnldImport(
      createInitialTableState(),
      await createArchive({ assets: [], cards: undefined }),
      options(decode),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.warnings).toEqual([])
    expect(Object.keys(result.runtimeAssets)).toEqual([])
    expect(decode).not.toHaveBeenCalled()
  })

  it('retains shared Asset bytes once for multiple CardContents', async () => {
    const cards = [
      { contentId: 'a', name: 'A', images: ['shared'], primaryImageIndex: 0 },
      { contentId: 'b', name: 'B', images: ['shared'], primaryImageIndex: 0 },
    ]
    const result = await prepareCgnldImport(
      createInitialTableState(),
      await createArchive({
        assets: [
          { assetId: 'shared', path: 'assets/shared.png', mimeType: 'image/png', bytes: validPngBytes },
        ],
        cards,
      }),
      options(),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(Object.keys(result.runtimeAssets)).toEqual(['shared'])
    expect(result.model.cardContents.map((content) => content.imageAssetId)).toEqual([
      'shared',
      'shared',
    ])
  })

  it('keeps non-primary Assets out of CardContent primary-image selection', async () => {
    const result = await prepareCgnldImport(
      createInitialTableState(),
      await createArchive({
        assets: [
          { assetId: 'primary', path: 'assets/a.png', mimeType: 'image/png', bytes: validPngBytes },
          { assetId: 'secondary', path: 'assets/b.png', mimeType: 'image/png', bytes: validPngBytes },
        ],
        cards: [
          {
            contentId: 'card',
            name: 'Card',
            images: ['primary', 'secondary'],
            primaryImageIndex: 0,
          },
        ],
      }),
      options(),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.model.cardContents[0].imageAssetId).toBe('primary')
    expect(Object.keys(result.runtimeAssets)).toEqual(['primary', 'secondary'])
  })

  it('collects warnings across Assets instead of stopping at the first recoverable issue', async () => {
    const result = await prepareCgnldImport(
      createInitialTableState(),
      await createArchive({
        assets: [
          {
            assetId: 'hash',
            path: 'assets/a.png',
            mimeType: 'image/png',
            bytes: validPngBytes,
            sha256: '0'.repeat(64),
          },
          {
            assetId: 'format',
            path: 'assets/b.webp',
            mimeType: 'image/webp',
            bytes: new Uint8Array([1, 2, 3]),
          },
        ],
        cards: [],
        entries: [],
      }),
      options(),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(new Set(result.warnings.map((item) => item.assetId))).toEqual(
      new Set(['hash', 'format']),
    )
    expect(result.warnings.map((item) => item.code)).toContain('ASSET_HASH_MISMATCH')
    expect(result.warnings.map((item) => item.code)).toContain(
      'ASSET_UNSUPPORTED_IMAGE_FORMAT',
    )
  })

  it('stores prototype-named runtime Asset IDs as safe own properties', async () => {
    const result = await prepareCgnldImport(
      createInitialTableState(),
      await createArchive({
        assets: [
          { assetId: '__proto__', path: 'assets/x.png', mimeType: 'image/png', bytes: validPngBytes },
        ],
      }),
      options(),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(Object.getPrototypeOf(result.runtimeAssets)).toBeNull()
    expect(Object.hasOwn(result.runtimeAssets, '__proto__')).toBe(true)
    expect(result.runtimeAssets.__proto__.assetId).toBe('__proto__')
  })

  it('keeps verified runtime bytes independent from archive and decoder references', async () => {
    const original = validPngBytes.slice()
    const archiveBytes = original.slice()
    let decoderBytes: Uint8Array | undefined
    const asset: NormalizedCgnldAsset = Object.freeze({
      assetId: asAssetId('defensive-copy'),
      kind: 'image',
      path: 'assets/copy.png',
      mimeType: 'image/png',
      sha256: await sha256(original),
    })
    const archive: CgnldArchiveContents = Object.freeze({
      jsonBytes: new Map(),
      files: new Map(),
      fileBytes: new Map([[asset.path, archiveBytes]]),
    })

    const result = await validateCgnldAssets([asset], archive, async (bytes, mimeType) => {
      decoderBytes = bytes
      const dimensions = readCgnldImageDimensions(bytes, mimeType)
      if (!dimensions) throw new Error('fixture cannot decode')
      bytes.fill(0)
      return dimensions
    })
    const runtimeBytes = result.runtimeAssets['defensive-copy'].bytes

    expect(result.warnings).toEqual([])
    expect(runtimeBytes).not.toBe(archiveBytes)
    expect(runtimeBytes).not.toBe(decoderBytes)
    archiveBytes.fill(0)
    decoderBytes?.fill(0)
    expect(runtimeBytes).toEqual(original)
  })
})

describe('Stage 6 prepare / candidate / commit boundary', () => {
  it('does not change Core until an authentic warning candidate is explicitly committed', async () => {
    const input = createInitialTableState()
    const before = JSON.stringify(input)
    const prepared = await prepareCgnldImport(
      input,
      await createArchive({
        assets: [
          {
            assetId: 'warning',
            path: 'assets/x.png',
            mimeType: 'image/png',
            bytes: validPngBytes,
            sha256: 'f'.repeat(64),
          },
        ],
      }),
      options(),
    )
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return
    expectPreparationAtomic(prepared.state, before, prepared.events)
    expect(Object.isFrozen(prepared.candidate)).toBe(true)
    expect(Object.isFrozen(prepared.warnings)).toBe(true)

    const committed = commitPreparedCgnldImport(input, prepared.candidate)
    expect(committed.ok).toBe(true)
    if (!committed.ok) return
    expect(committed.state).not.toBe(input)
    expect(committed.events).toHaveLength(1)
    expect(inspectTableState(committed.state)).toEqual([])
    expect(committed.state.cardContents['content-a'].name).toBe('Card A')
  })

  it('consumes a prepared candidate after its first successful commit', async () => {
    const input = createInitialTableState()
    const before = JSON.stringify(input)
    const prepared = await prepareCgnldImport(input, await createArchive(), options())
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return

    const first = commitPreparedCgnldImport(input, prepared.candidate)
    expect(first.ok).toBe(true)

    const second = commitPreparedCgnldImport(input, prepared.candidate)
    expect(second.ok).toBe(false)
    if (second.ok) return
    expect(second.error.code).toBe('INVALID_PREPARED_IMPORT')
    expect(second.state).toBe(input)
    expect(second.events).toEqual([])
    expect(JSON.stringify(input)).toBe(before)
  })

  it('does not consume a prepared candidate when Core rejects the commit', async () => {
    const input = createInitialTableState()
    const before = JSON.stringify(input)
    const invalidOptions = {
      ...options(),
      cardSize: { width: 0, height: 176 },
    }
    const prepared = await prepareCgnldImport(input, await createArchive(), invalidOptions)
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = commitPreparedCgnldImport(input, prepared.candidate)
      expect(result.ok).toBe(false)
      if (result.ok) continue
      expect(result.error.code).toBe('IMPORT_COMMIT_FAILURE')
      expect(result.state).toBe(input)
      expect(result.events).toEqual([])
      expect(JSON.stringify(input)).toBe(before)
    }
  })

  it('keeps the legacy convenience API atomic and uncommitted when warnings need confirmation', async () => {
    const input = createInitialTableState()
    const before = JSON.stringify(input)
    const result = await importCgnld(
      input,
      await createArchive({
        assets: [
          {
            assetId: 'warning',
            path: 'assets/x.png',
            mimeType: 'image/png',
            bytes: validPngBytes,
            sha256: 'f'.repeat(64),
          },
        ],
      }),
      options(),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('IMPORT_REQUIRES_CONFIRMATION')
    expect(result.state).toBe(input)
    expectPreparationAtomic(input, before, result.events)
  })

  it('preserves warning-free importCgnld auto-commit compatibility', async () => {
    const result = await importCgnld(
      createInitialTableState(),
      await createArchive(),
      options(),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.events.map((event) => event.type)).toEqual(['deckRegistered'])
    expect(inspectTableState(result.state)).toEqual([])
  })

  it('rejects forged and state-mismatched candidates without Core mutation or Events', async () => {
    const input = createInitialTableState()
    const prepared = await prepareCgnldImport(input, await createArchive(), options())
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return

    const forged = Object.freeze({
      model: prepared.model,
      warnings: prepared.warnings,
      runtimeAssets: prepared.runtimeAssets,
    }) as PreparedCgnldImport
    for (const [state, candidate] of [
      [input, forged],
      [createInitialTableState(), prepared.candidate],
    ] as const) {
      const before = JSON.stringify(state)
      const result = commitPreparedCgnldImport(state, candidate)
      expect(result.ok).toBe(false)
      if (result.ok) continue
      expect(result.error.code).toBe('INVALID_PREPARED_IMPORT')
      expect(result.state).toBe(state)
      expect(result.events).toEqual([])
      expect(JSON.stringify(state)).toBe(before)
    }
  })

  it('keeps missing referenced Asset files as Stage 5 hard failures', async () => {
    const input = createInitialTableState()
    const before = JSON.stringify(input)
    const result = await prepareCgnldImport(
      input,
      await createArchive({ omitAssetPaths: ['assets/primary.png'] }),
      options(),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('MISSING_ASSET_FILE')
    expect(result.state).toBe(input)
    expectPreparationAtomic(input, before, result.events)
  })

  it('never puts verified bytes into committed Core State', async () => {
    const input = createInitialTableState()
    const prepared = await prepareCgnldImport(input, await createArchive(), options())
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return
    const committed = commitPreparedCgnldImport(input, prepared.candidate)
    expect(committed.ok).toBe(true)
    if (!committed.ok) return
    expect(JSON.stringify(committed.state)).not.toContain('"bytes"')
    expect(committed.state.cardContents['content-a'].imageAssetId).toBe('asset-primary')
  })

  it('exposes the configured temporary dimension limits', () => {
    expect(CGNLD_IMAGE_LIMITS).toEqual({
      maxLongSidePixels: 2640,
      maxShortSidePixels: 1890,
    })
  })
})
