// app/src/components/chart/engine/paramDerived.test.js
//
// A LENGTH WORKED OUT FROM A SETTING MOVES WITH THE SETTING. The oracle is the script itself: the same source with the new
// number written in it, built from scratch, must draw the line the moved setting draws.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { memberPaneDefinition } from '../builder/memberPane/memberPaneDefinition'
import { applyParamEdit } from '../builder/paramEdit'
import { derivedFromTrees } from '../builder/pineParamManifest'
import { projectMemberDocument as load } from './memberDocumentProjection'
import { validateDefinition } from './defSchema'
import * as registry from './nativeRegistry'
import { paramInputSpecs, specializeParams } from './paramInputs'
import { carryParam, evalDerived, markLost } from './ast/paramMarks'
import { toGraphDocument, hydrateGraphDocument } from './ast/graphDocument'
import { FN } from './ast/interpret'

const BARS = Array.from({ length: 400 }, (_, i) => {
  const c = 100 + 10 * Math.sin(i / 9) + i * 0.05 + (i % 7) * 0.3
  return { t: 1_640_000_000 + i * 86_400, o: c - 0.4, h: c + 1 + (i % 5) * 0.2, l: c - 1, c, v: 1000 + (i * 37) % 900 }
})
const src = (q, body, more = '') => `//@version=5\nindicator("W")\nq = input.int(${q}, "Length", minval=1)\n${more}${body}\n`
const stored = (q, body, more) => {
  const r = memberPaneDefinition({ source: src(q, body, more), id: 'u_de51de000001', name: 'W' })
  expect(r.ok, String(r.reason)).toBe(true)
  return r
}
const line = (def, inputs = {}) => {
  const out = registry.computeFor(def, BARS, inputs, { tf: 'D' })
  return Array.from(out[def.plots.find((p) => !p.hidden).key]).slice(-120).map((v) => (Number.isFinite(v) ? Number(v.toPrecision(10)) : null))
}
const length = (def) => paramInputSpecs(def).find((s) => s.label === 'Length')

const SHAPES = {
  'a Hull average written out': 'plot(ta.wma(2 * ta.wma(close, q / 2) - ta.wma(close, q), math.round(math.sqrt(q))))',
  'the same through a helper': 'h(s, n) => ta.wma(2 * ta.wma(s, math.round(n / 2)) - ta.wma(s, n), math.round(math.sqrt(n)))\nplot(h(close, q))',
  'an average less the price that many bars ago': 'plot(ta.sma(close, q) - close[q])',
  'one length and twice it': 'plot(ta.sma(close, q) - ta.sma(close, 2 * q))',
  'only worked-out shifts': 'r(k) => close[k * q] / close[(k + 1) * q] - 1\nplot(2 * r(0) + r(1) + r(2))',
  'ta.roc': 'plot(ta.roc(close, q))',
  'ta.mom': 'plot(ta.mom(close, q))',
  'ta.change': 'plot(ta.change(close, q))',
  'ta.vwma': 'plot(ta.vwma(close, q))',
  'ta.linreg, whose weights hold the length': 'plot(ta.linreg(close, q, 0))',
  'ta.linreg read back': 'plot(ta.linreg(close, q, 3))',
  'int() of a product': 'plot(ta.wma(close, int(q * 2)))',
  'a whole number out of a division': 'plot(ta.sma(close, int(q / 3)))',
  'an average over half the length': 'plot(ta.vwma(close, q / 2) - ta.roc(close, q / 4))',
  'the price half a length ago': 'plot(close - close[q / 2])',
  'a length chosen by the setting': 'n = q % 2 == 0 ? q + 1 : q\nplot(ta.sma(close, n) - ta.sma(close, q))',
  'a shift of a shift': 'x = close[q]\nplot(x[1] - close)',
  'the setting itself': 'plot(q)',
}

