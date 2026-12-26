import { createInitialTableState, type TableState } from '../core'
import {
  commitPreparedCgnldImport,
  prepareCgnldImport,
  type CgnldImportError,
  type CgnldImportOptions,
  type CgnldImportSource,
  type CgnldImportWarning,
  type CgnldImportWarningCode,
  type CgnldRuntimeAssetRegistry,
} from '../import'

/** Fixed placement for a freshly imported Deck — mirrors the Stage 4 demo fixture's geometry. */
export const MAIN_IMPORT_DECK_POSITION = Object.freeze({ x: 104, y: 260 })
export const MAIN_IMPORT_CARD_SIZE = Object.freeze({ width: 112, height: 156 })

export interface MainImportRuntimeOverrides {
  /** Override only for deterministic tests; production uses Main's own default. */
  readonly createInstanceId?: CgnldImportOptions['createInstanceId']
  /** Override only for tests where the real browser image decoder is unavailable. */
  readonly decodeImage?: CgnldImportOptions['decodeImage']
}

export interface MainImportSuccess {
  readonly ok: true
  readonly state: TableState
  readonly runtimeAssets: CgnldRuntimeAssetRegistry
}

export interface MainImportFailure {
  readonly ok: false
  readonly error: CgnldImportError
}

export type MainImportOutcome = MainImportSuccess | MainImportFailure

/**
 * A prepared `.cgnld` waiting for the caller to decide. `prepareMainImport()`
 * has already run the full Stage 6 validation (archive safety, manifest, image
 * sniff, SHA-256, MIME, dimensions, decode) against a fresh empty Table; nothing
 * has touched Core. The caller inspects {@link warnings} and either drops this
 * handle (Cancel — the underlying candidate is then garbage-collected, no Core
 * call) or calls {@link commit} to seat the Deck.
 */
export interface MainPreparedImport {
  readonly ok: true
  /** Recoverable per-Asset warnings. Empty for a clean package. */
  readonly warnings: readonly CgnldImportWarning[]
  readonly runtimeAssets: CgnldRuntimeAssetRegistry
  /**
   * Seats the prepared Deck at the fresh Table through
   * `commitPreparedCgnldImport`. Single-use: the Stage 6 candidate is consumed
   * on the first successful commit, so a second call returns an
   * `INVALID_PREPARED_IMPORT` failure.
   */
  readonly commit: () => MainImportOutcome
}

export type MainPrepareOutcome = MainPreparedImport | MainImportFailure

/**
 * Runs Main's Import boundary up to (but not through) the Core commit. Always
 * prepares against a fresh `createInitialTableState()` — `registerDeck` only
 * accepts an empty Table (see src/core/operations.ts), and the Play Table's own
 * initial session already carries a demo Deck. A hard failure returns
 * `{ ok: false, error }`; a success returns a {@link MainPreparedImport} whose
 * `commit()` finishes the exact `prepareCgnldImport -> commitPreparedCgnldImport`
 * path — never a Creator-to-Core shortcut, never a `PlayableDeckBuild -> State`
 * conversion.
 */
export async function prepareMainImport(
  source: CgnldImportSource,
  overrides: MainImportRuntimeOverrides = {},
): Promise<MainPrepareOutcome> {
  const empty = createInitialTableState()
  const prepared = await prepareCgnldImport(empty, source, {
    deckPosition: MAIN_IMPORT_DECK_POSITION,
    cardSize: MAIN_IMPORT_CARD_SIZE,
    createInstanceId: overrides.createInstanceId,
    decodeImage: overrides.decodeImage,
  })
  if (!prepared.ok) return { ok: false, error: prepared.error }

  const { candidate, warnings, runtimeAssets } = prepared
  return {
    ok: true,
    warnings,
    runtimeAssets,
    commit: (): MainImportOutcome => {
      const committed = commitPreparedCgnldImport(empty, candidate)
      if (!committed.ok) return { ok: false, error: committed.error }
      return { ok: true, state: committed.state, runtimeAssets }
    },
  }
}

/**
 * Backward-compatible one-shot: prepare, then commit only when the package is
 * warning-free. Recoverable warnings are still reported as a hard failure here
 * (`IMPORT_REQUIRES_CONFIRMATION`) — the Play Import UI uses
 * {@link prepareMainImport} directly when it needs the confirmation step. This
 * is the path the Deck Library "play in Main" bridge uses; its behaviour is
 * unchanged.
 */
export async function importCgnldIntoFreshTable(
  source: CgnldImportSource,
  overrides: MainImportRuntimeOverrides = {},
): Promise<MainImportOutcome> {
  const prepared = await prepareMainImport(source, overrides)
  if (!prepared.ok) return { ok: false, error: prepared.error }
  if (prepared.warnings.length > 0) {
    return {
      ok: false,
      error: {
        code: 'IMPORT_REQUIRES_CONFIRMATION',
        message:
          'This .cgnld has recoverable Asset warnings; this minimal Import UI cannot confirm them automatically.',
      },
    }
  }
  return prepared.commit()
}

/**
 * User-facing wording for a recoverable Import warning. Deliberately plain — the
 * raw code is shown alongside for α verification, this is the short "what it
 * means" line. Any unknown / future code falls back to a generic sentence so the
 * confirmation UI never breaks on an unmapped code.
 */
const IMPORT_WARNING_TEXT: Readonly<Record<CgnldImportWarningCode, string>> = Object.freeze({
  ASSET_HASH_MISMATCH:
    '画像データの整合性を確認できませんでした。この画像は使用されません。',
  ASSET_MIME_MISMATCH:
    '指定された画像形式と実際の画像形式が一致しません。この画像は使用されません。',
  ASSET_UNSUPPORTED_IMAGE_FORMAT:
    'この画像形式には対応していません。この画像は使用されません。',
  ASSET_DECODE_FAILED: '画像を読み込めませんでした。この画像は使用されません。',
  ASSET_DIMENSIONS_EXCEEDED:
    '画像サイズが対応上限を超えています。この画像は使用されません。',
})

export function describeCgnldImportWarning(code: string): string {
  return (
    (IMPORT_WARNING_TEXT as Record<string, string | undefined>)[code] ??
    'この画像は読み込めませんでした。この画像は使用されません。'
  )
}
