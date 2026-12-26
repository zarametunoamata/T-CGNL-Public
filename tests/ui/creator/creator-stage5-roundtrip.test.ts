import { describe, expect, it } from 'vitest'
import type {
  CardContentId,
  CreatorRuntime,
  FieldId,
  TemplateId,
} from '../../../src/creator'
import {
  addSessionTemplate,
  applySessionOperation,
  confirmSessionProjectName,
  createCreatorSession,
  importSession,
  registerSessionImageAsset,
  saveSession,
  setSessionCardFieldValue,
  setSessionCardName,
  setSessionCardTemplate,
  type CreatorSession,
} from '../../../src/ui/creator/creatorSession'
import { planCardRender, renderCardToPngBlob, resolveCardLayout } from '../../../src/ui/creator/renderer'
import { pngBytes as validPngBytes } from './imageFixtures'

const IDS = {
  project: '50000000-0000-4000-8000-000000000001',
  template: '50000000-0000-4000-8000-000000000002',
  field: '50000000-0000-4000-8000-000000000003',
  card: '50000000-0000-4000-8000-000000000004',
  asset: '50000000-0000-4000-8000-000000000005',
}
const NOW = new Date('2026-09-04T09:00:00.000Z')

function runtime(...ids: string[]): Partial<CreatorRuntime> {
  let index = 0
  return {
    createUuid: () => {
      const id = ids[index]
      index += 1
      if (!id) throw new Error('UUID queue exhausted')
      return id
    },
    now: () => NOW,
  }
}

function pngBytes(): Uint8Array {
  return validPngBytes(320, 240, Array.from({ length: 40 }, (_, i) => (i * 7) % 256))
}

function step(result: { ok: boolean; session: CreatorSession }): CreatorSession {
  if (!result.ok) throw new Error('session edit failed')
  return result.session
}

const cardId = IDS.card as CardContentId
const templateId = IDS.template as TemplateId
const fieldId = IDS.field as FieldId

async function buildSession(): Promise<CreatorSession> {
  let session = createCreatorSession(runtime(IDS.project))
  session = step(
    addSessionTemplate(
      session,
      {
        name: 'Standard Card',
        canvas: { width: 744, height: 1039, backgroundColor: '#ffffff' },
        imageSlot: { bounds: { x: 40, y: 40, width: 664, height: 520 }, fit: 'cover' },
        nameField: {
          bounds: { x: 40, y: 580, width: 664, height: 80 },
          style: {
            fontSize: 40,
            minFontSize: 16,
            fontFamily: 'sans-serif',
            fontWeight: 700,
            color: '#111111',
            horizontalAlign: 'center',
            verticalAlign: 'middle',
            wrap: true,
            autoShrink: true,
          },
        },
        textFields: [
          {
            name: 'Cost',
            bounds: { x: 40, y: 680, width: 200, height: 48 },
            style: {
              fontSize: 28,
              minFontSize: 12,
              fontFamily: 'sans-serif',
              fontWeight: 400,
              color: '#000000',
              horizontalAlign: 'left',
              verticalAlign: 'top',
              wrap: false,
              autoShrink: true,
            },
          },
        ],
      },
      runtime(IDS.template, IDS.field),
    ),
  )
  session = step(applySessionOperation(session, { type: 'addCardContent' }, runtime(IDS.card)))
  session = step(setSessionCardName(session, cardId, 'Goblin Raider'))
  session = step(setSessionCardTemplate(session, cardId, templateId))
  session = step(setSessionCardFieldValue(session, cardId, fieldId, '3'))
  session = step(
    await registerSessionImageAsset(
      session,
      cardId,
      new File([pngBytes().slice().buffer], 'goblin.png'),
      runtime(IDS.asset),
    ),
  )
  session = step(confirmSessionProjectName(session, 'Stage 5 Deck'))
  return session
}

describe('Stage 5 .cgnlp round-trip', () => {
  it('restores Asset, Template, Card template/fields/image and re-renders', async () => {
    const source = pngBytes()
    const session = await buildSession()

    const saved = await saveSession(session, { now: () => NOW })
    expect(saved.ok).toBe(true)
    if (!saved.ok) return

    const imported = await importSession(createCreatorSession(runtime(IDS.project)), new Blob([saved.bytes.slice().buffer]))
    expect(imported.ok).toBe(true)
    if (!imported.ok) return

    const project = imported.session.project
    const template = project.templates[IDS.template]
    expect(template.name).toBe('Standard Card')
    expect(template.canvas.width).toBe(744)
    expect(template.textFields.map((f) => f.fieldId)).toEqual([IDS.field])

    const card = project.cardContents[IDS.card]
    expect(card.name).toBe('Goblin Raider')
    expect(card.useTemplate).toBe(true)
    expect(card.templateId).toBe(IDS.template)
    expect(card.fields[IDS.field]).toBe('3')
    expect(card.imageAssetId).toBe(IDS.asset)

    expect(project.assets[IDS.asset].hash).toBe(session.project.assets[IDS.asset].hash)
    const restoredBytes = imported.session.assets.get(IDS.asset)
    expect(restoredBytes && [...restoredBytes]).toEqual([...source])
    expect(imported.session.dirty).toBe(false)

    const layout = resolveCardLayout(project, card)
    const plan = planCardRender({
      cardName: card.name,
      fields: card.fields,
      imageAssetId: card.imageAssetId,
      layout,
    })
    const roles = plan.ops.map((op) => (op.kind === 'text' ? op.role : op.kind))
    expect(roles).toEqual(['image', 'name', 'field'])

    // Provide a decoded CanvasImageSource for the imported Asset so the image op
    // is actually drawn, not skipped, and run the renderer in strict mode.
    const drawn: string[] = []
    const context = makeContext(drawn)
    const fakeImage = { width: 64, height: 64 } as unknown as CanvasImageSource
    const render = await renderCardToPngBlob({
      plan,
      images: new Map<string, CanvasImageSource>([[IDS.asset, fakeImage]]),
      requireAllImages: true,
      createCanvas: () => ({
        width: 0,
        height: 0,
        getContext: () => context,
        toBlob: (cb: (b: Blob | null) => void) => cb(new Blob([new Uint8Array([1])], { type: 'image/png' })),
      }),
    })
    expect(render.ok).toBe(true)
    if (!render.ok) return
    expect(render.blob.type).toBe('image/png')
    expect(drawn).toContain('drawImage')

    // Same plan, strict mode, but the required image is absent -> must fail.
    const missing = await renderCardToPngBlob({
      plan,
      images: new Map(),
      requireAllImages: true,
      createCanvas: () => ({
        width: 0,
        height: 0,
        getContext: () => makeContext([]),
        toBlob: (cb: (b: Blob | null) => void) => cb(new Blob([new Uint8Array([1])], { type: 'image/png' })),
      }),
    })
    expect(missing.ok).toBe(false)
    if (missing.ok) return
    expect(missing.error.code).toBe('REQUIRED_IMAGE_UNAVAILABLE')
  })
})

function makeContext(calls: string[]): CanvasRenderingContext2D {
  const record = (name: string) => () => {
    calls.push(name)
  }
  return {
    save: record('save'),
    restore: record('restore'),
    clearRect: record('clearRect'),
    fillRect: record('fillRect'),
    beginPath: record('beginPath'),
    rect: record('rect'),
    clip: record('clip'),
    drawImage: record('drawImage'),
    fillText: record('fillText'),
    measureText: (text: string) => ({ width: text.length * 8 }) as TextMetrics,
    font: '',
    fillStyle: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
  } as unknown as CanvasRenderingContext2D
}
