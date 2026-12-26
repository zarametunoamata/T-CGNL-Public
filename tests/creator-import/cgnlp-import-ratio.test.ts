import { TextReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js'
import { describe, expect, it } from 'vitest'
import { importCgnlp } from '../../src/creator-import'

const REQUIRED = ['project.json', 'templates.json', 'cards.json', 'deck.json', 'assets.json']

/**
 * Builds a `.cgnlp`-shaped archive whose entries are DEFLATE-compressed (the
 * default zip.js level), so a repetitive entry has an expanded:compressed ratio
 * far above 100 — an archive the Stage 2 serializer would never produce, but a
 * hand-made external file could.
 */
async function deflateArchive(entries: Record<string, string>): Promise<Uint8Array> {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false })
  for (const name of REQUIRED) {
    await writer.add(name, new TextReader(entries[name] ?? '{}'), { useWebWorkers: false })
  }
  return writer.close()
}

describe('Stage 3 import — external archive compression-ratio gate stays enforced', () => {
  it('rejects a hand-made archive whose JSON entry compresses past ratio 100', async () => {
    const archive = await deflateArchive({
      'project.json': `{"padding":"${'A'.repeat(1_000_000)}"}`,
    })
    const result = await importCgnlp(archive)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ARCHIVE_LIMIT_EXCEEDED')
  })
})
