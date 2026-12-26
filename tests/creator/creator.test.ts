import { readdirSync, readFileSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  applyCreatorOperation,
  asCardContentId,
  asCreatorAssetId,
  asTemplateId,
  createCreatorProject,
  inspectCreatorProject,
  isCreatorProjectValid,
  isUuidV4,
  type CreatorOperation,
  type CreatorOperationResult,
  type CreatorOperationSuccess,
  type CreatorProject,
  type CreatorRuntime,
  type NewCreatorTemplate,
} from '../../src/creator'
import { freezeCreatorProject } from '../../src/creator/model'

const PROJECT_ID = '00000000-0000-4000-8000-000000000001'
const CARD_A = '00000000-0000-4000-8000-000000000002'
const CARD_B = '00000000-0000-4000-8000-000000000003'
const TEMPLATE_ID = '00000000-0000-4000-8000-000000000004'
const FIELD_ID = '00000000-0000-4000-8000-000000000005'
const ASSET_ID = '00000000-0000-4000-8000-000000000006'
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000099'
const NOW = new Date('2026-09-03T12:34:56.000Z')

function runtime(...ids: string[]): Partial<CreatorRuntime> {
  let index = 0
  return {
    createUuid: () => {
      const id = ids[index]
      index += 1
      if (!id) throw new Error('Test UUID queue exhausted')
      return id
    },
    now: () => NOW,
  }
}

function newProject(): CreatorProject {
  return createCreatorProject({ creatorVersion: '1.1.0' }, runtime(PROJECT_ID))
}

function expectSuccess(result: CreatorOperationResult): CreatorOperationSuccess {
  expect(result.ok).toBe(true)
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
  return result
}

function applySuccess(
  state: CreatorProject,
  operation: CreatorOperation,
  ...ids: string[]
): CreatorOperationSuccess {
  return expectSuccess(applyCreatorOperation(state, operation, ids.length ? runtime(...ids) : {}))
}

function projectWithCards(): CreatorProject {
  const first = applySuccess(newProject(), { type: 'addCardContent' }, CARD_A).state
  return applySuccess(first, { type: 'addCardContent' }, CARD_B).state
}

function projectWithTemplateAndCard(): CreatorProject {
  let state = applySuccess(
    newProject(),
    { type: 'addTemplate', template: template() },
    TEMPLATE_ID,
    FIELD_ID,
  ).state
  state = applySuccess(state, { type: 'addCardContent' }, CARD_A).state
  return state
}

function template(textFieldCount = 1): NewCreatorTemplate {
  return {
    name: 'Default',
    canvas: { width: 630, height: 880, backgroundColor: '#ffffff' },
    imageSlot: {
      bounds: { x: 20, y: 20, width: 590, height: 500 },
      fit: 'cover',
    },
    nameField: null,
    textFields: Array.from({ length: textFieldCount }, (_, index) => ({
      name: `Field ${index + 1}`,
      bounds: { x: 20, y: 540 + index * 20, width: 590, height: 18 },
      style: {
        fontSize: 16,
        minFontSize: 10,
        fontFamily: 'sans-serif',
        fontWeight: 400,
        color: '#111111',
        horizontalAlign: 'left',
        verticalAlign: 'top',
        wrap: true,
        autoShrink: true,
      },
    })),
  }
}

function violationCodes(project: CreatorProject): string[] {
  return inspectCreatorProject(project).map((violation) => violation.code)
}

function expectDeepFrozen(value: unknown, seen = new Set<object>()): void {
  if (value === null || typeof value !== 'object' || seen.has(value)) return
  seen.add(value)
  expect(Object.isFrozen(value)).toBe(true)
  for (const nested of Object.values(value as Record<string, unknown>)) {
    expectDeepFrozen(nested, seen)
  }
}

function expectAtomicFailure(
  state: CreatorProject,
  operation: CreatorOperation,
  expectedCode: string,
  ...ids: string[]
): void {
  const before = JSON.stringify(state)
  const result = applyCreatorOperation(state, operation, ids.length ? runtime(...ids) : {})
  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.error.code).toBe(expectedCode)
  expect(result.state).toBe(state)
  expect(JSON.stringify(state)).toBe(before)
}

