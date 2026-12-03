// ⭐⭐ E1b (2026-12-02) — A DOCUMENT'S TREES RUN UNDER THE DOCUMENT'S CLASS, AT INSTALL AND AT COMPUTE.
//
// `budget.js::documentBudget`: a document holding a running value anywhere (a sibling plot, a colour, its
// object program) keeps the recurrence class's lookback cap on EVERY tree, so a long recurrence-free window
// beside a running value is refused exactly as before E1b, and the same window in a document with no running
// value installs and computes. Measured through the install door (`validateUserDefinitions`) and the compute
// door (`computeFor`, with no install in between), the two places a document's trees meet the budget.
import { describe, it, expect, afterEach } from 'vitest'
import { validateUserDefinitions, clearUserDefinitions, computeFor } from '../nativeRegistry'
import { columnErrors } from '../astColumns'
import { parseFormula, astHash } from '../ast/parse'
import { lintRepaint } from '../ast/lint'
import { freshnessFor } from '../ast/freshness'
import { worstRepaint, stalestFreshness, treesHash } from '../ast/trees'
import { LOOKBACK_CAP, LOOKBACK_CLASS } from '../ast/budget'
import { makeBars } from './fakeChart'

afterEach(() => clearUserDefinitions())

const LONG = `highest(high, ${LOOKBACK_CAP[LOOKBACK_CLASS.RECURRENCE] + 40})`

function doc(sources) {
  const trees = Object.fromEntries(Object.entries(sources).map(([k, s]) => [k, parseFormula(s).ast]))
  const keys = Object.keys(trees)
  return {
    schemaVersion: 1,
    id: 'u_0000000e1bdoc',
    version: 1,
    compute: {
      kind: 'ast', fn: astHash(trees[keys[0]]), rev: 1, ast: trees[keys[0]], source: sources[keys[0]],
      trees, treesHash: treesHash(trees), scanPlot: keys[0], sources: { ...sources },
    },
    meta: {
      name: 'E1b', shortName: 'E1b', category: 'Custom', description: 'a long window beside another plot',
      tags: ['custom'], tier: 'premium',
      repaint: worstRepaint(Object.values(trees).map((t) => lintRepaint(t, { inputs: {} }).mode)),
      freshness: stalestFreshness(Object.values(trees).map((t) => freshnessFor(t, { inputs: {} }).mode)),
    },
    placement: { target: 'pane', pane: { height: 0.17 } },
    inputs: [],
    plots: keys.map((k, i) => ({ key: k, label: k, style: 'line', color: '#c9a84c', width: 1, role: i ? 'secondary' : 'primary' })),
  }
}

describe('E1b: a document\'s class decides every tree\'s lookback cap', () => {
  it('install: a long window installs beside a plain plot and is refused beside a running value', () => {
    const plain = validateUserDefinitions([doc({ long: LONG, avg: 'sma(close, 20)' })])
    expect(plain.errors).toEqual([])
    expect(plain.defs.length).toBe(1)
    const mixed = validateUserDefinitions([doc({ long: LONG, run: 'accum(close, max(self, close), 20)' })])
    expect(mixed.defs).toEqual([])
    expect(mixed.errors.join('\n')).toMatch(/budget:lookback/)
    expect(mixed.errors.join('\n')).toMatch(/compute\.trees\.long/)
  })

  it('compute: the same refusal reaches the compute door with no install in between', () => {
    const bars = makeBars(300)
    const refusalOf = (d) => {
      const errs = columnErrors(computeFor(d, bars, {}, { tf: 'D' })) || {}
      return JSON.stringify(errs.long || null)
    }
    const plain = refusalOf(doc({ long: LONG, avg: 'sma(close, 20)' }))
    const mixed = refusalOf(doc({ long: LONG, run: 'accum(close, max(self, close), 20)' }))
    expect(plain).not.toMatch(/budget:lookback|exceeds the lookback budget/)
    expect(mixed).toMatch(/budget:lookback|exceeds the lookback budget/)
  })
})
