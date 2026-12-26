import { describe, expect, it } from 'vitest'
import { asFieldId, type CreatorCardLayout, type CreatorTextStyle } from '../../../src/creator'
import {
  computeImageDrawRect,
  planCardRender,
  renderCardToPngBlob,
  type RenderTargetCanvas,
} from '../../../src/ui/creator/renderer'

const FIELD_ID = asFieldId('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')

const STYLE: CreatorTextStyle = {
  fontSize: 24,
  minFontSize: 12,
  fontFamily: 'sans-serif',
  fontWeight: 400,
  color: '#111111',
  horizontalAlign: 'left',
  verticalAlign: 'top',
  wrap: true,
  autoShrink: false,
}

function layout(over: Partial<CreatorCardLayout> = {}): CreatorCardLayout {
  return {
    canvas: { width: 744, height: 1039, backgroundColor: '#ffffff' },
    imageSlot: { bounds: { x: 20, y: 20, width: 700, height: 480 }, fit: 'cover' },
    nameField: { bounds: { x: 20, y: 520, width: 700, height: 80 }, style: STYLE },
    textFields: [
      { fieldId: FIELD_ID, bounds: { x: 20, y: 620, width: 300, height: 40 }, style: STYLE },
    ],
    ...over,
  }
}

interface FakeContext {
  calls: string[]
  font: string
  fillStyle: string
  textAlign: string
  textBaseline: string
}

function fakeContext(onCall?: (name: string) => void): FakeContext & Record<string, unknown> {
  const calls: string[] = []
  const record = (name: string) => {
    calls.push(name)
    onCall?.(name)
  }
  return {
    calls,
    font: '',
    fillStyle: '',
    textAlign: '',
    textBaseline: '',
    save: () => record('save'),
    restore: () => record('restore'),
    clearRect: () => record('clearRect'),
    fillRect: () => record('fillRect'),
    beginPath: () => record('beginPath'),
    rect: () => record('rect'),
    clip: () => record('clip'),
    drawImage: () => record('drawImage'),
    fillText: () => record('fillText'),
    measureText: (text: string) => ({ width: text.length * 8 }),
  }
}

function fakeCanvas(
  context: unknown,
  blob: Blob | null = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
): RenderTargetCanvas {
  return {
    width: 0,
    height: 0,
    getContext: () => context as CanvasRenderingContext2D | null,
    toBlob: (callback: (b: Blob | null) => void) => callback(blob),
  }
}

describe('planCardRender', () => {
  it('draws a no-template Card image across the whole canvas with no overlays', () => {
    const plan = planCardRender({
      cardName: 'Lone Hero',
      fields: { [FIELD_ID]: 'Body text' },
      imageAssetId: 'asset-whole',
      layout: null,
    })
    expect(plan.hasLayout).toBe(false)
    expect(plan.width).toBe(744)
    expect(plan.height).toBe(1039)
    expect(plan.background).toBe('#ffffff')
    expect(plan.ops).toEqual([
      {
        kind: 'image',
        assetId: 'asset-whole',
        bounds: { x: 0, y: 0, width: 744, height: 1039 },
        fit: 'cover',
      },
    ])
  })

  it('produces no ops for a no-template Card with no image, even with a name and Field values', () => {
    const named = planCardRender({
      cardName: 'Lone Hero',
      fields: { [FIELD_ID]: 'Body text' },
      imageAssetId: null,
      layout: null,
    })
    expect(named.hasLayout).toBe(false)
    expect(named.ops).toHaveLength(0)

    const blank = planCardRender({ cardName: '   ', fields: {}, imageAssetId: null, layout: null })
    expect(blank.ops).toHaveLength(0)
  })

  it('emits background only when the Card has a layout but nothing else', () => {
    const plan = planCardRender({
      cardName: '',
      fields: {},
      imageAssetId: null,
      layout: layout({ imageSlot: null, nameField: null, textFields: [] }),
    })
    expect(plan.hasLayout).toBe(true)
    expect(plan.background).toBe('#ffffff')
    expect(plan.ops).toHaveLength(0)
  })

  it('adds an image op only when an imageAssetId is present', () => {
    const withImage = planCardRender({
      cardName: '',
      fields: {},
      imageAssetId: 'asset-1',
      layout: layout({ nameField: null, textFields: [] }),
    })
    expect(withImage.ops).toEqual([
      { kind: 'image', assetId: 'asset-1', bounds: { x: 20, y: 20, width: 700, height: 480 }, fit: 'cover' },
    ])

    const withoutImage = planCardRender({
      cardName: '',
      fields: {},
      imageAssetId: null,
      layout: layout({ nameField: null, textFields: [] }),
    })
    expect(withoutImage.ops).toHaveLength(0)
  })

  it('emits name and non-empty field text ops', () => {
    const plan = planCardRender({
      cardName: 'Goblin',
      fields: { [FIELD_ID]: '3', ignored: '' },
      imageAssetId: null,
      layout: layout({ imageSlot: null }),
    })
    const roles = plan.ops.map((op) => (op.kind === 'text' ? op.role : op.kind))
    expect(roles).toEqual(['name', 'field'])
    expect(plan.ops[1]).toMatchObject({ kind: 'text', role: 'field', text: '3' })
  })

  it('skips a field whose value is blank', () => {
    const plan = planCardRender({
      cardName: '',
      fields: { [FIELD_ID]: '   ' },
      imageAssetId: null,
      layout: layout({ imageSlot: null, nameField: null }),
    })
    expect(plan.ops).toHaveLength(0)
  })

  it('regression — a Template/custom layout still maps background, imageSlot, nameField and textFields', () => {
    const plan = planCardRender({
      cardName: 'Goblin',
      fields: { [FIELD_ID]: '3' },
      imageAssetId: 'asset-9',
      layout: layout(),
    })
    expect(plan).toMatchObject({
      width: 744,
      height: 1039,
      background: '#ffffff',
      hasLayout: true,
    })
    expect(plan.ops).toEqual([
      { kind: 'image', assetId: 'asset-9', bounds: { x: 20, y: 20, width: 700, height: 480 }, fit: 'cover' },
      {
        kind: 'text',
        role: 'name',
        fieldId: null,
        text: 'Goblin',
        bounds: { x: 20, y: 520, width: 700, height: 80 },
        style: STYLE,
      },
      {
        kind: 'text',
        role: 'field',
        fieldId: FIELD_ID,
        text: '3',
        bounds: { x: 20, y: 620, width: 300, height: 40 },
        style: STYLE,
      },
    ])
  })

  it('regression — a transparent custom-layout canvas keeps a null background', () => {
    const plan = planCardRender({
      cardName: '',
      fields: {},
      imageAssetId: null,
      layout: layout({
        canvas: { width: 300, height: 400, backgroundColor: null },
        imageSlot: null,
        nameField: null,
        textFields: [],
      }),
    })
    expect(plan.background).toBeNull()
    expect(plan.width).toBe(300)
    expect(plan.hasLayout).toBe(true)
    expect(plan.ops).toHaveLength(0)
  })
})

