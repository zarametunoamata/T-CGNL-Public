import { describe, expect, it } from 'vitest'
import {
  applyCreatorOperation,
  createCreatorProject,
  inspectCreatorProject,
  type CardContentId,
  type CreatorAssetId,
  type CreatorOperation,
  type CreatorProject,
  type CreatorRuntime,
  type FieldId,
  type NewCreatorTemplate,
  type TemplateId,
  type UpdateCreatorTemplateInput,
} from '../../src/creator'

const PROJECT_ID = '30000000-0000-4000-8000-000000000001'
const CARD_A = '30000000-0000-4000-8000-000000000002'
const CARD_B = '30000000-0000-4000-8000-000000000003'
const TEMPLATE_A = '30000000-0000-4000-8000-000000000004'
const FIELD_A1 = '30000000-0000-4000-8000-000000000005'
const FIELD_A2 = '30000000-0000-4000-8000-000000000006'
const TEMPLATE_B = '30000000-0000-4000-8000-000000000007'
const FIELD_B1 = '30000000-0000-4000-8000-000000000008'
const ASSET_1 = '30000000-0000-4000-8000-000000000009'
const ASSET_2 = '30000000-0000-4000-8000-00000000000a'
const NEW_FIELD = '30000000-0000-4000-8000-00000000000b'
const UNKNOWN = '30000000-0000-4000-8000-0000000000ff'
const NOW = new Date('2026-09-04T00:00:00.000Z')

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

function apply(
  state: CreatorProject,
  operation: CreatorOperation,
  ...ids: string[]
): CreatorProject {
  const result = applyCreatorOperation(state, operation, ids.length ? runtime(...ids) : {})
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
  return result.state
}

function textField(name: string) {
  return {
    name,
    bounds: { x: 20, y: 20, width: 200, height: 40 },
    style: {
      fontSize: 20,
      minFontSize: 10,
      fontFamily: 'sans-serif',
      fontWeight: 400,
      color: '#000000',
      horizontalAlign: 'left' as const,
      verticalAlign: 'top' as const,
      wrap: true,
      autoShrink: true,
    },
  }
}

function templateInput(fieldNames: string[] = ['Cost']): NewCreatorTemplate {
  return {
    name: 'Standard',
    canvas: { width: 744, height: 1039, backgroundColor: '#ffffff' },
    imageSlot: { bounds: { x: 20, y: 20, width: 700, height: 500 }, fit: 'cover' },
    nameField: null,
    textFields: fieldNames.map(textField),
  }
}

function baseProject(): CreatorProject {
  let state = createCreatorProject({ creatorVersion: '0.5.0' }, runtime(PROJECT_ID))
  state = apply(state, { type: 'addTemplate', template: templateInput(['Cost', 'Power']) }, TEMPLATE_A, FIELD_A1, FIELD_A2)
  state = apply(state, { type: 'addTemplate', template: templateInput(['Rarity']) }, TEMPLATE_B, FIELD_B1)
  state = apply(state, { type: 'addCardContent' }, CARD_A)
  state = apply(state, { type: 'addCardContent' }, CARD_B)
  state = apply(state, {
    type: 'registerAsset',
    fileName: 'a.png',
    mediaType: 'image/png',
    hash: 'a'.repeat(64),
  }, ASSET_1)
  state = apply(state, {
    type: 'registerAsset',
    fileName: 'b.jpg',
    mediaType: 'image/jpeg',
    hash: 'b'.repeat(64),
  }, ASSET_2)
  return state
}

