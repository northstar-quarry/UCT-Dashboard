// SWEEP T165 (2026-12-02): the post-earnings ADR recipe's formula, with its two data reads stood in by bar fields, parses
// to the tree its Python value rail interprets (tests/fixtures/authoring/post_earnings_adr_recipe.json;
// tests/test_door_sweep_patterns_dec2.py holds the fixture's text to the recipe and the tree's values to a reference).
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parseFormula } from './parse'
import { collapseExpansions } from './callExpansions'

const FIXTURE = JSON.parse(fs.readFileSync(
  path.resolve(globalThis.process.cwd(), '..', 'tests/fixtures/authoring/post_earnings_adr_recipe.json'), 'utf8'))

describe('the post-earnings ADR recipe (T165)', () => {
  it('parses to the tree its value rail interprets', () => {
    const r = parseFormula(FIXTURE.standin_formula)
    expect(r.ok, String(r.error)).toBe(true)
    expect(collapseExpansions(r.ast)).toEqual(FIXTURE.tree)
  })

  // (turn-guards headroom, 2026-12-02) tests/test_turn_guards.py sizes the recipe AS WRITTEN: this tree with each
  // stand-in put back as its read_tree. Held here: that is exactly what the parser gives for the real formula.
  it('the real formula is this tree with each stand-in put back as its read', () => {
    let real = FIXTURE.standin_formula
    for (const s of FIXTURE.standins) real = real.replace(new RegExp(`\\b${s.as}\\b`, 'g'), s.read)
    const byField = Object.fromEntries(FIXTURE.standins.map((s) => [s.as, s.read_tree]))
    for (const s of FIXTURE.standins) {
      const read = parseFormula(s.read)
      expect(read.ok, String(read.error)).toBe(true)
      expect(collapseExpansions(read.ast)).toEqual(s.read_tree)
    }
    let swapped = 0
    const putBack = (n) => {
      if (n && n.type === 'series' && byField[n.name]) { swapped += 1; return byField[n.name] }
      return n && Array.isArray(n.args) ? { ...n, args: n.args.map(putBack) } : n
    }
    const parsed = parseFormula(real)
    expect(parsed.ok, String(parsed.error)).toBe(true)
    expect(collapseExpansions(parsed.ast)).toEqual(putBack(FIXTURE.tree))
    expect(swapped).toBeGreaterThan(10)
  })

  it('CONTROL: the real formula parses too, and a rolling 10-bar ADR is a different tree', () => {
    let real = FIXTURE.standin_formula
    // each stand-in is a bar field the recipe itself never reads, so putting the read back is a plain swap
    for (const s of FIXTURE.standins) real = real.replace(new RegExp(`\\b${s.as}\\b`, 'g'), s.read)
    const parsed = parseFormula(real)
    expect(parsed.ok, String(parsed.error)).toBe(true)
    const rolling = parseFormula('100 * (sma(high / low, 10) - 1)')
    expect(collapseExpansions(rolling.ast)).not.toEqual(FIXTURE.tree)
  })
})
