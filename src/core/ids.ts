declare const instanceIdBrand: unique symbol
declare const contentIdBrand: unique symbol
declare const assetIdBrand: unique symbol

export type InstanceId = string & { readonly [instanceIdBrand]: 'InstanceId' }
export type ContentId = string & { readonly [contentIdBrand]: 'ContentId' }
export type AssetId = string & { readonly [assetIdBrand]: 'AssetId' }

function asId<T extends string>(value: string, label: string): T {
  if (value.trim().length === 0) {
    throw new Error(`${label} must not be empty`)
  }

  return value as T
}

export function asInstanceId(value: string): InstanceId {
  return asId<InstanceId>(value, 'InstanceId')
}

export function asContentId(value: string): ContentId {
  return asId<ContentId>(value, 'ContentId')
}

export function asAssetId(value: string): AssetId {
  return asId<AssetId>(value, 'AssetId')
}
