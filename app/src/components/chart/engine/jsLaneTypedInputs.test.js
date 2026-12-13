// ⭐⭐ (2026-12-12, plan-beat-deepvue S1 / S4) THE JAVASCRIPT LANE'S TYPED SETTINGS, end to end:
//   * one schema (`jsLane/inputSchema.json`): the prelude checks a NEW build against it by name (`script:input`), a saved
//     indicator's run never is (no schema handed), and every type maps to the panel's own vocabulary;
//   * each type reaches the run as the member set it: a source, a select, a colour, a symbol (a read the chart fetches
//     like a declared one), a timeframe, a session (`bar.inSession`), a text;
//   * the settings panel renders every type (desktop dialog and the inspector the phone sheet shares);
//   * an edit put in an indicator's place keeps the member's values (S4, `instanceSwap.carriedInputs`);
//   * a saved indicator's stored settings are exactly what they were (the int / float / bool mapping is unchanged).
// The server twin: tests/test_script_settings_typed.py.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { computeFor, columnErrors } from './nativeRegistry'
import { validateDefinition } from './defSchema'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { readTree, readDefinition, scriptDocumentAt } from './jsLane/scriptReads.js'
import { instanceDocumentForFetch } from './symbolInputs.js'
import { fetchableOtherSymbols } from './otherSymbols'
import { loadSandbox, runScript, ScriptLaneError } from './jsLane/jsSandbox.js'
import { INPUT_SCHEMA, SCRIPT_INPUT_TYPES, storedInputOf, strictInputSchema } from './jsLane/inputSchema.js'
import { checkJs, definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { fieldFromInput, sessionInputCommit } from '../indicatorRegistry'
import { carriedInputs } from './instanceSwap'
import CROSS from '../builder/authoring/crossContext.json'
import './jsLane/install.js'

const ROOT = path.resolve(globalThis.process.cwd(), '..')
const FX = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/ast/p5_cross_context_parity.json'), 'utf8'))
const BANK = JSON.parse(fs.readFileSync(path.join(ROOT, 'api/data/js_example_bank.json'), 'utf8')).programs
const CTX = (secondary) => ({ tf: FX.tf, symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false,
  secondary, exchangeOf: () => null })
const HELD = () => new Map([['SPY', { status: 'available', bars: FX.symbols.SPY }], ['QQQ', { status: 'available', bars: FX.symbols.QQQ }]])
const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))

let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

// 5-minute bars over two New York sessions (EST: 09:30 is 14:30 UTC), for the session setting
const INTRA = Array.from({ length: 2 * 78 }, (_, i) => {
  const c = 100 + Math.sin(i / 5)
  return { t: Date.UTC(2026, 2, 2 + Math.floor(i / 78), 14, 30 + 5 * (i % 78)) / 1000, o: c, h: c + 1, l: c - 1, c, v: 1000 + i }
})
const DAILY = FX.bars.slice(0, 80)

const TYPED = `indicator({
  name: 'Typed', pane: 'own',
  inputs: {
    len:  { type: 'int', default: 5, min: 1, max: 50, step: 1, label: 'Length', group: 'Inputs', tooltip: 'Bars averaged' },
    lvl:  { type: 'float', default: 1.5, label: 'Level', group: 'Levels' },
    on:   { type: 'bool', default: true, label: 'Show' },
    src:  { type: 'source', default: 'close', label: 'Source' },
    kind: { type: 'select', default: 'SMA', options: ['SMA', 'EMA'], label: 'Average' },
    up:   { type: 'color', default: '#26a69a', label: 'Rising colour', group: 'Colours', inline: 'c' },
    note: { type: 'text', default: 'hi', label: 'Note' },
    rth:  { type: 'session', default: '0930-1000', label: 'Session' },
  },
  outputs: { avg: { type: 'line', barColor: true }, inside: { type: 'value' } },
  compute(bar) {
    const a = bar.input.kind === 'EMA' ? bar.ta.ema(bar.input.src, bar.input.len) : bar.ta.sma(bar.input.src, bar.input.len)
    return { avg: { value: a, color: bar.input.up }, inside: bar.inSession(bar.input.rth) ? 1 : 0 }
  },
})`

