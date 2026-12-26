import { describe, expect, it } from 'vitest'
import {
  applyCreatorOperation,
  createCreatorProject,
  inspectCreatorProject,
  type CreatorCardLayout,
  type CreatorOperation,
  type CreatorProject,
  type CreatorRuntime,
  type FieldId,
  type NewCreatorTemplate,
} from '../../src/creator'
import { freezeCreatorProject } from '../../src/creator/model'

/**
 * Stage 8-5A — "Card → Template化". The core operation (`createTemplateFromCard`)
 * landed in Stage 8-2; this stage adds an optional user-supplied Template name
 * and locks in the copy / no-copy / independence contract. The `.cgnlp`
 * save/reload check lives with the other archive round-trips
 * (`tests/creator-import/creator-stage8-5a-template-from-card-roundtrip.test.ts`).
 */

const PROJECT_ID = '85a00000-0000-4000-8000-000000000001'
const TEMPLATE_A = '85a00000-0000-4000-8000-000000000002'
const FIELD_A = '85a00000-0000-4000-8000-000000000003'
const FIELD_X = '85a00000-0000-4000-8000-000000000004'
const CARD_A = '85a00000-0000-4000-8000-000000000005'
const CARD_CUSTOM = '85a00000-0000-4000-8000-000000000007'
const NEW_ID_1 = '85a00000-0000-4000-8000-0000000000a1'
const ASSET_ID = '85a00000-0000-4000-8000-0000000000c1'
const UNKNOWN = '85a00000-0000-4000-8000-0000000000ff'
const NOW = new Date('2026-09-07T00:00:00.000Z')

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
  return createCreatorProject({ creatorVersion: '0.8.5' }, runtime(PROJECT_ID))
}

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

function templateInput(fieldNames: readonly string[]): NewCreatorTemplate {
  return {
    name: 'Base',
    canvas: { width: 640, height: 900, backgroundColor: '#fefefe' },
    imageSlot: { bounds: { x: 12, y: 12, width: 616, height: 500 }, fit: 'contain' },
    nameField: { bounds: { x: 12, y: 520, width: 616, height: 60 }, style: STYLE },
    textFields: fieldNames.map((name) => ({
      name,
      bounds: { x: 12, y: 600, width: 300, height: 40 },
      style: STYLE,
    })),
  }
}

/** newProject + one Template ("Cost", "Effect") applied to CARD_A, each Field valued. */
function boundProject(): CreatorProject {
  let state = apply(
    newProject(),
    { type: 'addTemplate', template: templateInput(['Cost', 'Effect']) },
    TEMPLATE_A,
    FIELD_A,
    FIELD_X,
  )
  state = apply(state, { type: 'addCardContent' }, CARD_A)
  state = freezeCreatorProject({
    ...state,
    cardContents: {
      ...state.cardContents,
      [CARD_A]: { ...state.cardContents[CARD_A], name: 'ドラゴンA' },
    },
  })
  state = apply(state, {
    type: 'setCardTemplate',
    cardContentId: CARD_A as never,
    templateId: TEMPLATE_A as never,
  })
  state = apply(state, {
    type: 'setCardFieldValue',
    cardContentId: CARD_A as never,
    fieldId: FIELD_A as never,
    value: 'コスト3',
  })
  state = apply(state, {
    type: 'setCardFieldValue',
    cardContentId: CARD_A as never,
    fieldId: FIELD_X as never,
    value: 'カードを1枚引く',
  })
  return state
}

const CUSTOM_LAYOUT: CreatorCardLayout = {
  canvas: { width: 320, height: 440, backgroundColor: '#eeeeee' },
  imageSlot: { bounds: { x: 4, y: 4, width: 312, height: 240 }, fit: 'cover' },
  nameField: { bounds: { x: 4, y: 250, width: 312, height: 40 }, style: STYLE },
  textFields: [
    { fieldId: FIELD_A as FieldId, bounds: { x: 4, y: 300, width: 200, height: 30 }, style: STYLE },
    { fieldId: FIELD_X as FieldId, bounds: { x: 4, y: 340, width: 200, height: 30 }, style: STYLE },
  ],
}

function withCustomLayoutCard(state: CreatorProject): CreatorProject {
  const withCard = apply(state, { type: 'addCardContent' }, CARD_CUSTOM)
  const patched = freezeCreatorProject({
    ...withCard,
    cardContents: {
      ...withCard.cardContents,
      [CARD_CUSTOM]: {
        ...withCard.cardContents[CARD_CUSTOM],
        name: '個別カード',
        useTemplate: false,
        templateId: null,
        customLayout: CUSTOM_LAYOUT,
        fields: { [FIELD_A]: '9', [FIELD_X]: '固有値' },
      },
    },
  })
  expect(inspectCreatorProject(patched)).toEqual([])
  return patched
}

