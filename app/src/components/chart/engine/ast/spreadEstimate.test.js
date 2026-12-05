/**
 * THE BID-ASK SPREAD STAND-IN, held by the SHIPPED PARSER (2026-12-05).
 *
 * `api/data/spread_estimate.json` holds the estimator's TEXT (handed to the script lanes) and its TREE (handed to the
 * formula lane to copy). The server has no formula parser, so the two are held equal here, by the parser the chart
 * runs. `tests/test_spread_estimate.py` holds the tree's values equal to a plain-Python calculation of the paper.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parseFormula } from './parse'
import { collapseExpansions } from './callExpansions'

const EST = JSON.parse(fs.readFileSync(
  path.resolve(globalThis.process.cwd(), '..', 'api/data/spread_estimate.json'), 'utf8'))

describe('the spread estimate', () => {
  it('THE CASE: its text parses to exactly the stored tree', () => {
    const r = parseFormula(EST.formula)
    expect(r.ok).toBe(true)
    expect(collapseExpansions(r.ast)).toEqual(EST.tree)
  })

  it('CONTROL: another averaging length parses to another tree', () => {
    const r = parseFormula(EST.formula.replace(`, 0)), ${EST.length})`, `, 0)), ${EST.length + 1})`))
    expect(r.ok).toBe(true)
    expect(collapseExpansions(r.ast)).not.toEqual(EST.tree)
  })
})
