// ⭐⭐ (2026-12-13, rank 4 of path-69-to-99) A JAVASCRIPT INDICATOR'S BENCHMARK AND COLOURS ARE MEMBER SETTINGS.
//
// Set A state_machine-031 / relative_strength-021: the benchmark (QQQ, SMH) was hard-coded in `symbols`, so changing it
// needed a chat turn; style_heavy-018: the zone colours were literals. Held here:
//   * a `symbol` setting is stored as an upper-cased ticker text box that is a READ (`scriptRead: 'symbol'`), its default
//     joins `compute.symbols`, and the run reads the MEMBER'S choice (`bar.symbol(bar.input.vs)`): the ratio at SPY
//     equals the formula lane's close / sym(SPY, close), at the default QQQ the formula lane's close / sym(QQQ, close);
//   * a `color` setting is stored as a colour the panel renders; its value is the colour the run paints with;
//   * CONTROLS: int / float / bool are stored exactly as before; a bad ticker or colour default is not stored;
//     `scriptDocumentAt` adds nothing at the default.
// The server twin of `scriptDocumentAt` is `alert_user_series.script_document_at` (tests/test_alert_script_inputs*.py).
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { computeFor, columnErrors } from './nativeRegistry'
import { validateDefinition } from './defSchema'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { readTree, readDefinition, scriptDocumentAt, scriptReadsOf } from './jsLane/scriptReads.js'
import { checkJs, definitionFromScript, storedInputOf } from '../builder/authoring/jsScriptAnswer.js'
import './jsLane/install.js'

const FX = JSON.parse(fs.readFileSync(path.resolve(globalThis.process.cwd(), '..', 'tests/fixtures/ast/p5_cross_context_parity.json'), 'utf8'))
const CTX = () => ({ tf: FX.tf, symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false,
  secondary: new Map([['SPY', { status: 'available', bars: FX.symbols.SPY }], ['QQQ', { status: 'available', bars: FX.symbols.QQQ }]]),
  exchangeOf: () => null })
const close = { type: 'series', name: 'close' }
const formula = (tree, id) => ({ ...readDefinition({ id }, 'X', '', 'close'), id, compute: { kind: 'ast', fn: `f:${id}`, rev: 1, ast: tree } })
const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))
const same = (a, b) => {
  expect(a).toHaveLength(b.length)
  a.forEach((x, i) => { if (b[i] === null) expect(x, `${i}`).toBe(null); else expect(x, `${i}`).toBeCloseTo(b[i], 9) })
}

const RS = `indicator({
  name: 'RS vs benchmark', pane: 'own',
  inputs: {
    len: { type: 'int', default: 50, min: 2, max: 500, label: 'RS average' },
    vs: { type: 'symbol', default: 'qqq', label: 'Benchmark' },
    up: { type: 'color', default: '#26a69a', label: 'Leading colour' },
    showAvg: { type: 'bool', default: true, label: 'Show RS average' },
  },
  symbols: [],
  outputs: { rs: { type: 'line', label: 'RS', color: '#2962ff', barColor: true } },
  compute(bar) {
    const b = bar.symbol(bar.input.vs, 'close')
    const rs = b === null ? null : bar.close / b
    return { rs: rs === null ? null : { value: rs, color: bar.input.up } }
  },
})`

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

async function stored() {
  const ok = await checkJs(RS, { bars: FX.bars })
  expect(ok).toMatchObject({ ok: true })
  return definitionFromScript({ source: RS }, ok.meta, { id: 'u_rs_typed' })
}

