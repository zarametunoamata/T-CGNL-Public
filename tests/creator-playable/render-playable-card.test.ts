import { describe, expect, it, vi } from 'vitest'
import { renderPlayableCard } from '../../src/creator-playable'
import {
  applySuccess,
  assetStoreWith,
  fakeRuntime,
  newProject,
  template,
  validPng,
  withCard,
} from './testHelpers'

const PROJECT_ID = 'c0000000-0000-4000-8000-000000000001'
const TEMPLATE_ID = 'c0000000-0000-4000-8000-000000000002'
const FIELD_ID = 'c0000000-0000-4000-8000-000000000003'
const CARD_ID = 'c0000000-0000-4000-8000-000000000004'
const ASSET_ID = 'c0000000-0000-4000-8000-000000000005'

function cardOf(project: ReturnType<typeof newProject>, id = CARD_ID) {
  return project.cardContents[id]
}

describe('renderPlayableCard — layout variants (Case M/N/O)', () => {
  it('Case O — a Card with no Template/customLayout renders the no-layout fallback', async () => {
    let project = newProject(PROJECT_ID)
    project = applySuccess(project, { type: 'addCardContent' }, CARD_ID)
    project = withCard(project, CARD_ID, { name: 'Lone Hero' })

    const rt = fakeRuntime()
    const result = await renderPlayableCard(project, cardOf(project), assetStoreWith([]), rt)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.asset.mediaType).toBe('image/png')
    expect(rt.decodeImage).not.toHaveBeenCalled()
    expect(rt.renderCard).toHaveBeenCalledTimes(1)
    const input = (rt.renderCard as ReturnType<typeof vi.fn>).mock.calls[0][0]
    expect(input.plan.hasLayout).toBe(false)
    expect(input.requireAllImages).toBe(true)
  })

  it('Case N — a Card bound to a Template renders through the Template layout', async () => {
    let project = newProject(PROJECT_ID)
    project = applySuccess(project, { type: 'addTemplate', template: template() }, TEMPLATE_ID, FIELD_ID)
    project = applySuccess(project, { type: 'addCardContent' })
    const id = project.cardOrder[0]
    project = applySuccess(project, { type: 'setCardTemplate', cardContentId: id, templateId: TEMPLATE_ID as never })
    project = applySuccess(project, {
      type: 'setCardFieldValue',
      cardContentId: id,
      fieldId: FIELD_ID as never,
      value: '5',
    })
    project = withCard(project, id, { name: 'Templated Card' })

    const rt = fakeRuntime()
    const result = await renderPlayableCard(project, project.cardContents[id], assetStoreWith([]), rt)
    expect(result.ok).toBe(true)
    const input = (rt.renderCard as ReturnType<typeof vi.fn>).mock.calls[0][0]
    expect(input.plan.hasLayout).toBe(true)
    expect(input.plan.ops.some((op: { kind: string }) => op.kind === 'text')).toBe(true)
  })

  it('Case M — a Card with an imported customLayout still renders', async () => {
    let project = newProject(PROJECT_ID)
    project = applySuccess(project, { type: 'addCardContent' })
    const id = project.cardOrder[0]
    project = withCard(project, id, {
      name: 'Custom Layout Card',
      useTemplate: false,
      templateId: null,
      customLayout: {
        canvas: { width: 300, height: 400, backgroundColor: '#eeeeee' },
        imageSlot: null,
        nameField: { bounds: { x: 5, y: 5, width: 290, height: 40 }, style: template().nameField!.style },
        textFields: [],
      },
    })

    const rt = fakeRuntime()
    const result = await renderPlayableCard(project, project.cardContents[id], assetStoreWith([]), rt)
    expect(result.ok).toBe(true)
    const input = (rt.renderCard as ReturnType<typeof vi.fn>).mock.calls[0][0]
    expect(input.plan.hasLayout).toBe(true)
    expect(input.plan.background).toBe('#eeeeee')
  })
})

