declare const projectIdBrand: unique symbol
declare const cardContentIdBrand: unique symbol
declare const assetIdBrand: unique symbol
declare const templateIdBrand: unique symbol
declare const fieldIdBrand: unique symbol

export type ProjectId = string & { readonly [projectIdBrand]: 'ProjectId' }
export type CardContentId = string & { readonly [cardContentIdBrand]: 'CardContentId' }
export type CreatorAssetId = string & { readonly [assetIdBrand]: 'CreatorAssetId' }
export type TemplateId = string & { readonly [templateIdBrand]: 'TemplateId' }
export type FieldId = string & { readonly [fieldIdBrand]: 'FieldId' }

const UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function isUuidV4(value: unknown): value is string {
  return typeof value === 'string' && UUID_V4_PATTERN.test(value)
}

function asUuidV4<T extends string>(value: string, label: string): T {
  if (!isUuidV4(value)) {
    throw new Error(`${label} must be a UUID v4`)
  }

  return value as T
}

export function asProjectId(value: string): ProjectId {
  return asUuidV4<ProjectId>(value, 'ProjectId')
}

export function asCardContentId(value: string): CardContentId {
  return asUuidV4<CardContentId>(value, 'CardContentId')
}

export function asCreatorAssetId(value: string): CreatorAssetId {
  return asUuidV4<CreatorAssetId>(value, 'CreatorAssetId')
}

export function asTemplateId(value: string): TemplateId {
  return asUuidV4<TemplateId>(value, 'TemplateId')
}

export function asFieldId(value: string): FieldId {
  return asUuidV4<FieldId>(value, 'FieldId')
}