describe('Stage 8-5A — createTemplateFromCard: user-supplied name', () => {
  it('uses a trimmed explicit name instead of the derived one', () => {
    const state = boundProject()
    const after = apply(
      state,
      { type: 'createTemplateFromCard', cardContentId: CARD_A as never, name: '  炎ドラゴン枠  ' },
      NEW_ID_1,
    )
    expect(after.templates[NEW_ID_1].name).toBe('炎ドラゴン枠')
  })

  it('falls back to a Card-derived name when none is given', () => {
    const state = boundProject()
    const after = apply(
      state,
      { type: 'createTemplateFromCard', cardContentId: CARD_A as never },
      NEW_ID_1,
    )
    expect(after.templates[NEW_ID_1].name).toBe('ドラゴンA のテンプレート')
  })

  it('rejects a blank explicit name and changes nothing (§51)', () => {
    const state = boundProject()
    const before = JSON.stringify(state)
    for (const name of ['', '   ', '\t\n']) {
      const result = applyCreatorOperation(
        state,
        { type: 'createTemplateFromCard', cardContentId: CARD_A as never, name },
        runtime(NEW_ID_1),
      )
      expect(result.ok).toBe(false)
      if (result.ok) continue
      expect(result.error.code).toBe('INVALID_TEMPLATE')
      expect(result.state).toBe(state)
    }
    expect(JSON.stringify(state)).toBe(before)
  })
})

describe('Stage 8-5A — copy / no-copy semantics', () => {
  it('copies the visual structure but no Card-specific data (§41, §42)', () => {
    const state = boundProject()
    const source = state.templates[TEMPLATE_A]
    const after = apply(
      state,
      { type: 'createTemplateFromCard', cardContentId: CARD_A as never, name: 'Reusable' },
      NEW_ID_1,
    )
    const created = after.templates[NEW_ID_1]

    // Same visual structure.
    expect(created.canvas).toEqual(source.canvas)
    expect(created.imageSlot).toEqual(source.imageSlot)
    expect(created.nameField).toEqual(source.nameField)
    expect(created.textFields).toEqual(source.textFields)

    // Nothing Card-specific leaks in.
    const json = JSON.stringify(created)
    expect(json).not.toContain('ドラゴンA') // Card name literal
    expect(json).not.toContain('コスト3') // Field value
    expect(json).not.toContain('カードを1枚引く') // Field value
    expect(created).not.toHaveProperty('imageAssetId')
    expect(created).not.toHaveProperty('fields')
    expect(created).not.toHaveProperty('count')
  })

  it('keeps Project Field identity without creating or duplicating definitions (§9, §47)', () => {
    const state = boundProject()
    const after = apply(
      state,
      { type: 'createTemplateFromCard', cardContentId: CARD_A as never, name: 'FieldKeep' },
      NEW_ID_1,
    )
    const created = after.templates[NEW_ID_1]
    expect(created.textFields.map((f) => f.fieldId)).toEqual([FIELD_A, FIELD_X])
    // The Project Field list is untouched — no new / renamed / duplicated labels.
    expect(after.fieldDefinitions).toEqual(state.fieldDefinitions)
    expect(inspectCreatorProject(after)).toEqual([])
  })

  it('turns a no-template Card into a whole-canvas image slot with no Asset reference (§25, §46)', () => {
    let state = apply(newProject(), { type: 'addCardContent' }, CARD_A)
    state = apply(
      state,
      { type: 'registerAsset', fileName: 'card.png', mediaType: 'image/png', hash: 'c'.repeat(64) },
      ASSET_ID,
    )
    state = apply(state, {
      type: 'setCardImageAsset',
      cardContentId: CARD_A as never,
      imageAssetId: ASSET_ID as never,
    })
    expect(state.cardContents[CARD_A].useTemplate).toBe(false)

    const after = apply(
      state,
      { type: 'createTemplateFromCard', cardContentId: CARD_A as never, name: 'FullBleed' },
      NEW_ID_1,
    )
    const created = after.templates[NEW_ID_1]
    expect(created.canvas).toEqual({ width: 744, height: 1039, backgroundColor: '#ffffff' })
    expect(created.imageSlot).toEqual({
      bounds: { x: 0, y: 0, width: 744, height: 1039 },
      fit: 'cover',
    })
    expect(created.nameField).toBeNull()
    expect(created.textFields).toEqual([])
    expect(JSON.stringify(created)).not.toContain(ASSET_ID)
    expect(after.cardContents[CARD_A].imageAssetId).toBe(ASSET_ID)
  })

  it('copies a customLayout Card layout, not its values (§45)', () => {
    const state = withCustomLayoutCard(boundProject())
    const after = apply(
      state,
      { type: 'createTemplateFromCard', cardContentId: CARD_CUSTOM as never, name: 'FromCustom' },
      NEW_ID_1,
    )
    const created = after.templates[NEW_ID_1]
    expect(created.canvas).toEqual(CUSTOM_LAYOUT.canvas)
    expect(created.imageSlot).toEqual(CUSTOM_LAYOUT.imageSlot)
    expect(created.nameField).toEqual(CUSTOM_LAYOUT.nameField)
    expect(created.textFields).toEqual(CUSTOM_LAYOUT.textFields)
    expect(JSON.stringify(created)).not.toContain('固有値')
  })
})