describe('renderPlayableCard — Asset resolution failures', () => {
  async function templatedCardWithImage() {
    let project = newProject(PROJECT_ID)
    project = applySuccess(project, { type: 'addTemplate', template: template() }, TEMPLATE_ID, FIELD_ID)
    project = applySuccess(project, { type: 'addCardContent' })
    const id = project.cardOrder[0]
    project = applySuccess(project, { type: 'setCardTemplate', cardContentId: id, templateId: TEMPLATE_ID as never })
    project = applySuccess(project, {
      type: 'registerAsset',
      fileName: 'a.png',
      mediaType: 'image/png',
      hash: 'a'.repeat(64),
    }, ASSET_ID)
    project = applySuccess(project, {
      type: 'setCardImageAsset',
      cardContentId: id,
      imageAssetId: ASSET_ID as never,
    })
    return { project, id }
  }

  it('Case F — a referenced Asset missing from the store fails with ASSET_MISSING', async () => {
    const { project, id } = await templatedCardWithImage()
    const rt = fakeRuntime()
    const result = await renderPlayableCard(project, project.cardContents[id], assetStoreWith([]), rt)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ASSET_MISSING')
    expect(result.error.cardContentId).toBe(id)
    expect(rt.renderCard).not.toHaveBeenCalled()
  })

  it('Case G — a decode failure fails with IMAGE_DECODE_FAILED and closes nothing leaked', async () => {
    const { project, id } = await templatedCardWithImage()
    const rt = fakeRuntime({ decodeImage: vi.fn(async () => { throw new Error('boom') }) })
    const result = await renderPlayableCard(
      project,
      project.cardContents[id],
      assetStoreWith([[ASSET_ID, validPng(64, 64)]]),
      rt,
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('IMAGE_DECODE_FAILED')
    expect(rt.renderCard).not.toHaveBeenCalled()
  })

  it('renders successfully once the Asset is present and decodes', async () => {
    const { project, id } = await templatedCardWithImage()
    const rt = fakeRuntime()
    const result = await renderPlayableCard(
      project,
      project.cardContents[id],
      assetStoreWith([[ASSET_ID, validPng(64, 64)]]),
      rt,
    )
    expect(result.ok).toBe(true)
    expect(rt.decodeImage).toHaveBeenCalledTimes(1)
  })
})

describe('renderPlayableCard — render failure', () => {
  it('a Renderer failure fails with CARD_RENDER_FAILED', async () => {
    let project = newProject(PROJECT_ID)
    project = applySuccess(project, { type: 'addCardContent' })
    const id = project.cardOrder[0]
    const rt = fakeRuntime({
      renderCard: vi.fn(async () => ({
        ok: false as const,
        error: { code: 'RENDER_FAILED' as const, message: 'no context' },
      })),
    })
    const result = await renderPlayableCard(project, project.cardContents[id], assetStoreWith([]), rt)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('CARD_RENDER_FAILED')
  })
})

describe('renderPlayableCard — finished PNG re-verification', () => {
  async function bareCard() {
    let project = newProject(PROJECT_ID)
    project = applySuccess(project, { type: 'addCardContent' })
    return { project, id: project.cardOrder[0] }
  }

  it('Case H — a non-PNG MIME from the renderer fails with PNG_INVALID', async () => {
    const { project, id } = await bareCard()
    const rt = fakeRuntime({
      renderCard: vi.fn(async () => ({
        ok: true as const,
        blob: new Blob([validPng().slice().buffer as ArrayBuffer], { type: 'image/jpeg' }),
      })),
    })
    const result = await renderPlayableCard(project, project.cardContents[id], assetStoreWith([]), rt)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('PNG_INVALID')
  })

  it('Case I — an invalid PNG signature fails with PNG_INVALID', async () => {
    const { project, id } = await bareCard()
    const rt = fakeRuntime({
      renderCard: vi.fn(async () => ({
        ok: true as const,
        blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' }),
      })),
    })
    const result = await renderPlayableCard(project, project.cardContents[id], assetStoreWith([]), rt)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('PNG_INVALID')
  })

  it('Case J — dimensions over the Creator/Main limit fail with PNG_DIMENSIONS_EXCEEDED', async () => {
    const { project, id } = await bareCard()
    const rt = fakeRuntime({
      renderCard: vi.fn(async () => ({
        ok: true as const,
        blob: new Blob([validPng(2641, 500).slice().buffer as ArrayBuffer], { type: 'image/png' }),
      })),
    })
    const result = await renderPlayableCard(project, project.cardContents[id], assetStoreWith([]), rt)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('PNG_DIMENSIONS_EXCEEDED')
  })

  it('Case K — the SHA-256 is computed from the final bytes, not any source Asset hash', async () => {
    const { project, id } = await bareCard()
    const finalBytes = validPng(64, 64, [9, 9, 9, 9])
    const rt = fakeRuntime({
      renderCard: vi.fn(async () => ({
        ok: true as const,
        blob: new Blob([finalBytes.slice().buffer as ArrayBuffer], { type: 'image/png' }),
      })),
      sha256: vi.fn(async (bytes: Uint8Array) => {
        expect([...bytes]).toEqual([...finalBytes])
        return 'sha-of-final-bytes'
      }),
    })
    const result = await renderPlayableCard(project, project.cardContents[id], assetStoreWith([]), rt)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.asset.sha256).toBe('sha-of-final-bytes')
    expect(rt.sha256).toHaveBeenCalledTimes(1)
  })

  it('a HASH_FAILED sha256 failure propagates', async () => {
    const { project, id } = await bareCard()
    const rt = fakeRuntime({ sha256: vi.fn(async () => { throw new Error('no crypto') }) })
    const result = await renderPlayableCard(project, project.cardContents[id], assetStoreWith([]), rt)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('HASH_FAILED')
  })
})

