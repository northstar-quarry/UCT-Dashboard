// SWEEP T165 (2026-12-02): the post-earnings ADR recipe's formula, with its data read stood in by `volume`, parses to the
// tree its Python value rail interprets (tests/fixtures/authoring/post_earnings_adr_recipe.json;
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

  it('CONTROL: the real formula parses too, and a rolling 10-bar ADR is a different tree', () => {
    const real = parseFormula(FIXTURE.standin_formula.split(FIXTURE.standin).join(FIXTURE.read))
    expect(real.ok, String(real.error)).toBe(true)
    const rolling = parseFormula('100 * (sma(high / low, 10) - 1)')
    expect(collapseExpansions(rolling.ast)).not.toEqual(FIXTURE.tree)
  })
})
