import { describe, expect, it } from 'vitest'
import {
  applyCreatorOperation,
  createCreatorProject,
  isUuidV4,
  resolveNewFieldLabel,
  type CreatorProject,
  type CreatorRuntime,
} from '../../src/creator'

const PROJECT_ID = '9c300000-0000-4000-8000-000000000001'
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

const labels = (p: CreatorProject) => p.fieldDefinitions.map((d) => d.label)

// --- resolveNewFieldLabel unit ------------------------------------------------

describe('resolveNewFieldLabel', () => {
  it('§1 no fields + blank -> メモ1', () => {
    expect(resolveNewFieldLabel('', [])).toBe('メモ1')
  })

  it('§2 メモ1 present + blank -> メモ2', () => {
    expect(resolveNewFieldLabel('', ['メモ1'])).toBe('メモ2')
  })

  it('§3 メモ1, メモ3 present + blank -> メモ2 (smallest free)', () => {
    expect(resolveNewFieldLabel('', ['メモ1', 'メモ3'])).toBe('メモ2')
  })

  it('§4 a hand-typed メモ1 is reserved just the same', () => {
    expect(resolveNewFieldLabel('', ['効果', 'メモ1', 'コスト'])).toBe('メモ2')
  })

  it('§5 メモ1, メモ2, メモ3 -> メモ4', () => {
    expect(resolveNewFieldLabel('', ['メモ1', 'メモ2', 'メモ3'])).toBe('メモ4')
  })

  it('§6 whitespace-only (space / tab / newline) is blank', () => {
    expect(resolveNewFieldLabel('   ', [])).toBe('メモ1')
    expect(resolveNewFieldLabel('\t', ['メモ1'])).toBe('メモ2')
    expect(resolveNewFieldLabel('\n', ['メモ1', 'メモ2'])).toBe('メモ3')
  })

  it('§7 a non-blank label is used verbatim, no auto-name', () => {
    expect(resolveNewFieldLabel('効果', ['メモ1'])).toBe('効果')
    expect(resolveNewFieldLabel('  効果  ', [])).toBe('  効果  ') // existing verbatim contract kept
  })

  it('§8 only literal canonical メモ<positive int> is reserved', () => {
    // メモ01 / メモ0 / メモ-1 / メモ 1 / メモ1a / memo1 are ordinary labels
    for (const junk of ['メモ01', 'メモ0', 'メモ-1', 'メモ 1', 'メモ1a', 'memo1', 'メモ']) {
      expect(resolveNewFieldLabel('', [junk])).toBe('メモ1')
    }
    expect(resolveNewFieldLabel('', ['メモ10'])).toBe('メモ1') // 10 is reserved, 1 still free
    expect(resolveNewFieldLabel('', ['メモ1', 'メモ10'])).toBe('メモ2')
  })
})

// --- addFieldDefinition operation integration -------------------------------

describe('addFieldDefinition — Stage 9C-3 blank auto-name', () => {
  it('§1 blank on an empty project -> メモ1', () => {
    let project = createCreatorProject({ creatorVersion: '0.9.0' }, seqRuntime(PROJECT_ID))
    expect(project.fieldDefinitions).toEqual([])
    project = addField(project, '', 'a0000000-0000-4000-8000-000000000001')
    expect(labels(project)).toEqual(['メモ1'])
  })

  it('§2 §3 successive blanks fill the gap', () => {
    let project = createCreatorProject({ creatorVersion: '0.9.0' }, seqRuntime(PROJECT_ID))
    project = addField(project, '効果', 'a0000000-0000-4000-8000-000000000001')
    project = addField(project, '', 'a0000000-0000-4000-8000-000000000002') // メモ1
    project = addField(project, '', 'a0000000-0000-4000-8000-000000000003') // メモ2
    // delete メモ1, next blank reuses 1
    const del = applyCreatorOperation(project, {
      type: 'deleteFieldDefinition',
      fieldId: project.fieldDefinitions[1].fieldId,
    })
    project = del.ok ? del.state : project
    project = addField(project, '', 'a0000000-0000-4000-8000-000000000004')
    expect(labels(project)).toEqual(['効果', 'メモ2', 'メモ1'])
  })

  it('§7 a typed label is stored verbatim (trimmed by the caller as before)', () => {
    let project = createCreatorProject({ creatorVersion: '0.9.0' }, seqRuntime(PROJECT_ID))
    project = addField(project, 'コスト', 'a0000000-0000-4000-8000-000000000001')
    expect(labels(project)).toEqual(['コスト'])
  })

  it('§9 the fieldId is a fresh UUID v4, unrelated to the auto label', () => {
    let project = createCreatorProject({ creatorVersion: '0.9.0' }, seqRuntime(PROJECT_ID))
    project = addField(project, '', 'a0000000-0000-4000-8000-000000000001')
    project = addField(project, '', 'a0000000-0000-4000-8000-000000000002')
    for (const def of project.fieldDefinitions) {
      expect(isUuidV4(def.fieldId)).toBe(true)
    }
    expect(new Set(project.fieldDefinitions.map((d) => d.fieldId)).size).toBe(2)
  })

  it('§12 numbering is per-project — a second project starts again at メモ1', () => {
    let a = createCreatorProject({ creatorVersion: '0.9.0' }, seqRuntime('9c300000-0000-4000-8000-0000000000a1'))
    a = addField(a, '', 'a0000000-0000-4000-8000-0000000000a2')
    a = addField(a, '', 'a0000000-0000-4000-8000-0000000000a3')
    expect(labels(a)).toEqual(['メモ1', 'メモ2'])

    let b = createCreatorProject({ creatorVersion: '0.9.0' }, seqRuntime('9c300000-0000-4000-8000-0000000000b1'))
    b = addField(b, '', 'a0000000-0000-4000-8000-0000000000b2')
    expect(labels(b)).toEqual(['メモ1'])
  })
})
