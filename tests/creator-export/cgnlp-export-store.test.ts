import { Uint8ArrayReader, ZipReader } from '@zip.js/zip.js'
import { describe, expect, it } from 'vitest'
import {
  applyCreatorOperation,
  createCreatorProject,
  type CreatorProject,
  type CreatorRuntime,
  type NewCreatorTemplate,
} from '../../src/creator'
import { freezeCreatorProject } from '../../src/creator/model'
import { serializeCgnlp } from '../../src/creator-export'
import { importCgnlp } from '../../src/creator-import'

const NOW = new Date('2026-09-04T00:00:00.000Z')
const PROJECT_ID = 'b0000000-0000-4000-8000-000000000001'
const TEMPLATE_ID = 'b0000000-0000-4000-8000-000000000002'
const FIELD_ID = 'b0000000-0000-4000-8000-000000000003'
const CARD_ID = 'b0000000-0000-4000-8000-000000000004'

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

function repeatedTemplate(label: string): NewCreatorTemplate {
  return {
    name: 'REPEAT REPEAT REPEAT '.repeat(200),
    canvas: { width: 744, height: 1039, backgroundColor: '#ffffff' },
    imageSlot: null,
    nameField: null,
    textFields: [
      {
        name: label,
        bounds: { x: 10, y: 10, width: 200, height: 40 },
        style: {
          fontSize: 20,
          minFontSize: 10,
          fontFamily: 'sans-serif',
          fontWeight: 400,
          color: '#000000',
          horizontalAlign: 'left',
          verticalAlign: 'top',
          wrap: true,
          autoShrink: true,
        },
      },
    ],
  }
}

function baseProject(): CreatorProject {
  return createCreatorProject({ creatorVersion: '0.5.0' }, runtime(PROJECT_ID))
}

async function exportOf(project: CreatorProject) {
  return serializeCgnlp(project, {
    creatorVersion: '0.5.0',
    resolveAssetBytes: () => undefined,
    now: () => NOW,
    requestedProjectName: 'Compression',
  })
}

async function entryStats(archive: Uint8Array) {
  const reader = new ZipReader(new Uint8ArrayReader(archive), { useWebWorkers: false })
  const stats: { name: string; method: number; ratio: number }[] = []
  for (const entry of await reader.getEntries()) {
    if (entry.directory) continue
    const compressed = entry.compressedSize || 1
    stats.push({
      name: entry.filename,
      method: entry.compressionMethod,
      ratio: entry.uncompressedSize / compressed,
    })
  }
  await reader.close()
  return stats
}

describe('Stage 2 export — STORE keeps `.cgnlp` self-importable', () => {
  it('round-trips a project with a highly repetitive `notes` field', async () => {
    const project = freezeCreatorProject({ ...baseProject(), notes: 'A'.repeat(1_000_000) })
    const result = await exportOf(project)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const imported = await importCgnlp(result.bytes)
    expect(imported.ok).toBe(true)
    if (!imported.ok) return
    expect(imported.project.notes).toBe('A'.repeat(1_000_000))
  })

  it('round-trips a project with a highly repetitive Card field value', async () => {
    const value = 'lorem '.repeat(50_000)
    const state = applyCreatorOperation(
      baseProject(),
      { type: 'addTemplate', template: repeatedTemplate('Body') },
      runtime(TEMPLATE_ID, FIELD_ID),
    )
    if (!state.ok) throw new Error(state.error.code)
    const withCard = applyCreatorOperation(
      state.state,
      { type: 'addCardContent' },
      runtime(CARD_ID),
    )
    if (!withCard.ok) throw new Error(withCard.error.code)
    const bound = applyCreatorOperation(withCard.state, {
      type: 'setCardTemplate',
      cardContentId: CARD_ID as never,
      templateId: TEMPLATE_ID as never,
    })
    if (!bound.ok) throw new Error(bound.error.code)
    const valued = applyCreatorOperation(bound.state, {
      type: 'setCardFieldValue',
      cardContentId: CARD_ID as never,
      fieldId: FIELD_ID as never,
      value,
    })
    if (!valued.ok) throw new Error(valued.error.code)

    const result = await exportOf(valued.state)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const imported = await importCgnlp(result.bytes)
    expect(imported.ok).toBe(true)
    if (!imported.ok) return
    expect(imported.project.cardContents[CARD_ID].fields[FIELD_ID]).toBe(value)
  })

  it('round-trips a Template with highly repetitive name/label text', async () => {
    const label = 'LABEL '.repeat(500)
    const added = applyCreatorOperation(
      baseProject(),
      { type: 'addTemplate', template: repeatedTemplate(label) },
      runtime(TEMPLATE_ID, FIELD_ID),
    )
    if (!added.ok) throw new Error(added.error.code)

    const result = await exportOf(added.state)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const imported = await importCgnlp(result.bytes)
    expect(imported.ok).toBe(true)
    if (!imported.ok) return
    // Model v2 — the repetitive label round-trips via fields.json.
    const fieldId = imported.project.templates[TEMPLATE_ID].textFields[0].fieldId
    expect(
      imported.project.fieldDefinitions.find((definition) => definition.fieldId === fieldId)?.label,
    ).toBe(label)
  })

  it('writes every entry with compression method 0 (STORE) and ratio ~1', async () => {
    const project = freezeCreatorProject({ ...baseProject(), notes: 'Z'.repeat(500_000) })
    const result = await exportOf(project)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const stats = await entryStats(result.bytes)
    expect(stats.length).toBe(6)
    for (const entry of stats) {
      expect(entry.method).toBe(0)
      expect(entry.ratio).toBeLessThanOrEqual(100)
      expect(entry.ratio).toBeCloseTo(1, 5)
    }
  })
})