describe('renderPlayableCard — ImageBitmap ownership (Case Q/R)', () => {
  async function templatedCardWithImage() {
    let project = newProject(PROJECT_ID)
    project = applySuccess(project, { type: 'addTemplate', template: template() }, TEMPLATE_ID, FIELD_ID)
    project = applySuccess(project, { type: 'addCardContent' })
    const id = project.cardOrder[0]
    project = applySuccess(project, { type: 'setCardTemplate', cardContentId: id, templateId: TEMPLATE_ID as never })
    project = applySuccess(project, {
      type: 'registerAsset',
      fileName: 'a.png',
      mediaType: 'image/png',
      hash: 'a'.repeat(64),
    }, ASSET_ID)
    project = applySuccess(project, {
      type: 'setCardImageAsset',
      cardContentId: id,
      imageAssetId: ASSET_ID as never,
    })
    return { project, id }
  }

  it('Case Q — closes the decoded ImageBitmap once rendering succeeds', async () => {
    const { project, id } = await templatedCardWithImage()
    const bitmap = { width: 1, height: 1, close: vi.fn() } as unknown as ImageBitmap
    const rt = fakeRuntime({ decodeImage: vi.fn(async () => bitmap) })
    const result = await renderPlayableCard(
      project,
      project.cardContents[id],
      assetStoreWith([[ASSET_ID, validPng(64, 64)]]),
      rt,
    )
    expect(result.ok).toBe(true)
    expect(bitmap.close).toHaveBeenCalledTimes(1)
  })

  it('Case R — closes the decoded ImageBitmap even when the render step fails', async () => {
    const { project, id } = await templatedCardWithImage()
    const bitmap = { width: 1, height: 1, close: vi.fn() } as unknown as ImageBitmap
    const rt = fakeRuntime({
      decodeImage: vi.fn(async () => bitmap),
      renderCard: vi.fn(async () => ({
        ok: false as const,
        error: { code: 'RENDER_FAILED' as const, message: 'boom' },
      })),
    })
    const result = await renderPlayableCard(
      project,
      project.cardContents[id],
      assetStoreWith([[ASSET_ID, validPng(64, 64)]]),
      rt,
    )
    expect(result.ok).toBe(false)
    expect(bitmap.close).toHaveBeenCalledTimes(1)
  })

  it('Case R — closes the decoded ImageBitmap even when PNG re-verification fails', async () => {
    const { project, id } = await templatedCardWithImage()
    const bitmap = { width: 1, height: 1, close: vi.fn() } as unknown as ImageBitmap
    const rt = fakeRuntime({
      decodeImage: vi.fn(async () => bitmap),
      renderCard: vi.fn(async () => ({
        ok: true as const,
        blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
      })),
    })
    const result = await renderPlayableCard(
      project,
      project.cardContents[id],
      assetStoreWith([[ASSET_ID, validPng(64, 64)]]),
      rt,
    )
    expect(result.ok).toBe(false)
    expect(bitmap.close).toHaveBeenCalledTimes(1)
  })
})