describe('Creator Project creation', () => {
  it('creates the specified empty Stage 1 project state', () => {
    const project = newProject()

    expect(project).toMatchObject({
      formatVersion: 2,
      projectId: PROJECT_ID,
      projectName: null,
      createdAt: NOW.toISOString(),
      updatedAt: null,
      creatorVersion: '1.1.0',
      revision: 1,
      notes: '',
      defaultTemplateId: null,
      cardOrder: [],
    })
    expect(project.fieldDefinitions).toEqual([])
    expect(Object.keys(project.cardContents)).toEqual([])
    expect(Object.keys(project.assets)).toEqual([])
    expect(Object.keys(project.templates)).toEqual([])
    expect(project.deck).toEqual({ entries: {}, order: [] })
  })

  it('uses and validates UUID v4 identifiers', () => {
    expect(isUuidV4(newProject().projectId)).toBe(true)
    expect(isUuidV4('00000000-0000-3000-8000-000000000001')).toBe(false)
    expect(() => asCardContentId('card-1')).toThrow('UUID v4')
  })

  it('rejects a non-v4 project ID produced by the runtime', () => {
    expect(() =>
      createCreatorProject({ creatorVersion: '1.1.0' }, runtime('not-a-uuid')),
    ).toThrow('Project UUID v4')
  })

  it('returns a deeply frozen valid initial state', () => {
    const project = newProject()
    expectDeepFrozen(project)
    expect(inspectCreatorProject(project)).toEqual([])
    expect(isCreatorProjectValid(project)).toBe(true)
  })
})

describe('CardContent lifecycle', () => {
  it('adds a blank CardContent, matching count-zero DeckEntry, and cardOrder entry', () => {
    const input = newProject()
    const result = applySuccess(input, { type: 'addCardContent' }, CARD_A)

    expect(result.outcome).toEqual({ type: 'cardContentAdded', cardContentId: CARD_A })
    expect(result.state.cardContents[CARD_A]).toEqual({
      cardContentId: CARD_A,
      name: '',
      imageAssetId: null,
      fields: {},
      templateId: null,
      useTemplate: false,
      customLayout: null,
    })
    expect(result.state.deck.entries[CARD_A]).toEqual({ cardContentId: CARD_A, count: 0 })
    expect(result.state.cardOrder).toEqual([CARD_A])
    expect(result.state.deck.order).toEqual([])
    expect(Object.keys(input.cardContents)).toEqual([])
  })

  it('appends newly added CardContent IDs to management order', () => {
    expect(projectWithCards().cardOrder).toEqual([CARD_A, CARD_B])
  })

  it('atomically rejects a generated ID collision', () => {
    const state = applySuccess(newProject(), { type: 'addCardContent' }, CARD_A).state
    expectAtomicFailure(state, { type: 'addCardContent' }, 'ID_GENERATION_FAILED', CARD_A)
  })

  it('deletes CardContent, DeckEntry, all deck occurrences, and cardOrder together', () => {
    let state = projectWithCards()
    state = applySuccess(
      state,
      { type: 'setDeckEntryCount', cardContentId: asCardContentId(CARD_A), count: 2 },
    ).state
    const result = applySuccess(state, {
      type: 'deleteCardContent',
      cardContentId: asCardContentId(CARD_A),
    })

    expect(Object.hasOwn(result.state.cardContents, CARD_A)).toBe(false)
    expect(Object.hasOwn(result.state.deck.entries, CARD_A)).toBe(false)
    expect(result.state.deck.order).not.toContain(CARD_A)
    expect(result.state.cardOrder).toEqual([CARD_B])
    expect(inspectCreatorProject(result.state)).toEqual([])
  })

  it('does not delete Assets when deleting a CardContent', () => {
    let state = applySuccess(newProject(), { type: 'addCardContent' }, CARD_A).state
    state = applySuccess(
      state,
      { type: 'registerAsset', fileName: 'image.png', mediaType: 'image/png', hash: 'abc' },
      ASSET_ID,
    ).state
    const result = applySuccess(state, {
      type: 'deleteCardContent',
      cardContentId: asCardContentId(CARD_A),
    })
    expect(Object.keys(result.state.assets)).toEqual([ASSET_ID])
  })

  it('atomically rejects deletion of an unknown CardContent', () => {
    const state = newProject()
    expectAtomicFailure(
      state,
      { type: 'deleteCardContent', cardContentId: asCardContentId(UNKNOWN_ID) },
      'CARD_CONTENT_NOT_FOUND',
    )
  })
})

