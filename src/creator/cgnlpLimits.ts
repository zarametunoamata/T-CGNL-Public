/**
 * The single definition of the `.cgnlp v1` archive ceilings. Stage 3 Creator
 * import enforces these on incoming archives; Stage 2 export preflights against
 * them so a `.cgnlp` Creator writes can always be re-imported; Stage 5 Asset
 * registration rejects binaries that could not fit.
 *
 * These are the existing Stage 3 numbers, now shared rather than duplicated.
 */
const MiB = 1024 * 1024

export const CGNLP_LIMITS = Object.freeze({
  /** Maximum size of the raw `.cgnlp` bytes handed to the importer. */
  rawBytes: 80 * MiB,
  /** Maximum number of archive entries (JSON files + Asset binaries). */
  entries: 256,
  /** Maximum expanded (uncompressed) size of any single archive entry. */
  singleExpandedBytes: 16 * MiB,
  /** Maximum expanded (uncompressed) size of every entry combined. */
  totalExpandedBytes: 64 * MiB,
  /** Maximum expanded:compressed ratio for any single entry. */
  compressionRatio: 100,
})

/** A single source Asset binary must fit one expanded archive entry. */
export const MAX_ASSET_BYTES = CGNLP_LIMITS.singleExpandedBytes

/** Every Asset binary in one Creator session combined must stay importable. */
export const MAX_SESSION_ASSET_BYTES = CGNLP_LIMITS.totalExpandedBytes
