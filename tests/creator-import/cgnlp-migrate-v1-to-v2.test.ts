import { TextReader, Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js'
import { describe, expect, it } from 'vitest'
import {
  applyCreatorOperation,
  createCreatorProject,
  type CreatorOperation,
  type CreatorProject,
  type CreatorRuntime,
} from '../../src/creator'
import { serializeCgnlp } from '../../src/creator-export'
import { importCgnlp } from '../../src/creator-import'

const PROJECT_ID = '11111111-0000-4000-8000-000000000001'
const CARD_A = '11111111-0000-4000-8000-000000000002'
const CARD_B = '11111111-0000-4000-8000-000000000003'
const TEMPLATE_A = '11111111-0000-4000-8000-000000000004'
const TEMPLATE_B = '11111111-0000-4000-8000-000000000005'
const FIELD_X = '11111111-0000-4000-8000-000000000006'
const FIELD_Y = '11111111-0000-4000-8000-000000000007'
const NOW = new Date('2026-09-06T00:00:00.000Z')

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
const RECT = { x: 10, y: 10, width: 200, height: 40 }
const CANVAS = { width: 744, height: 1039, backgroundColor: '#ffffff' }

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

async function zipEntries(entries: Readonly<Record<string, string>>): Promise<Uint8Array> {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false })
  for (const [name, contents] of Object.entries(entries)) {
    await writer.add(name, new TextReader(contents), { useWebWorkers: false, level: 0 })
  }
  return writer.close()
}

interface V1TextField {
  readonly fieldId: string
  readonly name: string
}
interface V1Template {
  readonly templateId: string
  readonly name: string
  readonly textFields: readonly V1TextField[]
}
interface V1Card {
  readonly cardContentId: string
  readonly name?: string
  readonly fields?: Readonly<Record<string, string>>
  readonly templateId?: string | null
  readonly useTemplate?: boolean
  readonly customLayout?: { readonly textFields: readonly V1TextField[] } | null
}

function v1Layout(textFields: readonly V1TextField[]): Record<string, unknown> {
  return {
    canvas: CANVAS,
    imageSlot: null,
    nameField: null,
    textFields: textFields.map((field) => ({ ...field, bounds: RECT, style: STYLE })),
  }
}

/** Builds a structurally valid v1 `.cgnlp` (formatVersion 1, no fields.json, labels on textFields). */
async function makeV1Cgnlp(input: {
  readonly templates: readonly V1Template[]
  readonly cards: readonly V1Card[]
}): Promise<Uint8Array> {
  const cardOrder = input.cards.map((card) => card.cardContentId)
  return zipEntries({
    'project.json': JSON.stringify({
      formatVersion: 1,
      projectId: PROJECT_ID,
      projectName: 'Legacy Deck',
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
      creatorVersion: '0.4.0',
      revision: 1,
      notes: '',
    }),
    'templates.json': JSON.stringify({
      templates: input.templates.map((template) => ({
        templateId: template.templateId,
        name: template.name,
        ...v1Layout(template.textFields),
      })),
    }),
    'cards.json': JSON.stringify({
      cardOrder,
      cards: input.cards.map((card) => ({
        cardContentId: card.cardContentId,
        name: card.name ?? '',
        imageAssetId: null,
        fields: card.fields ?? {},
        templateId: card.templateId ?? null,
        useTemplate: card.useTemplate ?? false,
        customLayout: card.customLayout ? v1Layout(card.customLayout.textFields) : null,
      })),
    }),
    'deck.json': JSON.stringify({
      entries: cardOrder.map((cardContentId) => ({ cardContentId, count: 0 })),
      order: [],
    }),
    'assets.json': JSON.stringify({ assets: [] }),
  })
}