describe('Deck counts and order', () => {
  it('increases count from zero by appending cards to deck bottom', () => {
    const state = projectWithCards()
    const result = applySuccess(state, {
      type: 'setDeckEntryCount',
      cardContentId: asCardContentId(CARD_A),
      count: 2,
    })
    expect(result.state.deck.entries[CARD_A].count).toBe(2)
    expect(result.state.deck.order).toEqual([CARD_A, CARD_A])
  })

  it('inserts increases immediately after the last existing occurrence', () => {
    let state = projectWithCards()
    state = applySuccess(state, {
      type: 'setDeckEntryCount', cardContentId: asCardContentId(CARD_A), count: 2,
    }).state
    state = applySuccess(state, {
      type: 'setDeckEntryCount', cardContentId: asCardContentId(CARD_B), count: 2,
    }).state
    state = applySuccess(state, {
      type: 'reorderDeck',
      cardContentIds: [asCardContentId(CARD_A), asCardContentId(CARD_B), asCardContentId(CARD_A), asCardContentId(CARD_B)],
    }).state

    const result = applySuccess(state, {
      type: 'setDeckEntryCount', cardContentId: asCardContentId(CARD_A), count: 3,
    })
    expect(result.state.deck.order).toEqual([CARD_A, CARD_B, CARD_A, CARD_A, CARD_B])
  })

  it('removes decreases from the last occurrence while preserving other order', () => {
    let state = projectWithCards()
    state = applySuccess(state, {
      type: 'setDeckEntryCount', cardContentId: asCardContentId(CARD_A), count: 3,
    }).state
    state = applySuccess(state, {
      type: 'setDeckEntryCount', cardContentId: asCardContentId(CARD_B), count: 2,
    }).state
    state = applySuccess(state, {
      type: 'reorderDeck',
      cardContentIds: [asCardContentId(CARD_A), asCardContentId(CARD_B), asCardContentId(CARD_A), asCardContentId(CARD_A), asCardContentId(CARD_B)],
    }).state

    const result = applySuccess(state, {
      type: 'setDeckEntryCount', cardContentId: asCardContentId(CARD_A), count: 1,
    })
    expect(result.state.deck.order).toEqual([CARD_A, CARD_B, CARD_B])
  })

  it('allows reducing an adopted card count back to zero', () => {
    let state = projectWithCards()
    state = applySuccess(state, {
      type: 'setDeckEntryCount', cardContentId: asCardContentId(CARD_A), count: 2,
    }).state
    const result = applySuccess(state, {
      type: 'setDeckEntryCount', cardContentId: asCardContentId(CARD_A), count: 0,
    })
    expect(result.state.deck.entries[CARD_A].count).toBe(0)
    expect(result.state.deck.order).toEqual([])
  })

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'atomically rejects invalid count %s',
    (count) => {
      const state = projectWithCards()
      expectAtomicFailure(
        state,
        { type: 'setDeckEntryCount', cardContentId: asCardContentId(CARD_A), count },
        'INVALID_DECK_ENTRY_COUNT',
      )
    },
  )

  it('atomically rejects an unknown count target', () => {
    const state = newProject()
    expectAtomicFailure(
      state,
      { type: 'setDeckEntryCount', cardContentId: asCardContentId(UNKNOWN_ID), count: 1 },
      'CARD_CONTENT_NOT_FOUND',
    )
  })

  it('reorders cardOrder without changing deck.order', () => {
    const state = projectWithCards()
    const result = applySuccess(state, {
      type: 'reorderCardContents',
      cardContentIds: [asCardContentId(CARD_B), asCardContentId(CARD_A)],
    })
    expect(result.state.cardOrder).toEqual([CARD_B, CARD_A])
    expect(result.state.deck.order).toEqual(state.deck.order)
  })

  it('rejects cardOrder duplicates, omissions, and unknown IDs', () => {
    const state = projectWithCards()
    for (const cardContentIds of [
      [asCardContentId(CARD_A), asCardContentId(CARD_A)],
      [asCardContentId(CARD_A)],
      [asCardContentId(CARD_A), asCardContentId(UNKNOWN_ID)],
    ]) {
      expectAtomicFailure(
        state,
        { type: 'reorderCardContents', cardContentIds },
        'INVALID_CARD_ORDER',
      )
    }
  })

  it('reorders duplicate deck entries only when the complete multiset matches counts', () => {
    let state = projectWithCards()
    state = applySuccess(state, {
      type: 'setDeckEntryCount', cardContentId: asCardContentId(CARD_A), count: 2,
    }).state
    state = applySuccess(state, {
      type: 'setDeckEntryCount', cardContentId: asCardContentId(CARD_B), count: 1,
    }).state
    const result = applySuccess(state, {
      type: 'reorderDeck',
      cardContentIds: [asCardContentId(CARD_A), asCardContentId(CARD_B), asCardContentId(CARD_A)],
    })
    expect(result.state.deck.order).toEqual([CARD_A, CARD_B, CARD_A])
    expect(inspectCreatorProject(result.state)).toEqual([])
  })

  it('rejects deck order with missing, extra, or unknown CardContent IDs', () => {
    let state = projectWithCards()
    state = applySuccess(state, {
      type: 'setDeckEntryCount', cardContentId: asCardContentId(CARD_A), count: 1,
    }).state
    for (const cardContentIds of [
      [] as const,
      [asCardContentId(CARD_A), asCardContentId(CARD_A)],
      [asCardContentId(UNKNOWN_ID)],
    ]) {
      expectAtomicFailure(state, { type: 'reorderDeck', cardContentIds }, 'INVALID_DECK_ORDER')
    }
  })
})

