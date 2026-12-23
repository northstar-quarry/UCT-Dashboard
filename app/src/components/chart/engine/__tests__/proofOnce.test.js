// app/src/components/chart/engine/__tests__/proofOnce.test.js
//
// ─── THE CHECKS OF A TRANSLATED DOCUMENT, EACH MADE ONCE ──
//
// Two checks were much of what a large script still waited for (2026-12-23): two hashes per printed formula, and the
// document's budget class once per plot. Each answer here is held to the one the slow way gives.
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const budget = vi.hoisted(() => ({ documents: 0 }))
vi.mock('../ast/budget', async (original) => {
  const real = await original()
  return { ...real, documentBudget: (c) => { budget.documents += 1; return real.documentBudget(c) } }
})

import { astHash, parseFormula, sameCanonicalTree } from '../ast/parse'
import { translatePine } from '../ast/pine'
import { validateUserDefinitions } from '../nativeRegistry'
import { lintRepaint } from '../ast/lint'
import { freshnessFor } from '../ast/freshness'
import { worstRepaint, stalestFreshness, treesHash } from '../ast/trees'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../..')
const num = (value) => ({ type: 'num', value })
const close = { type: 'series', name: 'close' }
const op = (name, ...args) => ({ type: 'op', name, args })
const clone = (v) => JSON.parse(JSON.stringify(v))
const doc = (sources) => {
  const trees = Object.fromEntries(Object.entries(sources).map(([k, s]) => [k, parseFormula(s).ast]))
  const keys = Object.keys(trees)
  return {
    schemaVersion: 1,
    id: 'u_0000000once',
    version: 1,
    compute: { kind: 'ast', fn: astHash(trees[keys[0]]), rev: 1, ast: trees[keys[0]], source: sources[keys[0]],
      trees, treesHash: treesHash(trees), scanPlot: keys[0], sources: { ...sources } },
    meta: { name: 'Once', shortName: 'Once', category: 'Custom', description: 'several plots', tags: ['custom'], tier: 'premium',
      repaint: worstRepaint(Object.values(trees).map((t) => lintRepaint(t, { inputs: {} }).mode)),
      freshness: stalestFreshness(Object.values(trees).map((t) => freshnessFor(t, { inputs: {} }).mode)) },
    placement: { target: 'pane', pane: { height: 0.17 } },
    inputs: [],
    plots: keys.map((k, i) => ({ key: k, label: k, style: 'line', color: '#c9a84c', width: 1, role: i ? 'secondary' : 'primary' })),
  }
}

describe('sameCanonicalTree: "the same" only where the two hashes are', () => {
  it('⭐ agrees with the hashes on every formula of the committed scripts, and on each with one place changed', () => {
    const dir = path.join(REPO, 'corpus/committed')
    const trees = []
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.pine')).sort().filter((_, i) => i % 6 === 0)) {
      for (const o of translatePine(fs.readFileSync(path.join(dir, f), 'utf8')).outputs || []) if (o.ast && JSON.stringify(o.ast).length < 60000) trees.push(o.ast)
    }
    expect(trees.length).toBeGreaterThan(40)
    let changed = 0
    trees.forEach((t, i) => {
      expect(sameCanonicalTree(clone(t), t)).toBe(true)
      const other = trees[(i + 1) % trees.length]
      expect(sameCanonicalTree(t, other) === true).toBe(astHash(t) === astHash(other))
      // one leaf changed, the last one a walk reaches from either end
      for (const last of [true, false]) {
        const moved = clone(t)
        let n = moved
        while (n.args && n.args.length) n = n.args[last ? n.args.length - 1 : 0]
        if (n.type === 'num') n.value += 1
        else if (n.type === 'series') n.name = n.name === 'close' ? 'open' : 'close'
        else continue
        changed += 1
        expect(sameCanonicalTree(moved, t)).toBe(false)
        expect(astHash(moved)).not.toBe(astHash(t))
      }
    })
    expect(changed).toBeGreaterThan(40)
  }, 120000)

  it('⛔ another operator, one argument more, the arguments the other way round: not the same', () => {
    const t = op('-', close, num(2))
    expect(sameCanonicalTree(t, op('+', close, num(2)))).toBe(false)
    expect(sameCanonicalTree(t, op('-', num(2), close))).not.toBe(true)
    const call = { type: 'call', name: 'max', args: [close, num(2)] }
    expect(sameCanonicalTree(call, { ...call, args: [close, num(2), num(3)] })).toBe(false)
    expect(sameCanonicalTree({ ...call, args: [close, num(2), num(3)] }, call)).toBe(false)
  })

  it('⛔ it never says "the same" for what only a hash can judge: minus zero, no number, a key that is not canonical', () => {
    expect(sameCanonicalTree(num(0), num(-0))).toBe(null)
    expect(sameCanonicalTree(num(NaN), num(NaN))).toBe(null)
    expect(sameCanonicalTree(num(1), num('1'))).not.toBe(true)
    expect(sameCanonicalTree(num(1), { ...num(1), note: 'x' })).toBe(false)
    expect(() => sameCanonicalTree({ ...num(1), note: 'x' }, num(1))).toThrow(/must carry exactly/)
  })
})

describe('one question per document', () => {
  it('⭐ the budget class is asked once however many plots there are', () => {
    const sources = Object.fromEntries([5, 6, 7, 8, 9, 10].map((n) => [`p${n}`, `sma(close, ${n})`]))
    budget.documents = 0
    const got = validateUserDefinitions([doc(sources)])
    expect(got.errors).toEqual([])
    expect(got.defs.length).toBe(1)
    expect(budget.documents).toBe(1)
  })
})
