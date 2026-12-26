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

const PROJECT_ID = '8a000000-0000-4000-8000-000000000001'
const TEMPLATE_A = '8a000000-0000-4000-8000-000000000002'
const FIELD_A = '8a000000-0000-4000-8000-000000000003'
const FIELD_X = '8a000000-0000-4000-8000-000000000004'
const CARD_A = '8a000000-0000-4000-8000-000000000005'
const TEMPLATE_B = '8a000000-0000-4000-8000-000000000006'
const CARD_CUSTOM = '8a000000-0000-4000-8000-000000000007'
const NEW_ID_1 = '8a000000-0000-4000-8000-0000000000a1'
const NEW_ID_2 = '8a000000-0000-4000-8000-0000000000a2'
const UNKNOWN = '8a000000-0000-4000-8000-0000000000ff'
const NOW = new Date('2026-09-06T00:00:00.000Z')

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

function expectFailure(
  state: CreatorProject,
  operation: CreatorOperation,
  code: string,
  ...ids: string[]
): void {
  const before = JSON.stringify(state)
  const result = applyCreatorOperation(state, operation, ids.length ? runtime(...ids) : {})
  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.error.code).toBe(code)
  expect(result.state).toBe(state)
  expect(JSON.stringify(state)).toBe(before)
}

