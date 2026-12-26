import { describe, expect, it } from 'vitest'
import {
  applyCreatorOperation,
  createCreatorProject,
  inspectCreatorProject,
  wholeImageCardLayout,
  type CardContentId,
  type CreatorCardLayout,
  type CreatorOperation,
  type CreatorProject,
  type CreatorRuntime,
  type FieldId,
  type TemplateId,
} from '../../src/creator'

/**
 * Stage 9C-4 — the `updateCardLayout` operation. Whatever appearance state a
 * Card is in, editing a layout value lands it in the individual-layout state
 * (auto-detach), copying the supplied layout verbatim so the appearance never
 * jumps. Repeat edits update that layout without re-reading the Template.
 */

const PROJECT_ID = '9c400000-0000-4000-8000-000000000001'
const CARD_A = '9c400000-0000-4000-8000-000000000002'
const CARD_B = '9c400000-0000-4000-8000-000000000003'
const TEMPLATE_A = '9c400000-0000-4000-8000-000000000004'
const FIELD_A = '9c400000-0000-4000-8000-000000000005'
const UNKNOWN_FIELD = '9c400000-0000-4000-8000-0000000000ff'
const NOW = new Date('2026-09-09T00:00:00.000Z')

const STYLE = {
  fontSize: 20,
  minFontSize: 10,
  fontFamily: 'sans-serif',
  fontWeight: 400,
  color: '#111111',
  horizontalAlign: 'left' as const,
  verticalAlign: 'top' as const,
  wrap: true,
  autoShrink: true,
}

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

function apply(state: CreatorProject, operation: CreatorOperation, ...ids: string[]): CreatorProject {
  const result = applyCreatorOperation(state, operation, ids.length ? runtime(...ids) : {})
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
  return result.state
}

function newProject(): CreatorProject {
  return createCreatorProject({ creatorVersion: '0.9.0' }, runtime(PROJECT_ID))
}

/** A project with one Template ("Cost" field) applied to CARD_A, plus CARD_B with no layout. */
function boundProject(): CreatorProject {
  let state = apply(
    newProject(),
    {
      type: 'addTemplate',
      template: {
        name: 'T',
        canvas: { width: 744, height: 1039, backgroundColor: '#ffffff' },
        imageSlot: { bounds: { x: 20, y: 20, width: 700, height: 500 }, fit: 'cover' },
        nameField: { bounds: { x: 20, y: 540, width: 700, height: 80 }, style: STYLE },
        textFields: [{ name: 'Cost', bounds: { x: 20, y: 640, width: 700, height: 60 }, style: STYLE }],
      },
    },
    TEMPLATE_A,
    FIELD_A,
  )
  state = apply(state, { type: 'addCardContent' }, CARD_A)
  state = apply(state, { type: 'addCardContent' }, CARD_B)
  state = apply(state, {
    type: 'setCardTemplate',
    cardContentId: CARD_A as CardContentId,
    templateId: TEMPLATE_A as TemplateId,
  })
  state = apply(state, {
    type: 'setCardFieldValue',
    cardContentId: CARD_A as CardContentId,
    fieldId: FIELD_A as FieldId,
    value: '3',
  })
  state = apply(state, { type: 'setDeckEntryCount', cardContentId: CARD_A as CardContentId, count: 2 })
  return state
}

/** The layout CARD_A currently resolves to (its Template), stripped to a plain layout. */
function templateLayout(state: CreatorProject): CreatorCardLayout {
  const template = state.templates[TEMPLATE_A]
  return {
    canvas: template.canvas,
    imageSlot: template.imageSlot,
    nameField: template.nameField,
    textFields: template.textFields,
  }
}

