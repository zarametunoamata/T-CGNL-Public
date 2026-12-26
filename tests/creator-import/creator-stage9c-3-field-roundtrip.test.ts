import { describe, expect, it } from 'vitest'
import {
  applyCreatorOperation,
  createCreatorProject,
  type CreatorProject,
  type CreatorRuntime,
} from '../../src/creator'
import { serializeCgnlp } from '../../src/creator-export'
import { importCgnlp } from '../../src/creator-import'

/**
 * Stage 9C-3 §11 — an auto-named Project Field (`メモ<n>`) is an ordinary label
 * as far as the `.cgnlp` boundary is concerned: it round-trips unchanged.
 */

const PROJECT_ID = '9c3f0000-0000-4000-8000-000000000001'
const NOW = new Date('2026-09-09T00:00:00.000Z')

function seqRuntime(...ids: string[]): Partial<CreatorRuntime> {
  let i = 0
  return {
    createUuid: () => {
      const id = ids[i++]
      if (!id) throw new Error('UUID queue exhausted')
      return id
    },
    now: () => NOW,
  }
}

function addField(project: CreatorProject, label: string, fieldId: string): CreatorProject {
  const result = applyCreatorOperation(project, { type: 'addFieldDefinition', label }, seqRuntime(fieldId))
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
  return result.state
}

describe('.cgnlp round trip — auto-named Field', () => {
  it('a blank-added メモ1 (plus a typed 効果) survives serialize → import', async () => {
    let project = createCreatorProject({ creatorVersion: '0.9.0' }, seqRuntime(PROJECT_ID))
    project = addField(project, '', 'a0000000-0000-4000-8000-000000000001') // -> メモ1
    project = addField(project, '効果', 'a0000000-0000-4000-8000-000000000002')
    expect(project.fieldDefinitions.map((d) => d.label)).toEqual(['メモ1', '効果'])

    const serialized = await serializeCgnlp(project, {
      creatorVersion: '0.9.0',
      resolveAssetBytes: () => undefined,
      requestedProjectName: '9C-3 Round Trip',
      now: () => NOW,
    })
    expect(serialized.ok).toBe(true)
    if (!serialized.ok) return

    const reloaded = await importCgnlp(serialized.bytes)
    expect(reloaded.ok).toBe(true)
    if (!reloaded.ok) return
    expect(reloaded.project.fieldDefinitions.map((d) => d.label)).toEqual(['メモ1', '効果'])
    // same fieldIds, still valid
    expect(reloaded.project.fieldDefinitions.map((d) => d.fieldId)).toEqual(
      project.fieldDefinitions.map((d) => d.fieldId),
    )
  })
})