describe('rank 4 — symbol and colour settings of a JavaScript indicator', () => {
  it('⭐⭐ the stored document holds a benchmark text box that is a read, a colour, and the old kinds as before', async () => {
    const d = await stored()
    const by = Object.fromEntries(d.inputs.map((i) => [i.key, i]))
    expect(by.vs).toMatchObject({ type: 'string', default: 'QQQ', label: 'Benchmark', case: 'upper', scriptRead: 'symbol' })
    expect(by.up).toEqual({ key: 'up', label: 'Leading colour', type: 'color', default: '#26a69a' })
    // CONTROL: an int and a bool are written exactly as before this change
    expect(by.len).toEqual({ key: 'len', label: 'RS average', type: 'int', default: 50, min: 2, max: 500 })
    expect(by.showAvg).toEqual({ key: 'showAvg', label: 'Show RS average', type: 'bool', default: true })
    // the default ticker is declared, so the chart fetches it before any run
    expect(d.compute.symbols).toEqual(['QQQ'])
    expect(validateDefinition(d).errors || []).toEqual([])
  })

  it('⭐⭐ the run reads the MEMBER\'S benchmark: at SPY it is close / sym(SPY), at the default close / sym(QQQ)', async () => {
    const d = await stored()
    const at = (inputs) => computeFor(d, FX.bars, inputs, CTX())
    const spy = at({ vs: 'SPY' })
    expect(columnErrors(spy)).toEqual({})
    const refSpy = computeFor(formula({ type: 'op', name: '/', args: [close, readTree('SPY', '', 'close')] }, 'u_ref_spy'), FX.bars, {}, CTX())
    same(vals(spy.rs), vals(refSpy.v))
    const dflt = at({})
    expect(columnErrors(dflt)).toEqual({})
    const refQqq = computeFor(formula({ type: 'op', name: '/', args: [close, readTree('QQQ', '', 'close')] }, 'u_ref_qqq'), FX.bars, {}, CTX())
    same(vals(dflt.rs), vals(refQqq.v))
    // the two differ, so the setting moved the answer
    expect(vals(spy.rs).some((v, i) => v !== null && vals(dflt.rs)[i] !== null && Math.abs(v - vals(dflt.rs)[i]) > 1e-9)).toBe(true)
  })

  it('⭐ the colour setting is the colour the run paints with', async () => {
    const d = await stored()
    const a = computeFor(d, FX.bars, { up: '#ff0000' }, CTX())
    const b = computeFor(d, FX.bars, {}, CTX())
    const ca = vals(a.rs__color).filter((v) => v !== null)
    const cb = vals(b.rs__color).filter((v) => v !== null)
    expect(ca.length).toBeGreaterThan(0)
    expect(ca.length).toBe(cb.length)
    // the painted bars moved with the setting
    expect(ca.filter((v, i) => v !== cb[i]).length).toBeGreaterThan(ca.length / 2)
  })

  it('scriptDocumentAt adds the chosen ticker to the reads, and nothing at the default', async () => {
    const d = await stored()
    expect(scriptDocumentAt(d, {})).toBe(d)
    expect(scriptDocumentAt(d, { vs: 'QQQ' })).toBe(d)
    const moved = scriptDocumentAt(d, { vs: 'spy' })
    expect(scriptReadsOf(moved).symbols).toEqual(['QQQ', 'SPY'])
    expect(scriptDocumentAt(d, { vs: 'SPY' })).toBe(moved)              // memoised: the same object at the same choice
  })

  it('an EMPTY ticker default is a box for the member to fill: stored, valid, and read only once filled', async () => {
    // ⚰️ (P5564n capability-N044) a trade planner's eight ticker boxes defaulted to '' were dropped: nothing to type into
    const box = storedInputOf('t1', { type: 'symbol', default: '', label: 'Trade 1 ticker' })
    expect(box).toMatchObject({ key: 't1', type: 'string', default: '', scriptRead: 'symbol', case: 'upper' })
    expect(storedInputOf('t1', { type: 'symbol', default: '  ' })).toMatchObject({ default: '' })
    const d = { ...(await stored()), inputs: [box] }
    expect(validateDefinition(d).ok, JSON.stringify(validateDefinition(d).errors)).toBe(true)
    expect(scriptDocumentAt(d, {})).toBe(d)
    expect(scriptReadsOf(scriptDocumentAt(d, { t1: 'nvda' })).symbols).toContain('NVDA')
  })

  it('CONTROL: a default the panel cannot hold is not stored (a bad ticker, a colour name)', () => {
    expect(storedInputOf('vs', { type: 'symbol', default: '^VIX' })).toBe(null)
    expect(storedInputOf('c', { type: 'color', default: 'red' })).toBe(null)
    expect(storedInputOf('x', { type: 'timeframe', default: '1D' })).toBe(null)   // (a 'text' setting is a text box since 2026-12-19)
    expect(storedInputOf('c', { type: 'colour', default: '#26a69a33' })).toMatchObject({ type: 'color', default: '#26a69a33' })
  })
})