describe('S1 — one typed schema', () => {
  it('the schema lists the ten types the plan names, and the prelude is handed it whole on a new build only', () => {
    expect(SCRIPT_INPUT_TYPES).toEqual(['int', 'float', 'bool', 'source', 'select', 'color', 'symbol', 'timeframe', 'session', 'text'])
    const s = strictInputSchema()
    expect(s.tickerPattern).toBe(CROSS.tickerPattern)
    expect(s.timeframes).toEqual(CROSS.scriptTimeframes)
    for (const t of SCRIPT_INPUT_TYPES) expect(INPUT_SCHEMA.stored[t], t).toBeTruthy()
  })

  it('⭐⭐ a new build declaring a setting outside the schema is refused BY NAME; a saved one still runs exactly as before', () => {
    const bad = [
      [`{ x: { type: 'number2', default: 1 } }`, /inputs\.x\.type is one of int, float/],
      [`{ x: { type: 'int', default: 1.5 } }`, /a whole number/],
      [`{ x: { type: 'select', default: 'C', options: ['A', 'B'] } }`, /one of its options/],
      [`{ x: { type: 'select', default: 'A' } }`, /lists its options/],
      [`{ x: { type: 'source', default: 'typical' } }`, /one of open, high/],
      [`{ x: { type: 'color', default: 'red' } }`, /#RRGGBB/],
      [`{ x: { type: 'symbol', default: '$SPX' } }`, /a ticker/],
      [`{ x: { type: 'timeframe', default: '15' } }`, /one of W, M, D/],
      [`{ x: { type: 'session', default: '9:30-16:00' } }`, /a session such as/],
      [`{ x: { type: 'float', default: 5, max: 2 } }`, /outside its min and max/],
      [`{ x: { type: 'int', default: 5, colour: 'x' } }`, /is not a setting's field/],
      [`{ x: { type: 'bool' } }`, /needs a default/],
    ]
    for (const [inputs, rx] of bad) {
      const src = `indicator({ inputs: ${inputs}, outputs: { v: {} }, compute(bar) { return { v: bar.close } } })`
      let err = null
      try { runScript(Q, src, { bars: DAILY, strict: true }) } catch (e) { err = e }
      expect(err, inputs).toBeInstanceOf(ScriptLaneError)
      expect(err.code, inputs).toBe('script:input')
      expect(err.message, inputs).toMatch(rx)
      // ⛔ the same declaration on a SAVED indicator's run (no schema handed) draws, as it always did
      expect(runScript(Q, src, { bars: DAILY }).columns.v.length, inputs).toBe(DAILY.length)
    }
    // aliases the lane always took stay legal: number, boolean, colour, options / enum, string
    const ok = `indicator({ inputs: { a: { type: 'number', default: 1 }, b: { type: 'boolean', default: false },
      c: { type: 'colour', default: '#fff' }, d: { type: 'options', default: 'x', options: ['x'] }, e: { type: 'string', default: '' } },
      outputs: { v: {} }, compute(bar) { return { v: bar.close } } })`
    expect(() => runScript(Q, ok, { bars: DAILY, strict: true })).not.toThrow()
  })

  it('⭐⭐ every type reaches the run as the member set it', () => {
    const at = (inputs) => runScript(Q, TYPED, { bars: INTRA, inputs, strict: true })
    const base = at({})
    const sma5 = vals(base.columns.avg)
    expect(sma5[4]).toBeCloseTo(INTRA.slice(0, 5).reduce((s, b) => s + b.c, 0) / 5, 9)
    // the source and the select move the line; the length moves the window
    expect(vals(at({ src: 'high' }).columns.avg)[4]).toBeCloseTo(sma5[4] + 1, 9)
    expect(vals(at({ kind: 'EMA' }).columns.avg)).not.toEqual(sma5)
    expect(vals(at({ len: 3 }).columns.avg)[2]).not.toBe(null)
    // a colour setting paints the bars (the packed word of '#26A69A' at its default, of the member's colour after)
    expect(base.columns.avg__color[10]).toBe(0x9AA626)
    expect(at({ up: '#FF0000' }).columns.avg__color[10]).toBe(0x0000FF)
    // a session setting: 09:30-10:00 New York is the first six 5-minute bars of each session, then a wider one
    const inside = vals(base.columns.inside)
    expect(inside.slice(0, 8)).toEqual([1, 1, 1, 1, 1, 1, 0, 0])
    expect(inside.slice(78, 85)).toEqual([1, 1, 1, 1, 1, 1, 0])
    expect(vals(at({ rth: '0930-1600' }).columns.inside).every((v) => v === 1)).toBe(true)
    expect(vals(at({ rth: '0930-1600:7' }).columns.inside).every((v) => v === 0)).toBe(true)  // Saturdays only
  })

  it('⭐⭐ the stored definition holds every type in the panel\'s vocabulary, and validates', async () => {
    const check = await checkJs(TYPED, { bars: INTRA })
    expect(check.ok).toBe(true)
    const def = definitionFromScript({ source: TYPED, name: 'Typed' }, check.meta, { id: 'u_typed' })
    const by = Object.fromEntries(def.inputs.map((i) => [i.key, i]))
    expect(by.len).toEqual({ key: 'len', label: 'Length', type: 'int', default: 5, min: 1, max: 50, step: 1, group: 'Inputs', tooltip: 'Bars averaged' })
    expect(by.src).toMatchObject({ type: 'enum', default: 'close' })
    expect(by.src.options.map((o) => o[0])).toEqual(INPUT_SCHEMA.sources)
    expect(by.kind).toMatchObject({ type: 'enum', options: [['SMA', 'SMA'], ['EMA', 'EMA']] })
    expect(by.up).toMatchObject({ type: 'color', default: '#26a69a', group: 'Colours', inline: 'c' })
    expect(by.note).toMatchObject({ type: 'string', default: 'hi' })
    expect(by.rth).toMatchObject({ type: 'session', default: '0930-1000' })
    expect(validateDefinition(def).errors || []).toEqual([])
    // and each renders as a real control (the dialog and the inspector both read `fieldFromInput`)
    expect(fieldFromInput(by.len)).toMatchObject({ type: 'number', min: 1, max: 50, step: 1 })
    expect(fieldFromInput(by.on)).toMatchObject({ type: 'toggle' })
    expect(fieldFromInput(by.src)).toMatchObject({ type: 'select' })
    expect(fieldFromInput(by.kind)).toMatchObject({ type: 'select' })
    expect(fieldFromInput(by.up)).toMatchObject({ type: 'color' })
    expect(fieldFromInput(by.note)).toMatchObject({ type: 'text' })
    expect(fieldFromInput(by.rth)).toMatchObject({ type: 'session' })
    expect(sessionInputCommit('0930-1600:23456')).toMatchObject({ ok: true })
    expect(sessionInputCommit('9:30')).toMatchObject({ ok: false })
  })

  it('⛔ a session, a symbol read or a timeframe read on a document that is not a JavaScript indicator is still refused', () => {
    const formula = { ...readDefinition({ id: 'u_f' }, 'X', '', 'close'), id: 'u_f',
      inputs: [{ key: 's', type: 'session', default: '0930-1600' }] }
    expect((validateDefinition(formula).errors || []).join(' ')).toMatch(/session/)
    const marked = { ...formula, inputs: [{ key: 's', type: 'string', default: 'SPY', scriptRead: 'symbol' }] }
    expect((validateDefinition(marked).errors || []).join(' ')).toMatch(/only a JavaScript indicator/)
  })
})

describe('S1 — a symbol or timeframe setting is a read, fetched before the run', () => {
  const VS = `indicator({ inputs: { vs: { type: 'symbol', default: 'SPY', label: 'Compare with' } },
    outputs: { r: {} }, compute(bar) { const s = bar.symbol(bar.input.vs, 'close'); return { r: s === null ? null : bar.close / s } } })`

  it('⭐⭐ the default is declared up front (fetched before any run), the member\'s choice is fetched and read', async () => {
    const check = await checkJs(VS, { bars: FX.bars })
    expect(check.ok).toBe(true)
    expect(check.meta.symbols).toEqual(['SPY'])
    const def = definitionFromScript({ source: VS }, check.meta, { id: 'u_vs' })
    expect(def.compute.symbols).toEqual(['SPY'])
    expect(def.inputs[0]).toMatchObject({ key: 'vs', type: 'string', default: 'SPY', scriptRead: 'symbol', case: 'upper', pattern: CROSS.tickerPattern })
    expect(fieldFromInput(def.inputs[0])).toMatchObject({ type: 'text', case: 'upper' })
    expect(validateDefinition(def).errors || []).toEqual([])
    // the chart fetches the member's choice for this instance (and the declared default)
    expect(fetchableOtherSymbols(instanceDocumentForFetch(def, { inputs: { vs: 'qqq' } }))).toEqual(['QQQ', 'SPY'])
    expect(scriptDocumentAt(def, {})).toBe(def)
    expect(scriptDocumentAt(def, { vs: 'QQQ' })).toBe(scriptDocumentAt(def, { vs: 'QQQ' }))
    // and the run reads it: close / QQQ is the formula lane's close / sym('QQQ', close), bar by bar
    const cols = computeFor(def, FX.bars, { vs: 'QQQ' }, CTX(HELD()))
    expect(columnErrors(cols)).toEqual({})
    const ref = computeFor({ ...readDefinition({ id: 'u_ref' }, 'X', '', 'close'), id: 'u_ref',
      compute: { kind: 'ast', fn: 'f:u_ref', rev: 1, ast: { type: 'op', name: '/', args: [{ type: 'series', name: 'close' }, readTree('QQQ', '', 'close')] } } },
    FX.bars, {}, CTX(HELD()))
    const a = vals(cols.r); const b = vals(ref.v)
    expect(a.filter((x) => x !== null).length).toBeGreaterThan(10)
    a.forEach((x, i) => { if (b[i] === null) expect(x).toBe(null); else expect(x).toBeCloseTo(b[i], 9) })
  })

  it('a timeframe setting is a menu of the timeframes a script reads, and the run reads the chosen one', async () => {
    const HT = `indicator({ inputs: { htf: { type: 'timeframe', default: 'W', label: 'Higher timeframe' } },
      outputs: { w: {} }, compute(bar) { return { w: bar.tf(bar.input.htf, 'close') } } })`
    const check = await checkJs(HT, { bars: FX.bars })
    expect(check.ok).toBe(true)
    expect(check.meta.timeframes).toEqual(['W'])
    const def = definitionFromScript({ source: HT }, check.meta, { id: 'u_htf' })
    expect(def.inputs[0]).toMatchObject({ type: 'enum', default: 'W', scriptRead: 'timeframe' })
    expect(def.inputs[0].options.map((o) => o[0])).toEqual(CROSS.scriptTimeframes)
    expect(scriptDocumentAt(def, { htf: 'M' }).compute.timeframes).toEqual(['W', 'M'])
    const cols = computeFor(def, FX.bars, { htf: 'M' }, CTX(HELD()))
    expect(columnErrors(cols)).toEqual({})
    const ref = computeFor({ ...readDefinition({ id: 'u_m' }, '', 'M', 'close'), id: 'u_m' }, FX.bars, {}, CTX(HELD()))
    expect(vals(cols.w)).toEqual(vals(ref.v))
  })
})

describe('S4 — an edit keeps the member\'s settings', () => {
  const def = (inputs) => ({ id: 'x', inputs })
  it('⭐⭐ each value whose setting the edit still declares (same key, same type, admitted) comes along', () => {
    const from = def([{ key: 'len', type: 'int', default: 14 }, { key: 'kind', type: 'enum', default: 'SMA', options: [['SMA', 'SMA'], ['EMA', 'EMA']] },
      { key: 'gone', type: 'float', default: 1 }, { key: 'retyped', type: 'int', default: 1 }, { key: 'up', type: 'color', default: '#26a69a' },
      { key: 'widened', type: 'int', default: 2 }, { key: 'note', type: 'color', default: '#000000' }])
    const to = { ...def([{ key: 'len', type: 'int', default: 20, min: 1, max: 30 }, { key: 'kind', type: 'enum', default: 'SMA', options: [['SMA', 'SMA']] },
      { key: 'retyped', type: 'bool', default: false }, { key: 'up', type: 'color', default: '#26a69a' },
      { key: 'widened', type: 'float', default: 2 }, { key: 'note', type: 'string', default: '' }]) }
    expect(carriedInputs({ len: 21, kind: 'EMA', gone: 3, retyped: 5, up: '#FF0000', widened: 3, note: '#FFFFFF' }, from, to))
      .toEqual({ len: 21, up: '#FF0000', widened: 3 })              // EMA is no longer an option; gone and retyped start fresh,
    //                                                                 and a colour that became text is not the same setting
    expect(carriedInputs({ len: 99 }, from, to)).toEqual({})        // past the new max: the new default
  })
})

describe('saved indicators: no stored setting changes', () => {
  // the int / float / bool mapping exactly as it stood before the typed schema (5697ae78e7 jsScriptAnswer.js)
  const LEGACY_KINDS = { int: 'int', float: 'float', number: 'float', bool: 'bool', boolean: 'bool' }
  const legacy = (meta) => Object.entries((meta && meta.inputs) || {})
    .filter(([, s]) => s && LEGACY_KINDS[s.type])
    .map(([key, s]) => ({ key, label: s.label || key, type: LEGACY_KINDS[s.type], default: s.default,
      ...(typeof s.min === 'number' ? { min: s.min } : {}), ...(typeof s.max === 'number' ? { max: s.max } : {}) }))

  it('⭐⭐ every proven program of the bank maps to the same stored inputs, byte for byte (their columns: tests/test_script_settings_typed.py)', () => {
    let compared = 0
    for (const p of BANK) {
      if (/\bsymbols\s*:\s*\[\s*'/.test(p.source) || /\btimeframes\s*:\s*\[\s*'/.test(p.source)) continue
      let meta
      try { meta = runScript(Q, p.source, { bars: FX.bars }).meta } catch { continue }
      const plain = Object.values(meta.inputs || {}).every((s) => s && LEGACY_KINDS[s.type] && s.step === undefined
        && s.group === undefined && s.tooltip === undefined && s.inline === undefined)
      if (!plain) continue
      const now = Object.entries(meta.inputs || {}).map(([k, s]) => storedInputOf(k, s)).filter(Boolean)
      expect(JSON.stringify(now), p.id).toBe(JSON.stringify(legacy(meta)))
      compared += 1
    }
    expect(compared).toBeGreaterThan(60)
  })
})
