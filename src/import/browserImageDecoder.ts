import type {
  CgnldImageDecoder,
  CgnldImageDimensions,
} from './model'

/** Browser adapter kept separate from archive validation and Object URL display lifecycle. */
export const decodeBrowserImage: CgnldImageDecoder = async (
  bytes,
  mimeType,
): Promise<CgnldImageDimensions> => {
  if (typeof globalThis.createImageBitmap !== 'function') {
    throw new Error('createImageBitmap() is unavailable')
  }

  const blob = new Blob([bytes.slice().buffer], { type: mimeType })
  const bitmap = await globalThis.createImageBitmap(blob)
  try {
    return Object.freeze({ width: bitmap.width, height: bitmap.height })
  } finally {
    bitmap.close()
  }
}
