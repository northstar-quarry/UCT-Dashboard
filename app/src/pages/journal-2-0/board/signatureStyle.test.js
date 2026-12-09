// The UCT Signature rules the boards keep, read off the source: names are sentence case, and gold marks only what
// is current, chosen or focused (never decoration).
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import catalogue from './catalogue.json'
import { PARTS } from './parts'
import { PRESETS } from './presets'

// Words that keep a capital inside a name: they are written that way everywhere in the app.
const KEEPS_CAPITAL = new Set(['P&L', 'R'])
const laterCapitals = name => String(name).split(/[\s,:()/-]+/).slice(1).filter(w => /^[A-Z]/.test(w) && !KEEPS_CAPITAL.has(w))

const css = readFileSync(resolve(process.cwd(), 'src/pages/journal-2-0/board/Board.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selector: m[1].trim(), body: m[2] }))
const GOLD = /--ut-gold|#c9a84c/i
const MARKS_STATE = /\[aria-(selected|pressed|checked|current)='?(true|page)'?\]|:focus-visible/
// gold in a rule any of whose selectors is a resting element (not current, chosen or focused)
const isDecoration = r => GOLD.test(r.body) && !r.selector.split(',').every(sel => MARKS_STATE.test(sel))

describe('UCT Signature on the boards', () => {
  it('every name a member reads is sentence case', () => {
    const names = [
      ...catalogue.widgets.map(w => w.name), ...catalogue.groups,
      ...PRESETS.map(p => p.name), ...PARTS.map(p => p.name),
    ]
    expect(names.length).toBeGreaterThan(150)
    const wrong = names.filter(n => !/^[A-Z0-9]/.test(n) || laterCapitals(n).length)
    expect(wrong).toEqual([])
  })

  it('CONTROL: a Title Case name is seen, and the kept capitals are not', () => {
    expect(laterCapitals('Net By Setup')).toEqual(['By', 'Setup'])
    expect(laterCapitals('Net P&L by setup, in R')).toEqual([])
  })

  it('gold is only on what is current, chosen or focused', () => {
    const gold = rules.filter(r => GOLD.test(r.body))
    // The sheet does use gold (the open board's underline), so the check sees it. Focus rings and ticks are
    // light grey since the 2026-12-09 polish (the spec keeps both out of gold), so the count is small.
    expect(gold.length).toBeGreaterThan(0)
    expect(gold.filter(isDecoration).map(r => r.selector)).toEqual([])
  })

  it('CONTROL: gold on a resting element is decoration, gold on a chosen one is not', () => {
    const resting = { selector: '.title', body: 'color: var(--ut-gold);' }
    const chosen = { selector: ".tab[aria-selected='true'], .x:focus-visible", body: 'color: var(--ut-gold);' }
    expect(isDecoration(resting)).toBe(true)
    expect(isDecoration(chosen)).toBe(false)
    expect(isDecoration({ selector: ".tab[aria-selected='true'], .title", body: 'border-color: #C9A84C;' })).toBe(true)
  })
})
