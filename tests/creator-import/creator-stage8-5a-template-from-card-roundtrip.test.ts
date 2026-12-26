import { describe, expect, it } from 'vitest'
import {
  applyCreatorOperation,
  createCreatorProject,
  type CreatorOperation,
  type CreatorProject,
  type CreatorRuntime,
  type NewCreatorTemplate,
} from '../../src/creator'
import { serializeCgnlp } from '../../src/creator-export'
import { importCgnlp } from '../../src/creator-import'

/**
 * Stage 8-5A (§53) — a Template built from a Card with `createTemplateFromCard`
 * is a plain `CreatorTemplate`; it must survive a `.cgnlp` save + reload with no
 * special handling and no format-version bump.
 */

const PROJECT_ID = '85a01111-0000-4000-8000-000000000001'
const TEMPLATE_A = '85a01111-0000-4000-8000-000000000002'
const FIELD_A = '85a01111-0000-4000-8000-000000000003'
const CARD_A = '85a01111-0000-4000-8000-000000000004'
const NEW_TEMPLATE = '85a01111-0000-4000-8000-0000000000a1'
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

const TEMPLATE_INPUT: NewCreatorTemplate = {
  name: 'Base',
  canvas: { width: 640, height: 900, backgroundColor: '#fefefe' },
  imageSlot: { bounds: { x: 12, y: 12, width: 616, height: 500 }, fit: 'contain' },
  nameField: { bounds: { x: 12, y: 520, width: 616, height: 60 }, style: STYLE },
  textFields: [{ name: 'Cost', bounds: { x: 12, y: 600, width: 300, height: 40 }, style: STYLE }],
}

it('round-trips a Card-derived Template through .cgnlp save + reload', async () => {
  let state = createCreatorProject({ creatorVersion: '0.8.5' }, runtime(PROJECT_ID))
  state = apply(state, { type: 'addTemplate', template: TEMPLATE_INPUT }, TEMPLATE_A, FIELD_A)
  state = apply(state, { type: 'addCardContent' }, CARD_A)
  state = apply(state, {
    type: 'setCardTemplate',
    cardContentId: CARD_A as never,
    templateId: TEMPLATE_A as never,
  })
  state = apply(
    state,
    { type: 'createTemplateFromCard', cardContentId: CARD_A as never, name: '保存されるテンプレート' },
    NEW_TEMPLATE,
  )

  const serialized = await serializeCgnlp(state, {
    creatorVersion: '0.8.5',
    resolveAssetBytes: () => undefined,
    now: () => NOW,
    requestedProjectName: 'Stage 8-5A round trip',
  })
  expect(serialized.ok).toBe(true)
  if (!serialized.ok) return

  const imported = await importCgnlp(serialized.bytes)
  expect(imported.ok).toBe(true)
  if (!imported.ok) return

  const reloaded = imported.project.templates[NEW_TEMPLATE]
  expect(reloaded).toBeDefined()
  expect(reloaded.name).toBe('保存されるテンプレート')
  expect(reloaded.canvas).toEqual(state.templates[NEW_TEMPLATE].canvas)
  expect(reloaded.imageSlot).toEqual(state.templates[NEW_TEMPLATE].imageSlot)
  expect(reloaded.nameField).toEqual(state.templates[NEW_TEMPLATE].nameField)
  expect(reloaded.textFields.map((f) => f.fieldId)).toEqual([FIELD_A])
  expect(imported.project.formatVersion).toBe(state.formatVersion)
})

describe('Stage 8-5A round-trip — independence from the source', () => {
  it('keeps the reloaded derived Template even if the source Card changes before save', async () => {
    let state = createCreatorProject({ creatorVersion: '0.8.5' }, runtime(PROJECT_ID))
    state = apply(state, { type: 'addTemplate', template: TEMPLATE_INPUT }, TEMPLATE_A, FIELD_A)
    state = apply(state, { type: 'addCardContent' }, CARD_A)
    state = apply(state, {
      type: 'setCardTemplate',
      cardContentId: CARD_A as never,
      templateId: TEMPLATE_A as never,
    })
    state = apply(
      state,
      { type: 'createTemplateFromCard', cardContentId: CARD_A as never, name: 'Derived' },
      NEW_TEMPLATE,
    )
    // Detach the source Card from any Template after the capture.
    state = apply(state, {
      type: 'setCardTemplate',
      cardContentId: CARD_A as never,
      templateId: null,
    })

    const serialized = await serializeCgnlp(state, {
      creatorVersion: '0.8.5',
      resolveAssetBytes: () => undefined,
      now: () => NOW,
    })
    expect(serialized.ok).toBe(true)
    if (!serialized.ok) return
    const imported = await importCgnlp(serialized.bytes)
    expect(imported.ok).toBe(true)
    if (!imported.ok) return

    expect(imported.project.templates[NEW_TEMPLATE].canvas).toEqual(TEMPLATE_INPUT.canvas)
    expect(imported.project.cardContents[CARD_A].templateId).toBeNull()
  })
})