describe('Template and Asset lifecycle', () => {
  it('adds a Template and automatically issues UUID v4 IDs for it and each text field', () => {
    const result = applySuccess(
      newProject(),
      { type: 'addTemplate', template: template() },
      TEMPLATE_ID,
      FIELD_ID,
    )
    expect(result.outcome).toEqual({ type: 'templateAdded', templateId: TEMPLATE_ID })
    expect(result.state.templates[TEMPLATE_ID].textFields[0].fieldId).toBe(FIELD_ID)
    expect(isUuidV4(result.state.templates[TEMPLATE_ID].templateId)).toBe(true)
    expect(inspectCreatorProject(result.state)).toEqual([])
  })

  it('accepts the α ver.1 boundary of five Template text fields', () => {
    const generatedIds = Array.from(
      { length: 6 },
      (_, index) => `20000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    )
    const result = applySuccess(
      newProject(),
      { type: 'addTemplate', template: template(5) },
      ...generatedIds,
    )
    expect(Object.values(result.state.templates)[0].textFields).toHaveLength(5)
  })

  it('atomically rejects a Template with more than five text fields in α ver.1', () => {
    const generatedIds = Array.from(
      { length: 7 },
      (_, index) => `10000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    )
    const state = newProject()
    expectAtomicFailure(
      state,
      { type: 'addTemplate', template: template(6) },
      'INVARIANT_VIOLATION',
      ...generatedIds,
    )
  })

  it('deletes an unreferenced Template', () => {
    const state = applySuccess(
      newProject(),
      { type: 'addTemplate', template: template() },
      TEMPLATE_ID,
      FIELD_ID,
    ).state
    const result = applySuccess(state, {
      type: 'deleteTemplate',
      templateId: asTemplateId(TEMPLATE_ID),
    })
    expect(Object.keys(result.state.templates)).toEqual([])
  })

  it('atomically rejects deletion of a referenced Template', () => {
    let state = applySuccess(
      newProject(),
      { type: 'addTemplate', template: template() },
      TEMPLATE_ID,
      FIELD_ID,
    ).state
    state = applySuccess(state, { type: 'addCardContent' }, CARD_A).state
    state = freezeCreatorProject({
      ...state,
      cardContents: {
        ...state.cardContents,
        [CARD_A]: {
          ...state.cardContents[CARD_A],
          templateId: asTemplateId(TEMPLATE_ID),
          useTemplate: true,
        },
      },
    })
    expect(inspectCreatorProject(state)).toEqual([])
    expectAtomicFailure(
      state,
      { type: 'deleteTemplate', templateId: asTemplateId(TEMPLATE_ID) },
      'TEMPLATE_IN_USE',
    )
  })

  it.each(['image/png', 'image/jpeg'] as const)('registers a %s Asset without raw bytes', (mediaType) => {
    const result = applySuccess(
      newProject(),
      { type: 'registerAsset', fileName: 'card-image', mediaType, hash: 'sha-placeholder' },
      ASSET_ID,
    )
    expect(result.state.assets[ASSET_ID]).toEqual({
      assetId: ASSET_ID,
      fileName: 'card-image',
      mediaType,
      hash: 'sha-placeholder',
    })
    expect('bytes' in result.state.assets[ASSET_ID]).toBe(false)
  })

  it('reuses the existing assetId for an identical hash without changing State', () => {
    const state = applySuccess(
      newProject(),
      { type: 'registerAsset', fileName: 'a.png', mediaType: 'image/png', hash: 'same' },
      ASSET_ID,
    ).state
    const result = applySuccess(state, {
      type: 'registerAsset', fileName: 'renamed.jpg', mediaType: 'image/jpeg', hash: 'same',
    })
    expect(result.state).toBe(state)
    expect(result.outcome).toEqual({ type: 'assetRegistered', assetId: ASSET_ID, reused: true })
    expect(Object.keys(result.state.assets)).toHaveLength(1)
  })

  it('rejects WebP and incomplete Asset metadata in the Stage 1 PNG/JPEG boundary', () => {
    const state = newProject()
    expectAtomicFailure(
      state,
      {
        type: 'registerAsset', fileName: 'a.webp', mediaType: 'image/webp', hash: 'hash',
      } as unknown as CreatorOperation,
      'INVALID_ASSET',
    )
    expectAtomicFailure(
      state,
      { type: 'registerAsset', fileName: '', mediaType: 'image/png', hash: '' },
      'INVALID_ASSET',
    )
  })
})

