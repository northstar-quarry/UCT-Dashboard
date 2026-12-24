// app/src/components/chart/engine/__tests__/proofOnce.test.js
//
// ─── THE CHECKS OF A TRANSLATED DOCUMENT, EACH MADE ONCE ──
//
// Timed 2026-12-23 on large scripts: two hashes per printed formula, the document's budget class once per plot, a digest
// for every node of a graph (5.3 s of one script's 17), its field names sorted at every node. Each answer here is held to
// the one the slow way gives.
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const budget = vi.hoisted(() => ({ documents: 0 }))
vi.mock('../ast/budget', async (original) => {
  const real = await original()
  return { ...real, documentBudget: (c) => { budget.documents += 1; return real.documentBudget(c) } }
})

import { astHash, parseFormula, sameCanonicalTree, carriesExactly, sha256Hex, CANONICAL_KEYS } from '../ast/parse'
import { buildGraph } from '../ast/graph'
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

describe('buildGraph: equal nodes are digested once', () => {
  const tagged = (value, id) => Object.defineProperty(num(value), '__uctParamId', { value: id, enumerable: false, configurable: true })

  it('⭐ a tree written out a thousand times over digests each different node once', () => {
    let t = op('+', close, num(1))
    for (let i = 0; i < 10; i += 1) t = op('+', clone(t), clone(t))
    let encoded = 0
    const encode = TextEncoder.prototype.encode
    TextEncoder.prototype.encode = function (...a) { encoded += 1; return encode.apply(this, a) }
    let g
    try { g = buildGraph({ a: t }) } finally { TextEncoder.prototype.encode = encode }
    expect(g.nodes.length).toBe(13)
    expect(encoded, 'one digest per different node').toBe(13)
    expect(sha256Hex('abc').slice(0, 8), 'control: the digest is the one counted').toBe('ba7816bf')
  })

  it('⛔ equal numbers under two settings stay two nodes, and an untagged one a third', () => {
    const g = buildGraph({ a: op('+', op('+', tagged(5, 'one'), tagged(5, 'two')), op('+', num(5), tagged(5, 'one'))) },
      { params: ['one', 'two'].map((id) => ({ id, sourceName: id, title: id, type: 'int', default: 5 })) })
    expect(g.nodes.filter((n) => n.type === 'num').length).toBe(3)
    expect(g.parameters.one.locators.length).toBe(1)
    expect(g.parameters.two.locators.length).toBe(1)
    expect(g.parameters.one.locators[0].node).not.toBe(g.parameters.two.locators[0].node)
  })
})

describe('carriesExactly: the keys of a node, in any order, and no other', () => {
  it('⛔ one missing, one more, one swapped: refused, with the words it always had', () => {
    expect(carriesExactly({ value: 1, type: 'num' }, CANONICAL_KEYS.num)).toBe(true)
    expect(carriesExactly({ type: 'num' }, CANONICAL_KEYS.num)).toBe(false)
    expect(carriesExactly({ type: 'num', value: 1, args: [] }, CANONICAL_KEYS.num)).toBe(false)
    expect(carriesExactly({ type: 'num', name: 'x' }, CANONICAL_KEYS.num)).toBe(false)
    for (const bad of [{ type: 'num' }, { type: 'num', value: 1, note: 'x' }, { type: 'num', name: 'x' }]) {
      const keys = Object.keys(bad).sort()
      expect(() => astHash(bad)).toThrow(`astHash: a num node must carry exactly [${[...CANONICAL_KEYS.num].sort()}] — got [${keys}]`)
      expect(() => buildGraph({ a: bad })).toThrow(`graph: a num node must carry exactly [${[...CANONICAL_KEYS.num].sort()}] — got [${keys}]`)
    }
  })
})
