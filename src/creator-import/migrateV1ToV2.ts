import { type CreatorFieldDefinition, type CreatorProject, type FieldId } from '../creator'
import { freezeCreatorProject } from '../creator/model'
import { CgnlpImportIssue } from './errors'
import type { V1FieldLabelCollector } from './schema'

/**
 * A v1 project already assembled in the v2 in-memory shape. `formatVersion`,
 * `defaultTemplateId`, and `fieldDefinitions` carry placeholder values that the
 * migration replaces.
 */
export type V1IntermediateProject = CreatorProject

export type MigrateV1ToV2Result =
  | { readonly ok: true; readonly project: CreatorProject }
  | { readonly ok: false; readonly error: CgnlpImportIssue }

/**
 * Transforms a *well-formed* v1 `.cgnlp` — one that has already passed
 * archive-safety, schema, reference-integrity, and the dedicated v1 invariant
 * validator (`validateV1Project`) — into a Model v2 project. It only:
 *
 * - promotes each `fieldId`'s legacy label to one Project
 *   {@link CreatorFieldDefinition}, keeping the id (Templates first, in parse
 *   order, then customLayout-only fieldIds), and merges a `fieldId` seen with
 *   one label across several layouts into a single definition,
 * - stops at `MIGRATION_FIELD_LABEL_CONFLICT` when a `fieldId` carries two
 *   different labels — the one case that cannot be promoted to a unique
 *   Project Field automatically (not a v1 structural fault),
 * - sets `defaultTemplateId` to `null`,
 * - sets `formatVersion` to `2`.
 *
 * It does not repair invalid v1 data; the caller runs `inspectCreatorProject`
 * on the result. Any thrown error surfaces as `MIGRATION_FAILED`.
 */
export function migrateV1ToV2(
  v1Project: V1IntermediateProject,
  labels: V1FieldLabelCollector,
): MigrateV1ToV2Result {
  try {
    const fieldDefinitions: CreatorFieldDefinition[] = []
    for (const [fieldId, distinctLabels] of labels) {
      if (distinctLabels.size > 1) {
        return {
          ok: false,
          error: new CgnlpImportIssue(
            'MIGRATION_FIELD_LABEL_CONFLICT',
            `Field ${fieldId} is used with ${distinctLabels.size} different labels (${[...distinctLabels]
              .map((label) => JSON.stringify(label))
              .join(', ')}); it cannot be migrated to one Project Field automatically`,
          ),
        }
      }
      const [label] = distinctLabels
      fieldDefinitions.push({ fieldId: fieldId as FieldId, label: label ?? '' })
    }

    const migrated: CreatorProject = freezeCreatorProject({
      ...v1Project,
      formatVersion: 2,
      defaultTemplateId: null,
      fieldDefinitions,
    })

    return { ok: true, project: migrated }
  } catch {
    return {
      ok: false,
      error: new CgnlpImportIssue('MIGRATION_FAILED', 'The v1 -> v2 migration failed unexpectedly'),
    }
  }
}