describe('Stage 8-5A — identity & independence', () => {
  it('issues a brand-new templateId, distinct from the source Template and Card (§43)', () => {
    const state = boundProject()
    const after = apply(
      state,
      { type: 'createTemplateFromCard', cardContentId: CARD_A as never, name: 'NewId' },
      NEW_ID_1,
    )
    expect(after.templates[NEW_ID_1].templateId).toBe(NEW_ID_1)
    expect(NEW_ID_1).not.toBe(TEMPLATE_A)
    expect(NEW_ID_1).not.toBe(CARD_A)
  })

  it('leaves the source Card and Project metadata unchanged (§11, §49, §50)', () => {
    const state = boundProject()
    const cardBefore = state.cardContents[CARD_A]
    const after = apply(
      state,
      { type: 'createTemplateFromCard', cardContentId: CARD_A as never, name: 'Untouched' },
      NEW_ID_1,
    )
    expect(after.cardContents[CARD_A]).toEqual(cardBefore)
    expect(after.cardContents[CARD_A].templateId).toBe(TEMPLATE_A)
    expect(after.cardContents[CARD_A].useTemplate).toBe(true)
    expect(after.cardContents[CARD_A].customLayout).toBeNull()
    expect(after.defaultTemplateId).toBe(state.defaultTemplateId)
    expect(after.deck).toEqual(state.deck)
    expect(inspectCreatorProject(after)).toEqual([])
  })

  it('the new Template is a deep-independent copy of the source Template (§22, §23, §44)', () => {
    const state = boundProject()
    const after = apply(
      state,
      { type: 'createTemplateFromCard', cardContentId: CARD_A as never, name: 'Independent' },
      NEW_ID_1,
    )
    // Distinct object graphs.
    expect(after.templates[NEW_ID_1]).not.toBe(after.templates[TEMPLATE_A])
    expect(after.templates[NEW_ID_1].imageSlot).not.toBe(after.templates[TEMPLATE_A].imageSlot)
    expect(after.templates[NEW_ID_1].textFields).not.toBe(after.templates[TEMPLATE_A].textFields)

    // Editing the source Template afterwards does not move the derived one.
    const edited = apply(after, {
      type: 'updateTemplate',
      templateId: TEMPLATE_A as never,
      template: {
        name: 'Base v2',
        canvas: { width: 500, height: 700, backgroundColor: '#000000' },
        imageSlot: null,
        nameField: null,
        textFields: [],
      },
    })
    expect(edited.templates[NEW_ID_1].canvas).toEqual({
      width: 640,
      height: 900,
      backgroundColor: '#fefefe',
    })
    expect(edited.templates[NEW_ID_1].imageSlot).not.toBeNull()
  })

  it('is independent of the source customLayout Card after later Card edits (§21, §24, §48)', () => {
    const state = withCustomLayoutCard(boundProject())
    const after = apply(
      state,
      { type: 'createTemplateFromCard', cardContentId: CARD_CUSTOM as never, name: 'Frozen' },
      NEW_ID_1,
    )
    const createdCanvasBefore = { ...after.templates[NEW_ID_1].canvas }

    // Change the source Card's custom layout wholesale.
    const mutated = freezeCreatorProject({
      ...after,
      cardContents: {
        ...after.cardContents,
        [CARD_CUSTOM]: {
          ...after.cardContents[CARD_CUSTOM],
          customLayout: {
            ...CUSTOM_LAYOUT,
            canvas: { width: 999, height: 1200, backgroundColor: '#123456' },
            textFields: [],
          },
        },
      },
    })
    expect(mutated.templates[NEW_ID_1].canvas).toEqual(createdCanvasBefore)
    expect(mutated.templates[NEW_ID_1].textFields).toHaveLength(2)
  })
})

describe('Stage 8-5A — failure', () => {
  it('rejects an unknown Card without changing the project', () => {
    const state = boundProject()
    const before = JSON.stringify(state)
    const result = applyCreatorOperation(
      state,
      { type: 'createTemplateFromCard', cardContentId: UNKNOWN as never, name: 'x' },
      runtime(NEW_ID_1),
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('CARD_CONTENT_NOT_FOUND')
    expect(JSON.stringify(state)).toBe(before)
  })
})