describe('.cgnlp v1 -> v2 migration', () => {
  it('migrates a single-Template v1 archive, promoting the label and keeping the Card value', async () => {
    const bytes = await makeV1Cgnlp({
      templates: [{ templateId: TEMPLATE_A, name: 'T', textFields: [{ fieldId: FIELD_X, name: 'コスト' }] }],
      cards: [{ cardContentId: CARD_A, name: 'A', templateId: TEMPLATE_A, useTemplate: true, fields: { [FIELD_X]: '3' } }],
    })
    const result = await importCgnlp(bytes)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.project.formatVersion).toBe(2)
    expect(result.project.defaultTemplateId).toBeNull()
    expect(result.project.fieldDefinitions).toEqual([{ fieldId: FIELD_X, label: 'コスト' }])
    expect(result.project.templates[TEMPLATE_A].textFields[0]).toEqual({
      fieldId: FIELD_X,
      bounds: RECT,
      style: STYLE,
    })
    expect(result.project.cardContents[CARD_A].fields[FIELD_X]).toBe('3')
  })

  it('merges the same fieldId + same label across multiple Templates into one Project Field', async () => {
    const bytes = await makeV1Cgnlp({
      templates: [
        { templateId: TEMPLATE_A, name: 'A', textFields: [{ fieldId: FIELD_X, name: 'Cost' }] },
        { templateId: TEMPLATE_B, name: 'B', textFields: [{ fieldId: FIELD_X, name: 'Cost' }] },
      ],
      cards: [{ cardContentId: CARD_A, templateId: TEMPLATE_A, useTemplate: true }],
    })
    const result = await importCgnlp(bytes)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.project.fieldDefinitions).toEqual([{ fieldId: FIELD_X, label: 'Cost' }])
    expect(result.project.templates[TEMPLATE_A].textFields[0].fieldId).toBe(FIELD_X)
    expect(result.project.templates[TEMPLATE_B].textFields[0].fieldId).toBe(FIELD_X)
  })

  it('Blocking Case 7 — same fieldId + different labels passes v1 validation but fails migration as a conflict', async () => {
    const bytes = await makeV1Cgnlp({
      templates: [
        { templateId: TEMPLATE_A, name: 'A', textFields: [{ fieldId: FIELD_X, name: 'コスト' }] },
        { templateId: TEMPLATE_B, name: 'B', textFields: [{ fieldId: FIELD_X, name: 'cost' }] },
      ],
      cards: [{ cardContentId: CARD_A, templateId: TEMPLATE_A, useTemplate: true }],
    })
    const original = new Uint8Array(bytes) // untouched-source check
    const result = await importCgnlp(bytes)
    expect(result.ok).toBe(false)
    if (result.ok) return
    // Not a v1 structural fault — it is a migration-time conflict.
    expect(result.error.code).toBe('MIGRATION_FIELD_LABEL_CONFLICT')
    // Atomicity — a failed import exposes no project and never rewrites the source bytes.
    expect('project' in result).toBe(false)
    expect([...bytes]).toEqual([...original])
  })

  it('Blocking Case 1 — v1 Template over the 5 text-field limit is rejected by v1 validation (before migration)', async () => {
    const bytes = await makeV1Cgnlp({
      templates: [
        {
          templateId: TEMPLATE_A,
          name: 'Too many',
          textFields: Array.from({ length: 6 }, (_, index) => ({
            fieldId: `11111111-0000-4000-8000-0000000000${(index + 0x10).toString(16)}`,
            name: `Field ${index}`,
          })),
        },
      ],
      cards: [{ cardContentId: CARD_A }],
    })
    const result = await importCgnlp(bytes)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('INVALID_V1_LAYOUT')
    expect(result.error.code).not.toBe('MIGRATION_FAILED')
    expect(result.error.violations?.some((v) => v.code === 'INVALID_TEMPLATE_LAYOUT')).toBe(true)
  })

  it('Blocking Case 2 — a per-layout duplicate fieldId is rejected by v1 validation', async () => {
    const bytes = await makeV1Cgnlp({
      templates: [
        {
          templateId: TEMPLATE_A,
          name: 'Dup',
          textFields: [
            { fieldId: FIELD_X, name: 'Cost' },
            { fieldId: FIELD_X, name: 'Cost again' },
          ],
        },
      ],
      cards: [{ cardContentId: CARD_A }],
    })
    const result = await importCgnlp(bytes)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(['INVALID_V1_LAYOUT', 'INVALID_V1_PROJECT']).toContain(result.error.code)
    expect(result.error.violations?.some((v) => v.code === 'DUPLICATE_TEMPLATE_FIELD_ID')).toBe(true)
  })

  it('Blocking Case 3 — an inconsistent layout selection is rejected by v1 validation', async () => {
    const bytes = await makeV1Cgnlp({
      templates: [{ templateId: TEMPLATE_A, name: 'A', textFields: [{ fieldId: FIELD_X, name: 'Cost' }] }],
      // useTemplate: false but templateId set — an inconsistent v1 selection.
      cards: [{ cardContentId: CARD_A, templateId: TEMPLATE_A, useTemplate: false }],
    })
    const result = await importCgnlp(bytes)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('INVALID_V1_PROJECT')
    expect(result.error.violations?.some((v) => v.code === 'INVALID_CARD_LAYOUT_SELECTION')).toBe(true)
  })

  it('Blocking Case 4 — a Card field value outside its active layout is rejected by v1 validation', async () => {
    const bytes = await makeV1Cgnlp({
      templates: [{ templateId: TEMPLATE_A, name: 'A', textFields: [{ fieldId: FIELD_X, name: 'Cost' }] }],
      cards: [
        {
          cardContentId: CARD_A,
          templateId: TEMPLATE_A,
          useTemplate: true,
          fields: { [FIELD_X]: '1', [FIELD_Y]: 'not placed by the active layout' },
        },
      ],
    })
    const result = await importCgnlp(bytes)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('INVALID_V1_PROJECT')
    expect(result.error.code).not.toBe('MIGRATION_FAILED')
    expect(result.error.violations?.some((v) => v.code === 'UNKNOWN_CARD_FIELD')).toBe(true)
  })

  it('Blocking Case 5 — a customLayout invariant violation is rejected by v1 validation', async () => {
    const bytes = await makeV1Cgnlp({
      templates: [],
      cards: [
        {
          cardContentId: CARD_A,
          useTemplate: false,
          templateId: null,
          customLayout: {
            textFields: [
              { fieldId: FIELD_X, name: 'A' },
              { fieldId: FIELD_X, name: 'B' },
            ],
          },
        },
      ],
    })
    const result = await importCgnlp(bytes)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(['INVALID_V1_LAYOUT', 'INVALID_V1_PROJECT']).toContain(result.error.code)
    expect(
      result.error.violations?.some((v) => v.code === 'DUPLICATE_CARD_LAYOUT_FIELD_ID'),
    ).toBe(true)
  })

  it('Blocking Case 6 — a well-formed v1 archive passes v1 validation and migrates', async () => {
    const bytes = await makeV1Cgnlp({
      templates: [
        { templateId: TEMPLATE_A, name: 'A', textFields: [{ fieldId: FIELD_X, name: 'Cost' }] },
        { templateId: TEMPLATE_B, name: 'B', textFields: [{ fieldId: FIELD_Y, name: 'Effect' }] },
      ],
      cards: [
        { cardContentId: CARD_A, templateId: TEMPLATE_A, useTemplate: true, fields: { [FIELD_X]: '2' } },
        { cardContentId: CARD_B, templateId: TEMPLATE_B, useTemplate: true, fields: { [FIELD_Y]: 'burn' } },
      ],
    })
    const result = await importCgnlp(bytes)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.project.formatVersion).toBe(2)
    expect(result.project.fieldDefinitions).toEqual([
      { fieldId: FIELD_X, label: 'Cost' },
      { fieldId: FIELD_Y, label: 'Effect' },
    ])
  })

  it('a v1 archive migrated to v2, re-saved, and re-loaded yields the same normalized v2 project', async () => {
    const v1Bytes = await makeV1Cgnlp({
      templates: [{ templateId: TEMPLATE_A, name: 'T', textFields: [{ fieldId: FIELD_X, name: 'Cost' }] }],
      cards: [{ cardContentId: CARD_A, name: 'A', templateId: TEMPLATE_A, useTemplate: true, fields: { [FIELD_X]: '9' } }],
    })
    const first = await importCgnlp(v1Bytes)
    expect(first.ok).toBe(true)
    if (!first.ok) return

    const saved = await serializeCgnlp(first.project, {
      creatorVersion: '0.8.1',
      resolveAssetBytes: () => undefined,
      requestedProjectName: 'Legacy Deck',
      now: () => NOW,
    })
    expect(saved.ok).toBe(true)
    if (!saved.ok) return

    const reloaded = await importCgnlp(saved.bytes)
    expect(reloaded.ok).toBe(true)
    if (!reloaded.ok) return

    expect(reloaded.project.formatVersion).toBe(2)
    expect(reloaded.project.fieldDefinitions).toEqual(first.project.fieldDefinitions)
    expect(reloaded.project.templates).toEqual(first.project.templates)
    expect(reloaded.project.cardContents).toEqual(first.project.cardContents)
    expect(reloaded.project.defaultTemplateId).toBeNull()
  })
})

