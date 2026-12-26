import { describe, expect, it } from 'vitest'
import {
  applyCreatorOperation,
  createCreatorProject,
  inspectCreatorProject,
  MAX_PROJECT_FIELDS,
  type CreatorProject,
  type CreatorRuntime,
  type FieldId,
} from '../../src/creator'
import { freezeCreatorProject } from '../../src/creator/model'

/**
 * Stage 9C-4 follow-up 5 (Fix B) — α ver.1 caps Project Fields at
 * `MAX_PROJECT_FIELDS`. Enforced by `addFieldDefinition`; NOT a hard project
 * invariant, so an over-limit project imported from elsewhere still validates.
 */

const NOW = new Date('2026-09-09T00:00:00.000Z')

function seq(...ids: string[]): Partial<CreatorRuntime> {
  let i = 0
  return {
    createUuid: () => {
      const id = ids[i++]
      if (!id) throw new Error('id queue exhausted')
      return id
    },
    now: () => NOW,
  }
}

function fid(n: number): string {
  return `9c450000-0000-4000-8000-00000000000${n}`
}

function projectWithFields(count: number): CreatorProject {
  let project = createCreatorProject({ creatorVersion: '0.9.0' }, seq(fid(0)))
  for (let i = 1; i <= count; i += 1) {
    const result = applyCreatorOperation(project, { type: 'addFieldDefinition', label: `項目${i}` }, seq(fid(i)))
    if (!result.ok) throw new Error(result.error.code)
    project = result.state
  }
  return project
}

describe('addFieldDefinition — Project Field cap', () => {
  it(`§12 the first ${MAX_PROJECT_FIELDS} adds succeed`, () => {
    const project = projectWithFields(MAX_PROJECT_FIELDS)
    expect(project.fieldDefinitions).toHaveLength(MAX_PROJECT_FIELDS)
    expect(inspectCreatorProject(project)).toEqual([])
  })

  it('§13 a further add is refused with FIELD_LIMIT_REACHED and no state change', () => {
    const full = projectWithFields(MAX_PROJECT_FIELDS)
    const result = applyCreatorOperation(
      full,
      { type: 'addFieldDefinition', label: 'over' },
      seq('9c450000-0000-4000-8000-0000000000ff'),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('FIELD_LIMIT_REACHED')
    expect(result.state).toBe(full)
  })

  it('§18 deleting one Field makes room for another', () => {
    let project = projectWithFields(MAX_PROJECT_FIELDS)
    const victim = project.fieldDefinitions[0].fieldId
    const del = applyCreatorOperation(project, { type: 'deleteFieldDefinition', fieldId: victim })
    expect(del.ok).toBe(true)
    if (!del.ok) return
    project = del.state
    const added = applyCreatorOperation(
      project,
      { type: 'addFieldDefinition', label: '新規' },
      seq('9c450000-0000-4000-8000-0000000000ee'),
    )
    expect(added.ok).toBe(true)
    if (!added.ok) return
    expect(added.state.fieldDefinitions).toHaveLength(MAX_PROJECT_FIELDS)
  })

  it('§21 an over-limit project (e.g. from an older .cgnlp) still validates and stays editable', () => {
    // Hand-build a 6-Field project, bypassing the add operation.
    const base = projectWithFields(MAX_PROJECT_FIELDS)
    const over = freezeCreatorProject({
      ...base,
      fieldDefinitions: [
        ...base.fieldDefinitions,
        { fieldId: '9c450000-0000-4000-8000-0000000000a6' as FieldId, label: '項目6' },
      ],
    })
    expect(inspectCreatorProject(over)).toEqual([]) // no hard invariant broken

    // Existing Fields can still be renamed; only *new* adds are blocked.
    const renamed = applyCreatorOperation(over, {
      type: 'renameFieldDefinition',
      fieldId: over.fieldDefinitions[0].fieldId,
      label: 'renamed',
    })
    expect(renamed.ok).toBe(true)

    const blocked = applyCreatorOperation(
      over,
      { type: 'addFieldDefinition', label: 'seventh' },
      seq('9c450000-0000-4000-8000-0000000000b7'),
    )
    expect(blocked.ok).toBe(false)
    if (blocked.ok) return
    expect(blocked.error.code).toBe('FIELD_LIMIT_REACHED')
  })
})
