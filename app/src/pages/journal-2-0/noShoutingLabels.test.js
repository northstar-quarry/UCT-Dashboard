// UCT Signature 1.3 (docs/uct-signature-style.md): plain words in sentence case. A label set in capitals by the
// stylesheet is the old look, and the Journal had 97 of them. Capitals stay where a member TYPES A TICKER, and on the
// options "cr" / "dr" tag, which is an abbreviation.
//
// `readdirSync`, not `fs.globSync`: the test machines run Node 20.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(globalThis.process.cwd(), 'src/pages/journal-2-0')
const CAPITALS_ALLOWED = new Set([
  'EmptyNamesAsk.module.css .input',
  'FirstRunSheet.module.css .input',
  'NoteEditorPage.module.css .tickerInput',
  'SetupsBoard.module.css .firstPlanInput',
  'SizeCalcBlock.module.css .symbol',
  'OptionStrategiesSection.module.css .entryTag',
])

function capitals(css, file) {
  const out = []
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    if (/text-transform:\s*uppercase/.test(m[2])) for (const s of m[1].split(',')) out.push(`${file} ${s.trim()}`)
  }
  return out
}

describe('labels in the Journal are sentence case', () => {
  const files = readdirSync(ROOT, { recursive: true }).map(String).filter((f) => f.endsWith('.module.css'))
  const found = files.flatMap((f) => capitals(readFileSync(join(ROOT, f), 'utf8'), f.split(/[\\/]/).pop()))

  it('reads the Journal\'s stylesheets', () => {
    expect(files.length).toBeGreaterThan(150)
    expect(capitals('.a, .b { text-transform: uppercase; }', 'x.css')).toEqual(['x.css .a', 'x.css .b'])
  })

  it('no stylesheet sets a label in capitals', () => {
    expect(found.filter((f) => !CAPITALS_ALLOWED.has(f))).toEqual([])
  })

  it('every allowed place still exists, so the list cannot go stale', () => {
    expect([...CAPITALS_ALLOWED].filter((f) => !found.includes(f))).toEqual([])
  })
})