function newProject(): CreatorProject {
  return createCreatorProject({ creatorVersion: '0.8.2' }, runtime(PROJECT_ID))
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
      [CARD_A]: { ...state.cardContents[CARD_A], name: 'Hero' },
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
    value: '3',
  })
  state = apply(state, {
    type: 'setCardFieldValue',
    cardContentId: CARD_A as never,
    fieldId: FIELD_X as never,
    value: 'Draw a card',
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

/** boundProject + a second Card whose customLayout places both Fields, with values. */
function withCustomLayoutCard(state: CreatorProject): CreatorProject {
  const withCard = apply(state, { type: 'addCardContent' }, CARD_CUSTOM)
  const patched = freezeCreatorProject({
    ...withCard,
    cardContents: {
      ...withCard.cardContents,
      [CARD_CUSTOM]: {
        ...withCard.cardContents[CARD_CUSTOM],
        name: 'Custom Card',
        useTemplate: false,
        templateId: null,
        customLayout: CUSTOM_LAYOUT,
        fields: { [FIELD_A]: '9', [FIELD_X]: 'custom value' },
      },
    },
  })
  expect(inspectCreatorProject(patched)).toEqual([])
  return patched
}

describe('Stage 8-2 — Project Field delete cascade (§33)', () => {
  it('removes the definition, every Card value, and every Template/customLayout placement atomically', () => {
    const before = withCustomLayoutCard(boundProject())
    const after = apply(before, { type: 'deleteFieldDefinition', fieldId: FIELD_A as never })

    // The definition is gone; the untouched Field survives.
    expect(after.fieldDefinitions).toEqual([{ fieldId: FIELD_X, label: 'Effect' }])

    // Every Card value for the deleted Field is gone; the other Field's values stay.
    expect(after.cardContents[CARD_A].fields).toEqual({ [FIELD_X]: 'Draw a card' })
    expect(after.cardContents[CARD_CUSTOM].fields).toEqual({ [FIELD_X]: 'custom value' })

    // Template placements: only the deleted Field is stripped.
    expect(after.templates[TEMPLATE_A].textFields.map((f) => f.fieldId)).toEqual([FIELD_X])

    // customLayout placements: only the deleted Field is stripped.
    expect(after.cardContents[CARD_CUSTOM].customLayout?.textFields.map((f) => f.fieldId)).toEqual([
      FIELD_X,
    ])

    expect(inspectCreatorProject(after)).toEqual([])
  })

  it('leaves the project untouched when the fieldId is unknown', () => {
    expectFailure(
      boundProject(),
      { type: 'deleteFieldDefinition', fieldId: UNKNOWN as never },
      'FIELD_DEFINITION_NOT_FOUND',
    )
  })
})

describe('Stage 8-2 — default Template (§34)', () => {
  it('set, clear, and reject an unknown Template', () => {
    let state = apply(newProject(), { type: 'addTemplate', template: templateInput([]) }, TEMPLATE_A)
    state = apply(state, { type: 'setDefaultTemplate', templateId: TEMPLATE_A as never })
    expect(state.defaultTemplateId).toBe(TEMPLATE_A)
    state = apply(state, { type: 'setDefaultTemplate', templateId: null })
    expect(state.defaultTemplateId).toBeNull()

    expectFailure(
      state,
      { type: 'setDefaultTemplate', templateId: UNKNOWN as never },
      'TEMPLATE_NOT_FOUND',
    )
  })

  it('deleting the default Template clears it, deleting an unrelated one keeps it', () => {
    let state = apply(newProject(), { type: 'addTemplate', template: templateInput([]) }, TEMPLATE_A)
    state = apply(state, { type: 'addTemplate', template: templateInput([]) }, TEMPLATE_B)
    state = apply(state, { type: 'setDefaultTemplate', templateId: TEMPLATE_A as never })

    const afterUnrelated = apply(state, { type: 'deleteTemplate', templateId: TEMPLATE_B as never })
    expect(afterUnrelated.defaultTemplateId).toBe(TEMPLATE_A)

    const afterDefault = apply(afterUnrelated, {
      type: 'deleteTemplate',
      templateId: TEMPLATE_A as never,
    })
    expect(afterDefault.defaultTemplateId).toBeNull()
  })

  it('addCardContent adopts the default Template automatically', () => {
    let state = apply(
      newProject(),
      { type: 'addTemplate', template: templateInput(['Cost']) },
      TEMPLATE_A,
      FIELD_A,
    )
    state = apply(state, { type: 'setDefaultTemplate', templateId: TEMPLATE_A as never })
    state = apply(state, { type: 'addCardContent' }, CARD_A)
    expect(state.cardContents[CARD_A]).toMatchObject({
      useTemplate: true,
      templateId: TEMPLATE_A,
      customLayout: null,
    })
  })
})

describe('Stage 8-2 — createCardFromTemplate (§35)', () => {
  it('creates an empty Card bound to the Template without touching the default or the deck order', () => {
    let state = apply(
      newProject(),
      { type: 'addTemplate', template: templateInput(['Cost']) },
      TEMPLATE_A,
      FIELD_A,
    )
    state = apply(state, { type: 'addTemplate', template: templateInput([]) }, TEMPLATE_B)
    state = apply(state, { type: 'setDefaultTemplate', templateId: TEMPLATE_B as never })

    const deckOrderBefore = [...state.deck.order]
    const after = apply(
      state,
      { type: 'createCardFromTemplate', templateId: TEMPLATE_A as never },
      NEW_ID_1,
    )

    const card = after.cardContents[NEW_ID_1]
    expect(card).toMatchObject({
      cardContentId: NEW_ID_1,
      name: '',
      imageAssetId: null,
      useTemplate: true,
      templateId: TEMPLATE_A,
      customLayout: null,
    })
    expect(card.fields).toEqual({})
    expect(after.deck.entries[NEW_ID_1].count).toBe(0)
    expect(after.cardOrder[after.cardOrder.length - 1]).toBe(NEW_ID_1)
    expect(after.deck.order).toEqual(deckOrderBefore)
    expect(after.deck.order).not.toContain(NEW_ID_1)
    expect(after.defaultTemplateId).toBe(TEMPLATE_B)
    expect(inspectCreatorProject(after)).toEqual([])
  })

  it('creates distinct ids for successive Cards', () => {
    let state = apply(newProject(), { type: 'addTemplate', template: templateInput([]) }, TEMPLATE_A)
    state = apply(state, { type: 'createCardFromTemplate', templateId: TEMPLATE_A as never }, NEW_ID_1)
    state = apply(state, { type: 'createCardFromTemplate', templateId: TEMPLATE_A as never }, NEW_ID_2)
    expect(state.cardOrder).toEqual([NEW_ID_1, NEW_ID_2])
  })

  it('rejects an unknown Template without changing the project', () => {
    const state = apply(newProject(), { type: 'addTemplate', template: templateInput([]) }, TEMPLATE_A)
    expectFailure(
      state,
      { type: 'createCardFromTemplate', templateId: UNKNOWN as never },
      'TEMPLATE_NOT_FOUND',
      NEW_ID_1,
    )
  })
})

describe('Stage 8-2 — createTemplateFromCard (§36)', () => {
  it('copies a Template-applied Card visual structure into a brand new Template', () => {
    const state = boundProject()
    const after = apply(
      state,
      { type: 'createTemplateFromCard', cardContentId: CARD_A as never },
      NEW_ID_1,
    )

    const source = state.templates[TEMPLATE_A]
    const created = after.templates[NEW_ID_1]
    expect(created.templateId).toBe(NEW_ID_1)
    expect(created.templateId).not.toBe(TEMPLATE_A)
    expect(created.name).toBe(`${state.cardContents[CARD_A].name} のテンプレート`)
    expect(created.canvas).toEqual(source.canvas)
    expect(created.imageSlot).toEqual(source.imageSlot)
    expect(created.nameField).toEqual(source.nameField)
    expect(created.textFields).toEqual(source.textFields)

    // No Card-specific data leaks in, and nothing else about the project changes.
    expect(created).not.toHaveProperty('imageAssetId')
    expect(created).not.toHaveProperty('fields')
    expect(created).not.toHaveProperty('count')
    expect(after.cardContents[CARD_A]).toEqual(state.cardContents[CARD_A])
    expect(after.defaultTemplateId).toBeNull()
    expect(after.deck.order).toEqual(state.deck.order)
    expect(inspectCreatorProject(after)).toEqual([])
  })

  it('copies a customLayout Card layout, not its Field values', () => {
    const state = withCustomLayoutCard(boundProject())
    const after = apply(
      state,
      { type: 'createTemplateFromCard', cardContentId: CARD_CUSTOM as never },
      NEW_ID_1,
    )
    const created = after.templates[NEW_ID_1]
    expect(created.canvas).toEqual(CUSTOM_LAYOUT.canvas)
    expect(created.imageSlot).toEqual(CUSTOM_LAYOUT.imageSlot)
    expect(created.nameField).toEqual(CUSTOM_LAYOUT.nameField)
    expect(created.textFields).toEqual(CUSTOM_LAYOUT.textFields)
    expect(created.name).toBe('Custom Card のテンプレート')
    // The source Card keeps its values; the Template carries none.
    expect(after.cardContents[CARD_CUSTOM].fields).toEqual({ [FIELD_A]: '9', [FIELD_X]: 'custom value' })
    expect(inspectCreatorProject(after)).toEqual([])
  })

  it('turns a no-template Card into a whole-canvas image-slot Template', () => {
    let state = apply(newProject(), { type: 'addCardContent' }, CARD_A)
    state = apply(state, {
      type: 'registerAsset',
      fileName: 'card.png',
      mediaType: 'image/png',
      hash: 'c'.repeat(64),
    }, NEW_ID_2)
    state = apply(state, {
      type: 'setCardImageAsset',
      cardContentId: CARD_A as never,
      imageAssetId: NEW_ID_2 as never,
    })
    expect(state.cardContents[CARD_A].useTemplate).toBe(false)

    const after = apply(
      state,
      { type: 'createTemplateFromCard', cardContentId: CARD_A as never },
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
    expect(created.name).toBe('新しいテンプレート')
    // The Card's image reference is not copied onto the Template.
    expect(JSON.stringify(created)).not.toContain(NEW_ID_2)
    expect(after.cardContents[CARD_A].imageAssetId).toBe(NEW_ID_2)
    expect(inspectCreatorProject(after)).toEqual([])
  })

  it('rejects an unknown Card without changing the project', () => {
    expectFailure(
      boundProject(),
      { type: 'createTemplateFromCard', cardContentId: UNKNOWN as never },
      'CARD_CONTENT_NOT_FOUND',
      NEW_ID_1,
    )
  })
})

describe('Stage 8-3 — duplicateCardContent', () => {
  it('copies a Card content into a new Card with deck count 0, appended to cardOrder only', () => {
    let state = withCustomLayoutCard(boundProject())
    const deckOrderBefore = [...state.deck.order]
    state = apply(
      state,
      { type: 'duplicateCardContent', cardContentId: CARD_CUSTOM as never },
      NEW_ID_1,
    )

    const source = state.cardContents[CARD_CUSTOM]
    const copy = state.cardContents[NEW_ID_1]
    expect(copy.cardContentId).toBe(NEW_ID_1)
    expect(copy.name).toBe(source.name)
    expect(copy.imageAssetId).toBe(source.imageAssetId)
    expect(copy.fields).toEqual(source.fields)
    expect(copy.useTemplate).toBe(source.useTemplate)
    expect(copy.templateId).toBe(source.templateId)
    expect(copy.customLayout).toEqual(source.customLayout)

    expect(state.deck.entries[NEW_ID_1].count).toBe(0)
    expect(state.cardOrder[state.cardOrder.length - 1]).toBe(NEW_ID_1)
    expect(state.deck.order).toEqual(deckOrderBefore)
    expect(inspectCreatorProject(state)).toEqual([])
  })

  it('rejects an unknown Card without changing the project', () => {
    expectFailure(
      boundProject(),
      { type: 'duplicateCardContent', cardContentId: UNKNOWN as never },
      'CARD_CONTENT_NOT_FOUND',
      NEW_ID_1,
    )
  })
})