/** Builds a v2 CreatorProject through the operation layer. */
function v2Project(): CreatorProject {
  let state = createCreatorProject({ creatorVersion: '0.8.1' }, runtime(PROJECT_ID))
  state = apply(
    state,
    {
      type: 'addTemplate',
      template: {
        name: 'Standard',
        canvas: CANVAS,
        imageSlot: null,
        nameField: null,
        textFields: [{ name: 'Cost', bounds: RECT, style: STYLE }],
      },
    },
    TEMPLATE_A,
    FIELD_X,
  )
  state = apply(state, { type: 'setDefaultTemplate', templateId: TEMPLATE_A as never })
  state = apply(state, { type: 'addCardContent' }, CARD_A)
  state = apply(state, { type: 'setCardFieldValue', cardContentId: CARD_A as never, fieldId: FIELD_X as never, value: '4' })
  state = apply(state, { type: 'addCardContent' }, CARD_B)
  return state
}

describe('.cgnlp v2 round trip', () => {
  it('serialize -> import returns the same normalized v2 project (incl. defaultTemplateId and fields.json)', async () => {
    const project = v2Project()
    const saved = await serializeCgnlp(project, {
      creatorVersion: '0.8.1',
      resolveAssetBytes: () => undefined,
      requestedProjectName: 'V2 Deck',
      now: () => NOW,
    })
    expect(saved.ok).toBe(true)
    if (!saved.ok) return

    const restored = await importCgnlp(saved.bytes)
    expect(restored.ok).toBe(true)
    if (!restored.ok) return

    expect(restored.project.formatVersion).toBe(2)
    expect(restored.project.defaultTemplateId).toBe(TEMPLATE_A)
    expect(restored.project.fieldDefinitions).toEqual(project.fieldDefinitions)
    expect(restored.project.templates).toEqual(saved.project.templates)
    expect(restored.project.cardContents).toEqual(saved.project.cardContents)
    expect(restored.project.deck).toEqual(saved.project.deck)
  })

  it('rejects a v2 archive whose defaultTemplateId is not a registered Template', async () => {
    const project = v2Project()
    const saved = await serializeCgnlp(project, {
      creatorVersion: '0.8.1',
      resolveAssetBytes: () => undefined,
      requestedProjectName: 'V2 Deck',
      now: () => NOW,
    })
    if (!saved.ok) throw new Error(saved.error.code)

    // Tamper project.json: point defaultTemplateId at an id with no Template.
    const reader = await import('@zip.js/zip.js')
    const zr = new reader.ZipReader(new Uint8ArrayReader(saved.bytes), { useWebWorkers: false })
    const map = new Map<string, Uint8Array>()
    for (const entry of await zr.getEntries()) {
      if (entry.directory || !entry.getData) continue
      map.set(entry.filename, await entry.getData(new Uint8ArrayWriter(), { useWebWorkers: false }))
    }
    await zr.close()
    const projectJson = JSON.parse(new TextDecoder().decode(map.get('project.json')!)) as Record<string, unknown>
    projectJson.defaultTemplateId = CARD_B // a real UUID, but not a Template
    map.set('project.json', new TextEncoder().encode(JSON.stringify(projectJson)))

    const tampered = await zipEntries(
      Object.fromEntries([...map].map(([k, v]) => [k, new TextDecoder().decode(v)])),
    )
    const result = await importCgnlp(tampered)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('INVALID_NORMALIZED_PROJECT')
  })
})