describe('⭐⭐ a moved setting draws the line the script draws at that number', () => {
  for (const [name, body] of Object.entries(SHAPES)) {
    it(name, () => {
      const def = load(stored(20, body).definition)
      const spec = length(def)
      const key = spec ? spec.key : (def.inputs.find((i) => i.key === 'q') || {}).key
      expect(key, 'the setting is offered').toBeTruthy()
      for (const to of [9, 30, 33]) {
        const want = line(load(stored(to, body).definition))
        expect(line(def, { [key]: to }), `at ${to}`).toEqual(want)
        expect(want, 'the oracle moves').not.toEqual(line(def))
      }
      expect(validateDefinition(def).errors || []).toEqual([])
    })
  }

  it('two settings in one length: either moves it, and so do both', () => {
    const more = 'w = input.int(3, "Wide", minval=1)\n'
    const body = 'plot(ta.sma(close, q * w) - ta.sma(close, q))'
    const def = load(stored(8, body, more).definition)
    const key = (label) => paramInputSpecs(def).find((s) => s.label === label).key
    const at = (q, w) => line(load(stored(q, body, more.replace('3', String(w))).definition))
    expect(line(def, { [key('Wide')]: 5 })).toEqual(at(8, 5))
    expect(line(def, { [key('Length')]: 11 })).toEqual(at(11, 3))
    expect(line(def, { [key('Length')]: 11, [key('Wide')]: 5 })).toEqual(at(11, 5))
  })

  it('a saved copy (the shared graph, read back) moves the same', () => {
    const body = 'plot(ta.roc(close, q), "A")\nplot(ta.sma(close, q / 2) - ta.sma(close, q), "B")'
    const doc = stored(20, body).definition
    const g = toGraphDocument(doc)
    expect(g.ok, g.reason).toBe(true)
    // one reference to a shared step for each place, and every path back as it was
    expect(g.definition.compute.paramDerived.places.every((p) => Number.isInteger(p.node) && p.at === undefined)).toBe(true)
    expect(Object.keys(g.definition.compute.graph.parameters)).toEqual(Object.keys(doc.compute.paramManifest))
    const read = hydrateGraphDocument(JSON.parse(JSON.stringify(g.definition)))
    const sorted = (d) => d.compute.paramDerived.places.map((p) => JSON.stringify([p.treeIndex === d.compute.scanPlot ? null : p.treeIndex, p.at, p.e, p.whole === true])).sort()
    expect(sorted(read)).toEqual(sorted(doc))
    const back = load(read)
    const want = load(stored(30, body).definition)
    const got = registry.computeFor(back, BARS, { [length(back).key]: 30 }, { tf: 'D' })
    const fresh = registry.computeFor(want, BARS, {}, { tf: 'D' })
    for (const p of want.plots.filter((x) => !x.hidden)) expect(Array.from(got[p.key]).slice(-100), p.key).toEqual(Array.from(fresh[p.key]).slice(-100))
  })
})

describe('⛔ a setting that would move part of a line is never offered', () => {
  it('a length that is how many terms a formula has (ta.cog is written out bar by bar) is no number of the formulas: its script is read again for it', () => {
    const r = stored(8, 'plot(ta.cog(close, q) + ta.sma(close, q))')
    expect(length(load(r.definition))).toBeUndefined()
    // (engine 165: offered all the same, `scriptSettings.test.js`; until then the pane said it was not)
    expect(r.definition.meta.scriptSettings.settings.map((s) => [s.key, s.type, s.default])).toEqual([['q', 'int', 8]])
    expect(r.notes.map((n) => n.note).join(' ')).not.toMatch(/`Length` decides how this formula is built/)
  })
  it('a formula edited by hand, whose worked-out length no longer is what the setting makes it', () => {
    const def = JSON.parse(JSON.stringify(stored(20, 'plot(ta.sma(close, q) - ta.sma(close, 2 * q))').definition))
    expect(length(load(def))).toBeTruthy()
    def.compute.ast.args[1].args[1].value = 55
    expect(length(load(def))).toBeUndefined()
  })
  it('a value that leaves a worked-out length no whole number is refused in words', () => {
    const def = load(stored(20, 'plot(ta.sma(close, q * 3 - 15) - ta.sma(close, q))').definition)
    expect(specializeParams(def, { [length(def).key]: 5 }).refused).toMatch(/Length at 5 does not fit this script/)
    expect(specializeParams(def, { [length(def).key]: 6 }).refused).toBeUndefined()
    const half = load(stored(20, 'plot(ta.sma(close, q * 1.5) - ta.sma(close, q))').definition)
    expect(specializeParams(half, { [length(half).key]: 9 }).refused).toMatch(/Length at 9 does not fit this script/)
    expect(specializeParams(half, { [length(half).key]: 8 }).refused).toBeUndefined()
  })
  it('a parameter part of a tree lost is named lost, and its places go with it', () => {
    const q = { type: 'num', value: 4 }
    Object.defineProperty(q, '__uctParamId', { value: 'p1', enumerable: false })
    const worked = carryParam({ type: 'num', value: 8 }, { type: 'op', name: '*', args: [q, { type: 'num', value: 2 }] })
    const ast = { type: 'call', name: 'sma', args: [{ type: 'series', name: 'close' }, worked] }
    const params = [{ id: 'p1', sourceName: 'q', title: 'Q', type: 'int', default: 4 }]
    expect(derivedFromTrees(params, [{ treeIndex: null, ast }]).derived.places).toEqual([{ treeIndex: null, at: '1', e: 0, whole: true }])
    markLost(ast, new Set(['p1']))
    const got = derivedFromTrees(params, [{ treeIndex: null, ast }])
    expect([...got.lost]).toEqual(['p1'])
    expect(got.derived).toBe(null)
  })
})