describe('Card layout selection invariants', () => {
  it('accepts a CardContent with no selected layout', () => {
    const state = applySuccess(newProject(), { type: 'addCardContent' }, CARD_A).state
    expect(state.cardContents[CARD_A]).toMatchObject({
      useTemplate: false,
      templateId: null,
      customLayout: null,
    })
    expect(inspectCreatorProject(state)).toEqual([])
  })

  it('accepts a Template only when useTemplate is true', () => {
    const state = projectWithTemplateAndCard()
    const selected = freezeCreatorProject({
      ...state,
      cardContents: {
        ...state.cardContents,
        [CARD_A]: {
          ...state.cardContents[CARD_A],
          fields: { [FIELD_ID]: 'Template value' },
          useTemplate: true,
          templateId: asTemplateId(TEMPLATE_ID),
          customLayout: null,
        },
      },
    })
    expect(inspectCreatorProject(selected)).toEqual([])
  })

  it('accepts an individual customLayout with no templateId', () => {
    const state = projectWithTemplateAndCard()
    const selected = freezeCreatorProject({
      ...state,
      cardContents: {
        ...state.cardContents,
        [CARD_A]: {
          ...state.cardContents[CARD_A],
          fields: { [FIELD_ID]: 'Custom value' },
          useTemplate: false,
          templateId: null,
          customLayout: state.templates[TEMPLATE_ID],
        },
      },
    })
    expect(inspectCreatorProject(selected)).toEqual([])
  })

  it('rejects useTemplate=true without a templateId', () => {
    const state = applySuccess(newProject(), { type: 'addCardContent' }, CARD_A).state
    const invalid = {
      ...state,
      cardContents: {
        ...state.cardContents,
        [CARD_A]: { ...state.cardContents[CARD_A], useTemplate: true },
      },
    }
    expect(violationCodes(invalid)).toContain('INVALID_CARD_LAYOUT_SELECTION')
  })

  it('rejects useTemplate=true with a customLayout', () => {
    const state = projectWithTemplateAndCard()
    const invalid = {
      ...state,
      cardContents: {
        ...state.cardContents,
        [CARD_A]: {
          ...state.cardContents[CARD_A],
          useTemplate: true,
          templateId: asTemplateId(TEMPLATE_ID),
          customLayout: state.templates[TEMPLATE_ID],
        },
      },
    }
    expect(violationCodes(invalid)).toContain('INVALID_CARD_LAYOUT_SELECTION')
  })

  it('rejects templateId-only selection and does not fall back when useTemplate=false', () => {
    const state = projectWithTemplateAndCard()
    const invalid = {
      ...state,
      cardContents: {
        ...state.cardContents,
        [CARD_A]: {
          ...state.cardContents[CARD_A],
          fields: { [FIELD_ID]: 'A Project Field value is allowed regardless of layout in v2' },
          useTemplate: false,
          templateId: asTemplateId(TEMPLATE_ID),
          customLayout: null,
        },
      },
    }
    // Model v2 — the layout selection is still inconsistent, but a Card may
    // hold a value for any Project Field, so there is no UNKNOWN_CARD_FIELD.
    expect(violationCodes(invalid)).toContain('INVALID_CARD_LAYOUT_SELECTION')
  })

  it('rejects retaining templateId alongside an individual customLayout', () => {
    const state = projectWithTemplateAndCard()
    const invalid = {
      ...state,
      cardContents: {
        ...state.cardContents,
        [CARD_A]: {
          ...state.cardContents[CARD_A],
          useTemplate: false,
          templateId: asTemplateId(TEMPLATE_ID),
          customLayout: state.templates[TEMPLATE_ID],
        },
      },
    }
    expect(violationCodes(invalid)).toContain('INVALID_CARD_LAYOUT_SELECTION')
  })

  it('rejects a customLayout whose fieldId is not a UUID v4', () => {
    const state = projectWithTemplateAndCard()
    const layout = state.templates[TEMPLATE_ID]
    const invalid = freezeCreatorProject({
      ...state,
      cardContents: {
        ...state.cardContents,
        [CARD_A]: {
          ...state.cardContents[CARD_A],
          useTemplate: false,
          templateId: null,
          customLayout: {
            ...layout,
            textFields: [
              {
                ...layout.textFields[0],
                fieldId: 'not-a-uuid' as (typeof layout.textFields)[0]['fieldId'],
              },
            ],
          },
        },
      },
    })
    expect(violationCodes(invalid)).toContain('INVALID_CARD_LAYOUT_FIELD_ID')
  })

  it('rejects a customLayout that repeats a fieldId within the same layout', () => {
    const state = projectWithTemplateAndCard()
    const layout = state.templates[TEMPLATE_ID]
    const field = layout.textFields[0]
    const invalid = freezeCreatorProject({
      ...state,
      cardContents: {
        ...state.cardContents,
        [CARD_A]: {
          ...state.cardContents[CARD_A],
          useTemplate: false,
          templateId: null,
          customLayout: { ...layout, textFields: [field, { ...field }] },
        },
      },
    })
    expect(violationCodes(invalid)).toContain('DUPLICATE_CARD_LAYOUT_FIELD_ID')
  })

  it('accepts a valid customLayout and allows sharing a fieldId with the Template', () => {
    const state = projectWithTemplateAndCard()
    const selected = freezeCreatorProject({
      ...state,
      cardContents: {
        ...state.cardContents,
        [CARD_A]: {
          ...state.cardContents[CARD_A],
          fields: { [FIELD_ID]: 'Shared fieldId is allowed across the two layouts' },
          useTemplate: false,
          templateId: null,
          customLayout: state.templates[TEMPLATE_ID],
        },
      },
    })
    expect(inspectCreatorProject(selected)).toEqual([])
  })
})