describe('wholeImageCardLayout — the no-template SSOT', () => {
  it('§ is 744×1039, white, one full-bleed cover image slot, no overlays', () => {
    const layout = wholeImageCardLayout()
    expect(layout.canvas).toEqual({ width: 744, height: 1039, backgroundColor: '#ffffff' })
    expect(layout.imageSlot).toEqual({
      bounds: { x: 0, y: 0, width: 744, height: 1039 },
      fit: 'cover',
    })
    expect(layout.nameField).toBeNull()
    expect(layout.textFields).toEqual([])
  })

  it('§ returns a fresh frozen object each call', () => {
    const a = wholeImageCardLayout()
    const b = wholeImageCardLayout()
    expect(a).not.toBe(b)
    expect(Object.isFrozen(a)).toBe(true)
    expect(Object.isFrozen(a.canvas)).toBe(true)
  })
})

describe('updateCardLayout — auto-detach', () => {
  it('§1 a Template-using Card detaches into the individual-layout state', () => {
    const before = boundProject()
    const wanted = { ...templateLayout(before), canvas: { width: 744, height: 1039, backgroundColor: '#101010' } }
    const after = apply(before, {
      type: 'updateCardLayout',
      cardContentId: CARD_A as CardContentId,
      layout: wanted,
    })
    const card = after.cardContents[CARD_A]
    expect(card.useTemplate).toBe(false)
    expect(card.templateId).toBeNull()
    expect(card.customLayout).toEqual(wanted)
    expect(inspectCreatorProject(after)).toEqual([])
  })

  it('§2 detach keeps the Card Field values, deck count and image reference', () => {
    const before = boundProject()
    const after = apply(before, {
      type: 'updateCardLayout',
      cardContentId: CARD_A as CardContentId,
      layout: { ...templateLayout(before), canvas: { width: 700, height: 1039, backgroundColor: '#ffffff' } },
    })
    expect(after.cardContents[CARD_A].fields[FIELD_A]).toBe('3')
    expect(after.deck.entries[CARD_A].count).toBe(2)
    expect(after.cardContents[CARD_A].imageAssetId).toBeNull()
  })

  it('§3 the operation never advances Project metadata (revision / updatedAt)', () => {
    const before = boundProject()
    const after = apply(before, {
      type: 'updateCardLayout',
      cardContentId: CARD_A as CardContentId,
      layout: { ...templateLayout(before), imageSlot: null },
    })
    expect(after.revision).toBe(before.revision)
    expect(after.updatedAt).toBe(before.updatedAt)
  })

  it('§4 passing the exact resolved Template layout still detaches (appearance identical, no jump)', () => {
    const before = boundProject()
    const exact = templateLayout(before)
    const after = apply(before, {
      type: 'updateCardLayout',
      cardContentId: CARD_A as CardContentId,
      layout: exact,
    })
    expect(after.cardContents[CARD_A].useTemplate).toBe(false)
    expect(after.cardContents[CARD_A].customLayout).toEqual(exact)
  })

  it('§5 a no-template Card takes the supplied layout as its individual layout', () => {
    const before = boundProject()
    const wanted: CreatorCardLayout = {
      canvas: { width: 512, height: 720, backgroundColor: null },
      imageSlot: { bounds: { x: 0, y: 0, width: 512, height: 720 }, fit: 'contain' },
      nameField: null,
      textFields: [],
    }
    const after = apply(before, {
      type: 'updateCardLayout',
      cardContentId: CARD_B as CardContentId,
      layout: wanted,
    })
    expect(after.cardContents[CARD_B].customLayout).toEqual(wanted)
    expect(inspectCreatorProject(after)).toEqual([])
  })

  it('§6 a second edit updates the individual layout in place (no re-copy from the Template)', () => {
    const before = boundProject()
    const step1 = apply(before, {
      type: 'updateCardLayout',
      cardContentId: CARD_A as CardContentId,
      layout: { ...templateLayout(before), nameField: null },
    })
    const step2 = apply(step1, {
      type: 'updateCardLayout',
      cardContentId: CARD_A as CardContentId,
      layout: { ...step1.cardContents[CARD_A].customLayout!, canvas: { width: 744, height: 900, backgroundColor: '#ffffff' } },
    })
    const card = step2.cardContents[CARD_A]
    expect(card.customLayout?.nameField).toBeNull()
    expect(card.customLayout?.canvas.height).toBe(900)
  })

  it('§7 re-applying an identical individual layout is a NO_STATE_CHANGE no-op', () => {
    const before = boundProject()
    const detached = apply(before, {
      type: 'updateCardLayout',
      cardContentId: CARD_A as CardContentId,
      layout: { ...templateLayout(before), imageSlot: null },
    })
    const result = applyCreatorOperation(detached, {
      type: 'updateCardLayout',
      cardContentId: CARD_A as CardContentId,
      layout: { ...detached.cardContents[CARD_A].customLayout! },
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('NO_STATE_CHANGE')
    expect(result.state).toBe(detached)
  })
})

describe('updateCardLayout — rejections leave the state untouched', () => {
  it('§8 an unknown Card → CARD_CONTENT_NOT_FOUND', () => {
    const before = boundProject()
    const result = applyCreatorOperation(before, {
      type: 'updateCardLayout',
      cardContentId: 'ffffffff-0000-4000-8000-000000000000' as CardContentId,
      layout: templateLayout(before),
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('CARD_CONTENT_NOT_FOUND')
    expect(result.state).toBe(before)
  })

  it('§9 a structurally invalid layout → INVALID_CARD_LAYOUT', () => {
    const before = boundProject()
    const result = applyCreatorOperation(before, {
      type: 'updateCardLayout',
      cardContentId: CARD_A as CardContentId,
      layout: { canvas: { width: 744, height: 1039, backgroundColor: '#ffffff' } } as unknown as CreatorCardLayout,
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('INVALID_CARD_LAYOUT')
    expect(result.state).toBe(before)
  })

  it('§10 non-positive geometry → INVARIANT_VIOLATION', () => {
    const before = boundProject()
    const result = applyCreatorOperation(before, {
      type: 'updateCardLayout',
      cardContentId: CARD_A as CardContentId,
      layout: { ...templateLayout(before), canvas: { width: 0, height: 1039, backgroundColor: '#ffffff' } },
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('INVARIANT_VIOLATION')
    expect(result.state).toBe(before)
  })

  it('§11 a textField placing an unknown fieldId → INVARIANT_VIOLATION', () => {
    const before = boundProject()
    const result = applyCreatorOperation(before, {
      type: 'updateCardLayout',
      cardContentId: CARD_A as CardContentId,
      layout: {
        ...templateLayout(before),
        textFields: [{ fieldId: UNKNOWN_FIELD as FieldId, bounds: { x: 1, y: 1, width: 10, height: 10 }, style: STYLE }],
      },
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('INVARIANT_VIOLATION')
    expect(result.state).toBe(before)
  })
})

describe('updateCardLayout — isolation', () => {
  it('§12 it changes only the target Card, not other Cards / Templates / Fields', () => {
    const before = boundProject()
    const after = apply(before, {
      type: 'updateCardLayout',
      cardContentId: CARD_A as CardContentId,
      layout: { ...templateLayout(before), imageSlot: null },
    })
    expect(after.cardContents[CARD_B]).toEqual(before.cardContents[CARD_B])
    expect(after.templates).toEqual(before.templates)
    expect(after.fieldDefinitions).toEqual(before.fieldDefinitions)
  })

  it('§13 "このカードからテンプレートを作成" still builds a Template from the individual layout', () => {
    const before = boundProject()
    const detached = apply(before, {
      type: 'updateCardLayout',
      cardContentId: CARD_A as CardContentId,
      layout: { ...templateLayout(before), canvas: { width: 600, height: 800, backgroundColor: '#abcdef' } },
    })
    const withTemplate = apply(
      detached,
      { type: 'createTemplateFromCard', cardContentId: CARD_A as CardContentId, name: 'From Custom' },
      '9c400000-0000-4000-8000-0000000000a1',
    )
    const created = Object.values(withTemplate.templates).find((t) => t.name === 'From Custom')
    expect(created?.canvas).toEqual({ width: 600, height: 800, backgroundColor: '#abcdef' })
    // the Card itself is untouched by making a Template from it
    expect(withTemplate.cardContents[CARD_A].customLayout).toEqual(
      detached.cardContents[CARD_A].customLayout,
    )
  })
})
