import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Stage 9B-1 — input readability. A real pixel check needs a browser; this
 * locks the CSS contract instead: the editable text controls on the dark
 * Creator panel must carry an explicit bright value colour (not `inherit`),
 * placeholder + disabled must be styled to stay readable, and the inputs that
 * sit inside the white table / row islands must be flipped to dark-on-white.
 */

const css = readFileSync(
  fileURLToPath(new URL('../../../src/ui/creator/creator.css', import.meta.url)),
  'utf8',
)

/** The declaration block for the first selector group that contains `selector`. */
function ruleBlock(selector: string): string {
  const idx = css.indexOf(selector)
  expect(idx, `selector not found: ${selector}`).toBeGreaterThanOrEqual(0)
  const open = css.indexOf('{', idx)
  const close = css.indexOf('}', open)
  return css.slice(open + 1, close)
}

describe('Stage 9B-1 — Creator input readability CSS contract', () => {
  it('dark-panel text inputs get an explicit light value colour, not inherit', () => {
    const block = ruleBlock(".creator-app input[type='text']")
    expect(block).toMatch(/color:\s*#[0-9a-fA-F]{6}/)
    expect(block).not.toMatch(/color:\s*inherit/)
    expect(block).toMatch(/background:\s*#0c1118/)
    // number / search / textarea share the same readable treatment.
    const head = css.slice(css.indexOf(".creator-app input[type='text']"), css.indexOf('{', css.indexOf(".creator-app input[type='text']")))
    expect(head).toContain("input[type='number']")
    expect(head).toContain('textarea')
  })

  it('placeholder is styled (weaker than a value, but present)', () => {
    const block = ruleBlock('.creator-app input::placeholder')
    expect(block).toMatch(/color:\s*#[0-9a-fA-F]{6}/)
    expect(block).toMatch(/opacity:\s*1/)
  })

  it('disabled / read-only stays legible — explicit colour and opacity:1', () => {
    const block = ruleBlock('.creator-app input:disabled')
    expect(block).toMatch(/color:\s*#[0-9a-fA-F]{6}/)
    expect(block).toMatch(/-webkit-text-fill-color:\s*#[0-9a-fA-F]{6}/)
    expect(block).toMatch(/opacity:\s*1/)
  })

  it('light-island inputs (card list / selected library row) are dark-on-white', () => {
    // The override group covers the card list and a selected Library row.
    expect(css).toContain('.creator-card-table input')
    expect(css).toContain(".creator-library-row[data-selected='true'] input")
    const block = ruleBlock('.creator-card-table input,')
    expect(block).toMatch(/background:\s*#ffffff/)
    expect(block).toMatch(/color:\s*#1a202c/)
  })

  it('light-island disabled inputs also stay readable', () => {
    const block = ruleBlock('.creator-card-table input:disabled')
    expect(block).toMatch(/color:\s*#[0-9a-fA-F]{6}/)
    expect(block).toMatch(/-webkit-text-fill-color:\s*#[0-9a-fA-F]{6}/)
  })

  it('does not introduce a white-on-white or black-on-black regression', () => {
    // dark input block: light text (e8edf4-ish) on dark bg (#0c1118)
    const dark = ruleBlock(".creator-app input[type='text']")
    expect(dark).not.toMatch(/color:\s*#0c1118/)
    expect(dark).not.toMatch(/color:\s*#000000/)
    // light-island block: dark text, never #ffffff text
    const light = ruleBlock('.creator-card-table input,')
    expect(light).not.toMatch(/color:\s*#ffffff/)
    expect(light).not.toMatch(/color:\s*#fff\b/)
  })
})