describe('computeImageDrawRect', () => {
  const bounds = { x: 0, y: 0, width: 100, height: 100 }

  it('covers the box, overflowing the shorter axis and centering', () => {
    const rect = computeImageDrawRect(bounds, 200, 100, 'cover')
    expect(rect.width).toBe(200)
    expect(rect.height).toBe(100)
    expect(rect.x).toBe(-50)
    expect(rect.y).toBe(0)
  })

  it('contains the box, fitting the longer axis', () => {
    const rect = computeImageDrawRect(bounds, 200, 100, 'contain')
    expect(rect.width).toBe(100)
    expect(rect.height).toBe(50)
    expect(rect.y).toBe(25)
  })
})

describe('renderCardToPngBlob', () => {
  const plan = planCardRender({ cardName: 'Goblin', fields: {}, imageAssetId: null, layout: layout() })

  it('rasterizes and returns an image/png Blob', async () => {
    const context = fakeContext()
    const result = await renderCardToPngBlob({
      plan,
      images: new Map(),
      createCanvas: () => fakeCanvas(context),
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.blob.type).toBe('image/png')
    expect(context.calls).toContain('fillRect')
    expect(context.calls).toContain('fillText')
  })

  it('fails when no 2D context is available', async () => {
    const result = await renderCardToPngBlob({
      plan,
      images: new Map(),
      createCanvas: () => fakeCanvas(null),
    })
    expect(result).toEqual({
      ok: false,
      error: { code: 'RENDER_CONTEXT_UNAVAILABLE', message: expect.any(String) },
    })
  })

  it('reports RENDER_FAILED when drawing throws', async () => {
    const context = fakeContext((name) => {
      if (name === 'fillText') throw new Error('boom')
    })
    const result = await renderCardToPngBlob({
      plan,
      images: new Map(),
      createCanvas: () => fakeCanvas(context),
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('RENDER_FAILED')
  })

  it('reports PNG_EXPORT_FAILED when encoding yields no Blob', async () => {
    const result = await renderCardToPngBlob({
      plan,
      images: new Map(),
      createCanvas: () => fakeCanvas(fakeContext(), null),
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('PNG_EXPORT_FAILED')
  })

  it('non-strict mode still skips a missing image (best-effort preview path)', async () => {
    const withImagePlan = planCardRender({
      cardName: '',
      fields: {},
      imageAssetId: 'asset-x',
      layout: layout({ nameField: null, textFields: [] }),
    })
    const result = await renderCardToPngBlob({
      plan: withImagePlan,
      images: new Map(),
      createCanvas: () => fakeCanvas(fakeContext()),
    })
    expect(result.ok).toBe(true)
  })

  it('strict mode fails when a required image is missing (finished PNG path)', async () => {
    const withImagePlan = planCardRender({
      cardName: '',
      fields: {},
      imageAssetId: 'asset-x',
      layout: layout({ nameField: null, textFields: [] }),
    })
    const result = await renderCardToPngBlob({
      plan: withImagePlan,
      images: new Map(),
      requireAllImages: true,
      createCanvas: () => fakeCanvas(fakeContext()),
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('REQUIRED_IMAGE_UNAVAILABLE')
  })

  it('strict mode succeeds when every required image is present', async () => {
    const withImagePlan = planCardRender({
      cardName: '',
      fields: {},
      imageAssetId: 'asset-x',
      layout: layout({ nameField: null, textFields: [] }),
    })
    const context = fakeContext()
    const result = await renderCardToPngBlob({
      plan: withImagePlan,
      images: new Map<string, CanvasImageSource>([
        ['asset-x', { width: 10, height: 10 } as unknown as CanvasImageSource],
      ]),
      requireAllImages: true,
      createCanvas: () => fakeCanvas(context),
    })
    expect(result.ok).toBe(true)
    expect(context.calls).toContain('drawImage')
  })
})
