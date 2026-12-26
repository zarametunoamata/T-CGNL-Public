import { describe, expect, it } from 'vitest'
import {
  applyCreatorOperation,
  createCreatorProject,
  inspectCreatorProject,
  type CreatorOperation,
  type CreatorProject,
  type CreatorRuntime,
  type FieldId,
  type NewCreatorTemplate,
  type TemplateId,
} from '../../src/creator'
import { freezeCreatorProject } from '../../src/creator/model'

const PROJECT_ID = '50000000-0000-4000-8000-000000000001'
const CARD_A = '50000000-0000-4000-8000-000000000002'
const TEMPLATE_A = '50000000-0000-4000-8000-000000000003'
const FIELD_A = '50000000-0000-4000-8000-000000000004'
const CARD_B = '50000000-0000-4000-8000-000000000005'
const FIELD_X = '50000000-0000-4000-8000-000000000006'
const UNKNOWN = '50000000-0000-4000-8000-0000000000ff'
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
  return createCreatorProject({ creatorVersion: '0.8.1' }, runtime(PROJECT_ID))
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
    name: 'T',
    canvas: { width: 744, height: 1039, backgroundColor: '#ffffff' },
    imageSlot: null,
    nameField: null,
    textFields: fieldNames.map((name) => ({
      name,
      bounds: { x: 10, y: 10, width: 200, height: 40 },
      style: STYLE,
    })),
  }
}

/** newProject + one Template ("Cost" field) applied to one Card. */
function boundProject(): CreatorProject {
  let state = apply(newProject(), { type: 'addTemplate', template: templateInput(['Cost']) }, TEMPLATE_A, FIELD_A)
  state = apply(state, { type: 'addCardContent' }, CARD_A)
  state = apply(state, { type: 'setCardTemplate', cardContentId: CARD_A as never, templateId: TEMPLATE_A as never })
  return state
}

describe('Model v2 — Project Fields', () => {
  it('the empty project is v2 with no Fields and no default Template', () => {
    const project = newProject()
    expect(project.formatVersion).toBe(2)
    expect(project.fieldDefinitions).toEqual([])
    expect(project.defaultTemplateId).toBeNull()
    expect(inspectCreatorProject(project)).toEqual([])
  })

  it('addFieldDefinition adds a standalone Project Field', () => {
    const state = apply(newProject(), { type: 'addFieldDefinition', label: 'メモ' }, FIELD_X)
    expect(state.fieldDefinitions).toEqual([{ fieldId: FIELD_X, label: 'メモ' }])
    expect(inspectCreatorProject(state)).toEqual([])
  })

  it('addTemplate promotes each text field label to a Project Field', () => {
    const state = apply(
      newProject(),
      { type: 'addTemplate', template: templateInput(['Cost', 'Effect']) },
      TEMPLATE_A,
      FIELD_A,
      FIELD_X,
    )
    expect(state.fieldDefinitions).toEqual([
      { fieldId: FIELD_A, label: 'Cost' },
      { fieldId: FIELD_X, label: 'Effect' },
    ])
    expect(state.templates[TEMPLATE_A].textFields.map((f) => f.fieldId)).toEqual([FIELD_A, FIELD_X])
    expect(state.templates[TEMPLATE_A].textFields[0]).not.toHaveProperty('name')
  })

  it('renameFieldDefinition keeps the fieldId and every reference', () => {
    let state = boundProject()
    state = apply(state, { type: 'setCardFieldValue', cardContentId: CARD_A as never, fieldId: FIELD_A as never, value: '3' })
    state = apply(state, { type: 'renameFieldDefinition', fieldId: FIELD_A as never, label: 'コスト' })

    expect(state.fieldDefinitions).toEqual([{ fieldId: FIELD_A, label: 'コスト' }])
    expect(state.templates[TEMPLATE_A].textFields[0].fieldId).toBe(FIELD_A)
    expect(state.cardContents[CARD_A].fields[FIELD_A]).toBe('3')
    expect(inspectCreatorProject(state)).toEqual([])
  })

  it('a Card keeps a Project Field value even with no active layout', () => {
    let state = apply(newProject(), { type: 'addFieldDefinition', label: 'Note' }, FIELD_X)
    state = apply(state, { type: 'addCardContent' }, CARD_A)
    state = apply(state, { type: 'setCardFieldValue', cardContentId: CARD_A as never, fieldId: FIELD_X as never, value: 'kept' })
    expect(state.cardContents[CARD_A].useTemplate).toBe(false)
    expect(state.cardContents[CARD_A].fields[FIELD_X]).toBe('kept')
    expect(inspectCreatorProject(state)).toEqual([])
  })

  it('setCardFieldValue rejects a fieldId that is not a Project Field', () => {
    expectFailure(
      boundProject(),
      { type: 'setCardFieldValue', cardContentId: CARD_A as never, fieldId: UNKNOWN as never, value: 'x' },
      'INVALID_CARD_FIELD',
    )
  })

  it('two Templates may place the same Project Field', () => {
    let state = apply(newProject(), { type: 'addFieldDefinition', label: 'Shared' }, FIELD_X)
    const template = state.templates
    void template
    // Hand-build a second Template that reuses FIELD_X (allowed in v2).
    const layout = {
      canvas: { width: 744, height: 1039, backgroundColor: '#ffffff' },
      imageSlot: null,
      nameField: null,
      textFields: [{ fieldId: FIELD_X as FieldId, bounds: { x: 0, y: 0, width: 10, height: 10 }, style: STYLE }],
    }
    state = freezeCreatorProject({
      ...state,
      templates: {
        ...state.templates,
        [TEMPLATE_A]: { ...layout, templateId: TEMPLATE_A as TemplateId, name: 'A' },
        [CARD_B]: { ...layout, templateId: CARD_B as TemplateId, name: 'B' },
      },
    })
    expect(inspectCreatorProject(state)).toEqual([])
  })

  it('validation flags a Template placement of an unknown Project Field', () => {
    const state = boundProject()
    const invalid = freezeCreatorProject({
      ...state,
      templates: {
        ...state.templates,
        [TEMPLATE_A]: {
          ...state.templates[TEMPLATE_A],
          textFields: [
            {
              fieldId: UNKNOWN as FieldId,
              bounds: { x: 0, y: 0, width: 10, height: 10 },
              style: STYLE,
            },
          ],
        },
      },
    })
    expect(inspectCreatorProject(invalid).map((v) => v.code)).toContain('MISSING_FIELD_DEFINITION')
  })
})