function expectAtomicFailure(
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

const cardA = CARD_A as CardContentId
const templateA = TEMPLATE_A as TemplateId
const templateB = TEMPLATE_B as TemplateId
const fieldA1 = FIELD_A1 as FieldId
const fieldB1 = FIELD_B1 as FieldId
const asset1 = ASSET_1 as CreatorAssetId

describe('setCardImageAsset', () => {
  it('sets and clears a Card image reference', () => {
    let state = apply(baseProject(), { type: 'setCardImageAsset', cardContentId: cardA, imageAssetId: asset1 })
    expect(state.cardContents[CARD_A].imageAssetId).toBe(ASSET_1)
    expect(inspectCreatorProject(state)).toEqual([])

    state = apply(state, { type: 'setCardImageAsset', cardContentId: cardA, imageAssetId: null })
    expect(state.cardContents[CARD_A].imageAssetId).toBeNull()
  })

  it('rejects an unknown Asset id atomically', () => {
    expectAtomicFailure(
      baseProject(),
      { type: 'setCardImageAsset', cardContentId: cardA, imageAssetId: UNKNOWN as CreatorAssetId },
      'INVALID_ASSET',
    )
  })

  it('rejects an unknown Card atomically', () => {
    expectAtomicFailure(
      baseProject(),
      { type: 'setCardImageAsset', cardContentId: UNKNOWN as CardContentId, imageAssetId: asset1 },
      'CARD_CONTENT_NOT_FOUND',
    )
  })

  it('reports NO_STATE_CHANGE when the reference already matches', () => {
    const state = apply(baseProject(), { type: 'setCardImageAsset', cardContentId: cardA, imageAssetId: asset1 })
    expectAtomicFailure(
      state,
      { type: 'setCardImageAsset', cardContentId: cardA, imageAssetId: asset1 },
      'NO_STATE_CHANGE',
    )
  })
})

describe('setCardTemplate', () => {
  it('binds a Template and keeps the selection consistent', () => {
    const state = apply(baseProject(), { type: 'setCardTemplate', cardContentId: cardA, templateId: templateA })
    const card = state.cardContents[CARD_A]
    expect(card.useTemplate).toBe(true)
    expect(card.templateId).toBe(TEMPLATE_A)
    expect(card.customLayout).toBeNull()
    expect(inspectCreatorProject(state)).toEqual([])
  })

  it('returns to the no-layout state with null', () => {
    let state = apply(baseProject(), { type: 'setCardTemplate', cardContentId: cardA, templateId: templateA })
    state = apply(state, { type: 'setCardTemplate', cardContentId: cardA, templateId: null })
    const card = state.cardContents[CARD_A]
    expect(card.useTemplate).toBe(false)
    expect(card.templateId).toBeNull()
    expect(card.customLayout).toBeNull()
  })

  it('keeps Card Field values when switching to another layout (Model v2 — Project-scoped)', () => {
    let state = apply(baseProject(), { type: 'setCardTemplate', cardContentId: cardA, templateId: templateA })
    state = apply(state, { type: 'setCardFieldValue', cardContentId: cardA, fieldId: fieldA1, value: '5' })
    expect(state.cardContents[CARD_A].fields[FIELD_A1]).toBe('5')

    state = apply(state, { type: 'setCardTemplate', cardContentId: cardA, templateId: templateB })
    expect(state.cardContents[CARD_A].fields[FIELD_A1]).toBe('5')
    expect(inspectCreatorProject(state)).toEqual([])
  })

  it('rejects an unknown Template atomically', () => {
    expectAtomicFailure(
      baseProject(),
      { type: 'setCardTemplate', cardContentId: cardA, templateId: UNKNOWN as TemplateId },
      'TEMPLATE_NOT_FOUND',
    )
  })

  it('reports NO_STATE_CHANGE when the selection is unchanged', () => {
    const state = apply(baseProject(), { type: 'setCardTemplate', cardContentId: cardA, templateId: templateA })
    expectAtomicFailure(
      state,
      { type: 'setCardTemplate', cardContentId: cardA, templateId: templateA },
      'NO_STATE_CHANGE',
    )
  })
})

describe('setCardFieldValue', () => {
  function withTemplate(): CreatorProject {
    return apply(baseProject(), { type: 'setCardTemplate', cardContentId: cardA, templateId: templateA })
  }

  it('stores a value under the stable fieldId', () => {
    const state = apply(withTemplate(), {
      type: 'setCardFieldValue',
      cardContentId: cardA,
      fieldId: fieldA1,
      value: '3',
    })
    expect(state.cardContents[CARD_A].fields[FIELD_A1]).toBe('3')
    expect(Object.keys(state.cardContents[CARD_A].fields)).toEqual([FIELD_A1])
    expect(inspectCreatorProject(state)).toEqual([])
  })

  it('accepts any Project Field even if the active layout does not place it (Model v2)', () => {
    const state = apply(withTemplate(), {
      type: 'setCardFieldValue',
      cardContentId: cardA,
      fieldId: fieldB1,
      value: 'x',
    })
    expect(state.cardContents[CARD_A].fields[FIELD_B1]).toBe('x')
    expect(inspectCreatorProject(state)).toEqual([])
  })

  it('rejects a fieldId that is not a Project Field', () => {
    expectAtomicFailure(
      withTemplate(),
      { type: 'setCardFieldValue', cardContentId: cardA, fieldId: NEW_FIELD as FieldId, value: 'x' },
      'INVALID_CARD_FIELD',
    )
  })

  it('accepts a Project Field value even when the Card has no layout (Model v2)', () => {
    const state = apply(baseProject(), {
      type: 'setCardFieldValue',
      cardContentId: cardA,
      fieldId: fieldA1,
      value: 'x',
    })
    expect(state.cardContents[CARD_A].fields[FIELD_A1]).toBe('x')
    expect(inspectCreatorProject(state)).toEqual([])
  })

  it('reports NO_STATE_CHANGE for the same value', () => {
    const state = apply(withTemplate(), {
      type: 'setCardFieldValue',
      cardContentId: cardA,
      fieldId: fieldA1,
      value: '3',
    })
    expectAtomicFailure(
      state,
      { type: 'setCardFieldValue', cardContentId: cardA, fieldId: fieldA1, value: '3' },
      'NO_STATE_CHANGE',
    )
  })
})

describe('updateTemplate', () => {
  function withBoundCard(): CreatorProject {
    let state = apply(baseProject(), { type: 'setCardTemplate', cardContentId: cardA, templateId: templateA })
    state = apply(state, { type: 'setCardFieldValue', cardContentId: cardA, fieldId: fieldA1, value: '7' })
    return state
  }

  function updateInput(over: Partial<UpdateCreatorTemplateInput> = {}): UpdateCreatorTemplateInput {
    return {
      name: 'Standard',
      canvas: { width: 744, height: 1039, backgroundColor: '#ffffff' },
      imageSlot: { bounds: { x: 20, y: 20, width: 700, height: 500 }, fit: 'cover' },
      nameField: null,
      textFields: [
        { fieldId: fieldA1, ...textField('Cost') },
        { fieldId: FIELD_A2 as FieldId, ...textField('Power') },
      ],
      ...over,
    }
  }

  it('edits canvas/name while preserving kept fieldIds and their Card values', () => {
    const state = apply(withBoundCard(), {
      type: 'updateTemplate',
      templateId: templateA,
      template: updateInput({ name: 'Renamed', canvas: { width: 800, height: 1100, backgroundColor: null } }),
    })
    expect(state.templates[TEMPLATE_A].name).toBe('Renamed')
    expect(state.templates[TEMPLATE_A].canvas).toEqual({ width: 800, height: 1100, backgroundColor: null })
    expect(state.templates[TEMPLATE_A].textFields.map((f) => f.fieldId)).toEqual([FIELD_A1, FIELD_A2])
    expect(state.cardContents[CARD_A].fields[FIELD_A1]).toBe('7')
    expect(inspectCreatorProject(state)).toEqual([])
  })

  it('adds a new text field with a generated UUID v4', () => {
    const state = apply(
      withBoundCard(),
      {
        type: 'updateTemplate',
        templateId: templateA,
        template: updateInput({
          textFields: [
            { fieldId: fieldA1, ...textField('Cost') },
            { fieldId: FIELD_A2 as FieldId, ...textField('Power') },
            { ...textField('Type') },
          ],
        }),
      },
      NEW_FIELD,
    )
    expect(state.templates[TEMPLATE_A].textFields.map((f) => f.fieldId)).toEqual([
      FIELD_A1,
      FIELD_A2,
      NEW_FIELD,
    ])
  })

  it('keeps Card Field values when a placement is removed from the Template (Model v2)', () => {
    const state = apply(withBoundCard(), {
      type: 'updateTemplate',
      templateId: templateA,
      template: updateInput({ textFields: [{ fieldId: FIELD_A2 as FieldId, ...textField('Power') }] }),
    })
    expect(state.templates[TEMPLATE_A].textFields.map((f) => f.fieldId)).toEqual([FIELD_A2])
    // The FIELD_A1 placement is gone, but the Project Field and its Card value remain.
    expect(state.cardContents[CARD_A].fields[FIELD_A1]).toBe('7')
    expect(state.fieldDefinitions.some((definition) => definition.fieldId === FIELD_A1)).toBe(true)
    expect(inspectCreatorProject(state)).toEqual([])
  })

  it('rejects invalid geometry atomically', () => {
    expectAtomicFailure(
      withBoundCard(),
      {
        type: 'updateTemplate',
        templateId: templateA,
        template: updateInput({ canvas: { width: -1, height: 10, backgroundColor: '#fff' } }),
      },
      'INVARIANT_VIOLATION',
    )
  })

  it('rejects an unknown Template atomically', () => {
    expectAtomicFailure(
      baseProject(),
      { type: 'updateTemplate', templateId: UNKNOWN as TemplateId, template: updateInput() },
      'TEMPLATE_NOT_FOUND',
    )
  })

  it('reports NO_STATE_CHANGE for an identical definition', () => {
    expectAtomicFailure(
      baseProject(),
      { type: 'updateTemplate', templateId: templateA, template: updateInput() },
      'NO_STATE_CHANGE',
    )
  })

  it('returns a deeply frozen state', () => {
    const result = applyCreatorOperation(withBoundCard(), {
      type: 'updateTemplate',
      templateId: templateA,
      template: updateInput({ name: 'Frozen' }),
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(Object.isFrozen(result.state)).toBe(true)
    expect(Object.isFrozen(result.state.templates[TEMPLATE_A])).toBe(true)
    expect(Object.isFrozen(result.state.templates[TEMPLATE_A].textFields[0])).toBe(true)
  })
})