describe('Creator Project validation and atomicity', () => {
  it('detects missing and orphan DeckEntries', () => {
    const state = projectWithCards()
    const missing = { ...state, deck: { ...state.deck, entries: { [CARD_A]: state.deck.entries[CARD_A] } } }
    const orphan = {
      ...state,
      deck: {
        ...state.deck,
        entries: {
          ...state.deck.entries,
          [UNKNOWN_ID]: { cardContentId: asCardContentId(UNKNOWN_ID), count: 0 },
        },
      },
    }
    expect(violationCodes(missing)).toContain('MISSING_DECK_ENTRY')
    expect(violationCodes(orphan)).toContain('ORPHAN_DECK_ENTRY')
  })

  it('detects non-integer and negative DeckEntry counts', () => {
    const state = projectWithCards()
    for (const count of [-1, 0.5]) {
      const invalid = {
        ...state,
        deck: {
          ...state.deck,
          entries: {
            ...state.deck.entries,
            [CARD_A]: { ...state.deck.entries[CARD_A], count },
          },
        },
      }
      expect(violationCodes(invalid)).toContain('INVALID_DECK_ENTRY_COUNT')
    }
  })

  it('detects cardOrder duplicate, unknown, and missing IDs', () => {
    const state = projectWithCards()
    expect(violationCodes({ ...state, cardOrder: [asCardContentId(CARD_A), asCardContentId(CARD_A)] })).toEqual(
      expect.arrayContaining(['CARD_ORDER_DUPLICATE', 'CARD_ORDER_MISSING_CONTENT']),
    )
    expect(violationCodes({ ...state, cardOrder: [asCardContentId(CARD_A), asCardContentId(UNKNOWN_ID)] })).toEqual(
      expect.arrayContaining(['CARD_ORDER_UNKNOWN_CONTENT', 'CARD_ORDER_MISSING_CONTENT']),
    )
  })

  it('detects unknown deck.order IDs and occurrence/count mismatches', () => {
    const state = projectWithCards()
    expect(violationCodes({ ...state, deck: { ...state.deck, order: [asCardContentId(UNKNOWN_ID)] } })).toEqual(
      expect.arrayContaining(['DECK_ORDER_UNKNOWN_CONTENT']),
    )
    expect(violationCodes({ ...state, deck: { ...state.deck, order: [asCardContentId(CARD_A)] } })).toEqual(
      expect.arrayContaining(['DECK_ORDER_COUNT_MISMATCH']),
    )
  })

  it('detects broken CardContent to Asset and Template references', () => {
    const state = applySuccess(newProject(), { type: 'addCardContent' }, CARD_A).state
    const invalid = {
      ...state,
      cardContents: {
        [CARD_A]: {
          ...state.cardContents[CARD_A],
          imageAssetId: asCreatorAssetId(ASSET_ID),
          templateId: asTemplateId(TEMPLATE_ID),
          useTemplate: true,
        },
      },
    }
    expect(violationCodes(invalid)).toEqual(
      expect.arrayContaining(['MISSING_ASSET_REFERENCE', 'MISSING_TEMPLATE_REFERENCE']),
    )
  })

  it('detects duplicate entity IDs stored under distinct registry keys', () => {
    const state = projectWithCards()
    const invalid = {
      ...state,
      cardContents: {
        ...state.cardContents,
        [UNKNOWN_ID]: state.cardContents[CARD_A],
      },
    }
    expect(violationCodes(invalid)).toEqual(
      expect.arrayContaining(['CARD_CONTENT_KEY_MISMATCH', 'DUPLICATE_CARD_CONTENT_ID']),
    )
  })

  it('detects an ID reused across Creator entity categories', () => {
    let state = applySuccess(newProject(), { type: 'addCardContent' }, CARD_A).state
    state = applySuccess(
      state,
      { type: 'registerAsset', fileName: 'a.png', mediaType: 'image/png', hash: 'hash-a' },
      ASSET_ID,
    ).state
    const invalid = {
      ...state,
      assets: {
        [CARD_A]: { ...state.assets[ASSET_ID], assetId: asCreatorAssetId(CARD_A) },
      },
    }
    expect(violationCodes(invalid)).toContain('DUPLICATE_ID')
  })

  it('detects duplicate Asset hashes in externally constructed State', () => {
    const state = applySuccess(
      newProject(),
      { type: 'registerAsset', fileName: 'a.png', mediaType: 'image/png', hash: 'same' },
      ASSET_ID,
    ).state
    const secondAssetId = asCreatorAssetId(UNKNOWN_ID)
    const invalid = {
      ...state,
      assets: {
        ...state.assets,
        [secondAssetId]: {
          assetId: secondAssetId,
          fileName: 'b.jpg',
          mediaType: 'image/jpeg' as const,
          hash: 'same',
        },
      },
    }
    expect(violationCodes(invalid)).toContain('DUPLICATE_ASSET_HASH')
  })

  it('rejects every operation when the input State already violates invariants', () => {
    const state = projectWithCards()
    const invalid = freezeCreatorProject({
      ...state,
      deck: { ...state.deck, order: [asCardContentId(CARD_A)] },
    })
    expectAtomicFailure(invalid, { type: 'addCardContent' }, 'INVALID_INPUT_STATE', UNKNOWN_ID)
  })

  it('leaves successful operation inputs unchanged and deeply freezes every result', () => {
    const input = newProject()
    const before = JSON.stringify(input)
    const result = applySuccess(input, { type: 'addCardContent' }, CARD_A)
    expect(JSON.stringify(input)).toBe(before)
    expect(result.state).not.toBe(input)
    expectDeepFrozen(result.state)
    expectDeepFrozen(result.outcome)
  })

  it('keeps creation metadata stable across editing operations', () => {
    const input = newProject()
    const result = applySuccess(input, { type: 'addCardContent' }, CARD_A)
    expect(result.state.createdAt).toBe(input.createdAt)
    expect(result.state.updatedAt).toBeNull()
    expect(result.state.revision).toBe(1)
    expect(result.state.creatorVersion).toBe(input.creatorVersion)
  })

  it('accepts a null projectName but rejects a confirmed whitespace-only one', () => {
    expect(inspectCreatorProject(newProject())).toEqual([])
    expect(
      inspectCreatorProject(freezeCreatorProject({ ...newProject(), projectName: 'My Deck' })),
    ).toEqual([])
    for (const projectName of ['', '   ', '\t\n ']) {
      const blank = freezeCreatorProject({ ...newProject(), projectName })
      expect(violationCodes(blank)).toContain('INVALID_PROJECT_NAME')
    }
  })

  it('keeps Creator source independent from Core, React, DOM, and browser APIs', () => {
    const testDirectory = dirname(fileURLToPath(import.meta.url))
    const creatorDirectory = join(testDirectory, '..', '..', 'src', 'creator')
    const files = readdirSync(creatorDirectory).filter((file) => extname(file) === '.ts')
    const source = files.map((file) => readFileSync(join(creatorDirectory, file), 'utf8')).join('\n')

    expect(source).not.toMatch(/from ['"](?:react|react-dom|\.\.\/core)/)
    expect(source).not.toMatch(/\b(?:document|window|HTMLElement|FileReader|Blob|Image)\b/)
  })
})