describe('Model v2 — default Template', () => {
  it('setDefaultTemplate accepts an existing Template and null', () => {
    let state = apply(newProject(), { type: 'addTemplate', template: templateInput([]) }, TEMPLATE_A)
    state = apply(state, { type: 'setDefaultTemplate', templateId: TEMPLATE_A as never })
    expect(state.defaultTemplateId).toBe(TEMPLATE_A)
    state = apply(state, { type: 'setDefaultTemplate', templateId: null })
    expect(state.defaultTemplateId).toBeNull()
  })

  it('setDefaultTemplate rejects an unknown Template', () => {
    expectFailure(
      newProject(),
      { type: 'setDefaultTemplate', templateId: UNKNOWN as never },
      'TEMPLATE_NOT_FOUND',
    )
  })

  it('validation rejects a defaultTemplateId that is not a registered Template', () => {
    const invalid = freezeCreatorProject({ ...newProject(), defaultTemplateId: UNKNOWN as TemplateId })
    expect(inspectCreatorProject(invalid).map((v) => v.code)).toContain('INVALID_DEFAULT_TEMPLATE')
  })

  it('deleting the default Template resets defaultTemplateId to null (never re-points)', () => {
    let state = apply(newProject(), { type: 'addTemplate', template: templateInput([]) }, TEMPLATE_A)
    state = apply(state, { type: 'addTemplate', template: templateInput([]) }, CARD_B) // a second Template id
    state = apply(state, { type: 'setDefaultTemplate', templateId: TEMPLATE_A as never })
    state = apply(state, { type: 'deleteTemplate', templateId: TEMPLATE_A as never })
    expect(state.defaultTemplateId).toBeNull()
    expect(Object.keys(state.templates)).toEqual([CARD_B])
  })

  it('addCardContent applies the default Template when one is set', () => {
    let state = apply(newProject(), { type: 'addTemplate', template: templateInput(['Cost']) }, TEMPLATE_A, FIELD_A)
    state = apply(state, { type: 'setDefaultTemplate', templateId: TEMPLATE_A as never })
    state = apply(state, { type: 'addCardContent' }, CARD_A)
    const card = state.cardContents[CARD_A]
    expect(card.useTemplate).toBe(true)
    expect(card.templateId).toBe(TEMPLATE_A)
    expect(card.customLayout).toBeNull()
    expect(card.name).toBe('')
    expect(card.imageAssetId).toBeNull()
    expect(card.fields).toEqual({})
    expect(state.deck.entries[CARD_A].count).toBe(0)
    expect(inspectCreatorProject(state)).toEqual([])
  })

  it('addCardContent leaves a Card template-free when there is no default', () => {
    let state = apply(newProject(), { type: 'addTemplate', template: templateInput([]) }, TEMPLATE_A)
    state = apply(state, { type: 'addCardContent' }, CARD_A)
    const card = state.cardContents[CARD_A]
    expect(card.useTemplate).toBe(false)
    expect(card.templateId).toBeNull()
    expect(card.customLayout).toBeNull()
  })
})