describe('the saved formula edited in the Builder', () => {
  it('moves every length worked out from the setting, in the one edit', () => {
    const body = 'plot(ta.sma(close, q) - ta.sma(close, 2 * q))'
    const doc = stored(20, body).definition
    const id = Object.keys(doc.compute.paramManifest)[0]
    const edited = applyParamEdit(doc, id, 30)
    expect(edited.ok, edited.error).toBe(true)
    expect(edited.definition.compute.source).toBe('sma(close, 30) - sma(close, 60)')
    expect(length(load(edited.definition)).default).toBe(30)
    expect(line(load(edited.definition), { [length(load(edited.definition)).key]: 9 })).toEqual(line(load(stored(9, body).definition)))
  })
  it('a formula that is one number (a plotted level) can be edited', () => {
    const doc = { compute: { ast: { type: 'num', value: 18 }, paramManifest: { p: { title: 'L', type: 'int', default: 18, locators: [{ treeIndex: null, astPath: [] }] } } } }
    expect(applyParamEdit(doc, 'p', 29).definition.compute.ast).toEqual({ type: 'num', value: 29 })
  })
})

// ── the arithmetic, and the server twin (`api/services/param_derived.py`, `tests/test_param_derived.py`) ──
const num = (value) => ({ type: 'num', value })
const P = { type: 'series', name: 'p' }
const op = (name, ...args) => ({ type: 'op', name, args })
const call = (name, ...args) => ({ type: 'call', name, args })
const EXPRS = [
  op('/', P, num(2)), op('-', op('*', P, num(2)), num(1)), op('u-', P), call('round', op('/', P, num(2))), call('round', op('u-', op('/', P, num(2)))),
  call('floor', call('sqrt', P)), call('ceil', op('/', P, num(3))), call('idiv', P, num(2)), call('mod', P, num(3)), call('abs', op('-', num(3), P)), call('sign', op('-', P, num(4))),
  call('max', op('/', P, num(2)), num(2)), call('min', P, num(5)), op('?:', op('==', call('mod', P, num(2)), num(0)), op('+', P, num(1)), P),
  op('/', num(6), P), op('>', P, num(3)), op('<', P, num(3)), op('>=', P, num(3)), op('<=', P, num(3)), op('!=', P, num(3)), call('ln', P), op('&&', P, P), call('sqrt', op('u-', P)),
]
const VALUES = [0, 1, 2, 3, 4, 5, 7.5, 20, 55]
const FIXTURE = path.resolve(process.cwd(), '..', 'tests', 'fixtures', 'ast', 'param_derived_parity.json')

describe('the arithmetic', () => {
  it('each function is the engine\'s own, half-way roundings and blanks included', () => {
    const grid = [-7.5, -2.5, -2, -0.5, 0, 0.5, 1, 2, 2.5, 3, 7.5, 20]
    for (const name of ['abs', 'sign', 'round', 'floor', 'ceil', 'sqrt']) {
      for (const x of grid) { const e = FN[name]([x])[0]; expect(evalDerived(call(name, P), () => x), `${name}(${x})`).toEqual(Number.isFinite(e) ? e + 0 : null) }
    }
    for (const name of ['max', 'min', 'mod', 'idiv']) {
      for (const x of grid) for (const y of grid) { const e = FN[name]([x], [y])[0]; expect((evalDerived(call(name, P, num(y)), () => x) ?? NaN) + 0, `${name}(${x}, ${y})`).toEqual(Number.isFinite(e) ? e + 0 : NaN) }
    }
  })
  it('the fixture both sides read (regenerate with PARAM_DERIVED_PARITY_WRITE=1)', () => {
    const body = 'plot(ta.linreg(close, q, 0), "A")\nplot(ta.wma(2 * ta.wma(close, q / 2) - ta.wma(close, q), math.round(math.sqrt(q))) - close[2 * q], "B")\nplot(close[q * 3], "C")'
    const doc = stored(20, body).definition
    const def = load(doc)
    const key = length(def).key
    const json = {
      _about: 'Written by app/src/components/chart/engine/paramDerived.test.js (PARAM_DERIVED_PARITY_WRITE=1), read by tests/test_param_derived.py.',
      exprs: EXPRS.map((expr) => ({ expr, at: VALUES.map((v) => { const n = evalDerived(expr, () => v); return [v, n === null ? null : n + 0] }) })),
      stored: doc, key, graph: toGraphDocument(doc).definition,
      cases: [9, 30, 1].map((v) => { const s = specializeParams(def, { [key]: v }); return s.refused ? { v, refused: s.refused } : { v, ast: s.compute.ast, trees: s.compute.trees } }),
    }
    if (process.env.PARAM_DERIVED_PARITY_WRITE === '1') fs.writeFileSync(FIXTURE, `${JSON.stringify(json, null, 1)}\n`)
    expect(JSON.parse(JSON.stringify(json))).toEqual(JSON.parse(fs.readFileSync(FIXTURE, 'utf8')))
  })
})
