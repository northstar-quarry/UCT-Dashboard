// ⭐⭐ GAP #1 (2026-11-30) — A JAVASCRIPT INDICATOR READS OTHER SYMBOLS AND HIGHER TIMEFRAMES, THROUGH THE FORMULA LANE.
//
// `bar.symbol('SPY', 'close')` and `bar.tf('W', 'close')` are the formula lane's `sym('SPY', close)` and
// `tf(close, 'W')`, computed by the registry's own `computeFor` on the chart's bars. Held here, on the P5 fixture both
// interpreters already share (`tests/fixtures/ast/p5_cross_context_parity.json`):
//   * the ratio `close / bar.symbol('SPY')` equals the formula lane's `close / sym('SPY', close)` BAR BY BAR;
//   * `bar.tf('W')` equals the formula lane's `tf(close, 'W')` and is never the forming week's close;
//   * the declaration is fetched as a formula's `sym` (one budget of 12) and refused WHOLE by name, nothing fetched;
//   * still-loading bars are computing (never run on a hole); every refusal is by its own name.
// The server twin: tests/test_script_lane_reads.py.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { computeFor, columnErrors } from './nativeRegistry'
import { validateDefinition } from './defSchema'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { fetchableOtherSymbols, resolveFormulaSymbols, symTickersOf } from './otherSymbols'
import { scriptReadPlan, scriptReadRefusal, readTree, readDefinition, SCRIPT_TIMEFRAMES } from './jsLane/scriptReads.js'
import { loadSandbox, runScript, ScriptLaneError } from './jsLane/jsSandbox.js'
import { checkJs, definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import CROSS from '../builder/authoring/crossContext.json'
import './jsLane/install.js'

const FX = JSON.parse(fs.readFileSync(path.resolve(globalThis.process.cwd(), '..', 'tests/fixtures/ast/p5_cross_context_parity.json'), 'utf8'))
const SECTORS = ['XLK', 'XLF', 'XLE', 'XLV', 'XLI', 'XLY', 'XLP', 'XLU', 'XLB', 'XLRE', 'XLC']
const CTX = (secondary) => ({ tf: FX.tf, symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false,
  secondary, exchangeOf: () => null })
const HELD = () => new Map([['SPY', { status: 'available', bars: FX.symbols.SPY }], ['QQQ', { status: 'available', bars: FX.symbols.QQQ }]])
const script = (source, compute = {}, outputs = ['r']) => ({ id: 'u_jsreads', name: 'js', version: 1,
  compute: { kind: 'script', fn: 'script:u_jsreads', rev: 1, source, ...compute }, outputs: outputs.map((key) => ({ key, type: 'line' })) })
const formula = (tree, id = 'u_formula') => ({ ...readDefinition({ id }, 'X', '', 'close'), id, compute: { kind: 'ast', fn: `f:${id}`, rev: 1, ast: tree } })
const close = { type: 'series', name: 'close' }
const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))
const same = (a, b) => {
  expect(a).toHaveLength(b.length)
  a.forEach((x, i) => { if (b[i] === null) expect(x, `${i}`).toBe(null); else expect(x, `${i}`).toBeCloseTo(b[i], 9) })
}

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

const RATIO = `indicator({ symbols: ['SPY'], timeframes: ['W'], outputs: { r: {}, w: {}, sw: {} }, compute(bar) {
  var s = bar.symbol('SPY', 'close')
  return { r: s === null ? null : bar.close / s, w: bar.tf('W', 'close'), sw: bar.symbol('spy', 'close', 'w') } } })`

/** 28 more tickers: with the eleven sectors and SPY, the whole budget */
const MORE = Array.from({ length: 28 }, (_, i) => `AA${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`)

describe('gap #1 — bar.symbol / bar.tf are the formula lane\'s reads', () => {
  it('⭐⭐ the ratio close / bar.symbol(SPY) equals the formula lane\'s close / sym(SPY, close), bar by bar', () => {
    const d = script(RATIO, { symbols: ['SPY'], timeframes: ['W'] }, ['r', 'w', 'sw'])
    const cols = computeFor(d, FX.bars, {}, CTX(HELD()))
    expect(columnErrors(cols)).toEqual({})
    const ref = computeFor(formula({ type: 'op', name: '/', args: [close, readTree('SPY', '', 'close')] }), FX.bars, {}, CTX(HELD()))
    expect(columnErrors(ref)).toEqual({})
    same(vals(cols.r), vals(ref.v))
    // SPY holds fewer bars than the chart: a day SPY lacks is unknown, never the bar before carried
    const spyDays = new Set(FX.symbols.SPY.map((b) => b.t))
    const missing = FX.bars.map((b, i) => (spyDays.has(b.t) ? -1 : i)).filter((i) => i >= 0)
    expect(missing.length).toBeGreaterThan(0)
    for (const i of missing) expect(vals(cols.r)[i]).toBe(null)
    // and SPY at the last closed week is the formula lane's sym('SPY', tf(close, 'W'))
    const sw = computeFor(formula(readTree('SPY', 'W', 'close'), 'u_sw'), FX.bars, {}, CTX(HELD()))
    same(vals(cols.sw), vals(sw.v))
  })

  it('⭐⭐ bar.tf(W) equals the formula lane\'s tf(close, W) and never shows the forming week', () => {
    const d = script(RATIO, { symbols: ['SPY'], timeframes: ['W'] }, ['r', 'w', 'sw'])
    const cols = computeFor(d, FX.bars, {}, CTX(HELD()))
    const ref = computeFor(formula(readTree('', 'W', 'close'), 'u_w'), FX.bars, {}, CTX(HELD()))
    same(vals(cols.w), vals(ref.v))
    const weekOf = (t) => { const d0 = new Date(Date.UTC(Math.floor(t / 10000), Math.floor(t / 100) % 100 - 1, t % 100)); const wd = (d0.getUTCDay() + 6) % 7; return d0.getTime() - wd * 86400000 }
    const lastClose = new Map()
    for (const b of FX.bars) lastClose.set(weekOf(b.t), b.c)
    const weeks = [...lastClose.keys()].sort((a, b) => a - b)
    const w = vals(cols.w)
    let seen = 0
    FX.bars.forEach((b, i) => {
      if (w[i] === null) return
      const prior = weeks.filter((k) => k < weekOf(b.t))
      expect(prior.length, `${i}`).toBeGreaterThan(0)
      expect(w[i], `${i}`).toBe(lastClose.get(prior[prior.length - 1]))          // the last CLOSED week
      if (lastClose.get(weekOf(b.t)) !== w[i]) seen += 1                        // never the week still forming
    })
    expect(seen).toBeGreaterThan(0)
  })

  it('a script reading SPY is fetched as a formula\'s sym is; the plan and trees are the one rule', () => {
    const d = script(RATIO, { symbols: ['SPY', 'brk.b'], timeframes: ['W'] })
    expect(symTickersOf(d)).toEqual(['BRK.B', 'SPY'])
    expect(fetchableOtherSymbols(d)).toEqual(['BRK-B', 'SPY'])
    expect(SCRIPT_TIMEFRAMES).toEqual(CROSS.scriptTimeframes)
    expect(scriptReadPlan(script('', { symbols: ['SPY'], timeframes: ['W'] })).map((r) => r.key)).toEqual([
      ...CROSS.scriptReadFields.map((f) => `SPY||${f}`), ...CROSS.scriptReadFields.map((f) => `SPY|W|${f}`),
      ...CROSS.scriptReadFields.map((f) => `|W|${f}`)])
    expect(readTree('XLK', 'W', 'close')).toEqual({ type: 'sym', value: 'XLK', args: [{ type: 'tf', value: 'W', args: [close] }] })
  })

  it('⛔ bars still loading: the script is computing (no run on a hole); a settled no-bars reads blank, never stops the run', () => {
    const d = script(RATIO, { symbols: ['SPY'], timeframes: ['W'] }, ['r', 'w', 'sw'])
    expect(computeFor(d, FX.bars, {}, CTX(new Map()))).toEqual({})
    expect(computeFor(d, FX.bars, {}, CTX(new Map([['SPY', { status: 'loading', bars: [] }]])))).toEqual({})
    // ⭐⭐ (2026-12-13, breadth-025) one read with no data is a column of blanks and a named notice
    // (`jsLaneMissingRead.test.js`), so what does not read it still draws
    const settled = computeFor(d, FX.bars, {}, CTX(new Map([['SPY', { status: 'no_data', bars: [] }]])))
    expect(columnErrors(settled)).toEqual({})
    expect(Array.from(settled.r).every((v) => Number.isNaN(v))).toBe(true)
  })
})

describe('gap #1 — every refusal by name (one rail per new refusal)', () => {
  it('⛔ more symbols than the budget: other-symbol:fan-out, and NOTHING is fetched for it', () => {
    const over = [...SECTORS, ...MORE, 'SPY', 'QQQ']
    const d = script("indicator({ symbols: [], outputs: { r: {} }, compute(bar) { return { r: 1 } } })", { symbols: over })
    expect(scriptReadRefusal(d)).toMatchObject({ guard: 'other-symbol:fan-out' })
    expect(fetchableOtherSymbols(d)).toEqual([])
    expect(columnErrors(computeFor(d, FX.bars, {}, CTX(HELD()))).r).toMatchObject({ guard: 'other-symbol:fan-out' })
    // forty are inside the budget (12 until 2026-12-30)
    expect(scriptReadRefusal(script('', { symbols: [...SECTORS, ...MORE, 'SPY'] }))).toBe(null)
    expect(CROSS.maxOtherSymbols).toBe(40)
  })

  it('⛔ the formula lane has the same budget: one sym read too many, and they fetch nothing and are refused other-symbol:fan-out', () => {
    let tree = readTree('SPY', '', 'close')
    for (const t of SECTORS.concat(MORE, ['QQQ'])) tree = { type: 'op', name: '+', args: [tree, readTree(t, '', 'close')] }
    const f = formula(tree, 'u_fan')
    expect(fetchableOtherSymbols(f)).toEqual([])
    const r = resolveFormulaSymbols(f, { secondary: HELD() })
    expect(r.served).toEqual([])
    expect(r.refused.every((x) => x.code === 'other-symbol:fan-out' && !x.pending)).toBe(true)
    // twelve: fetched
    let twelve = readTree('SPY', '', 'close')
    for (const t of SECTORS) twelve = { type: 'op', name: '+', args: [twelve, readTree(t, '', 'close')] }
    expect(fetchableOtherSymbols(formula(twelve, 'u_twelve'))).toHaveLength(12)
  })

  it('⛔ a spelling the store cannot hold: other-symbol:unservable; an index\'s letters: other-symbol:ambiguous', () => {
    const src = "indicator({ outputs: { r: {} }, compute(bar) { return { r: 1 } } })"
    expect(columnErrors(computeFor(script(src, { symbols: ['SPY;X'] }), FX.bars, {}, CTX(HELD()))).r)
      .toMatchObject({ guard: 'other-symbol:unservable' })
    expect(columnErrors(computeFor(script(src, { symbols: ['VIX'] }), FX.bars, {}, CTX(HELD()))).r)
      .toMatchObject({ guard: 'other-symbol:ambiguous' })
  })

  it('⛔ a timeframe the lane does not read: script:timeframe', () => {
    const src = "indicator({ outputs: { r: {} }, compute(bar) { return { r: 1 } } })"
    expect(columnErrors(computeFor(script(src, { timeframes: ['45'] }), FX.bars, {}, CTX(HELD()))).r)
      .toMatchObject({ guard: 'script:timeframe' })
  })

  it('⛔ a source declaring what the document was not saved with: script:reads-undeclared', () => {
    const cols = computeFor(script(RATIO, { symbols: ['SPY'] }, ['r', 'w', 'sw']), FX.bars, {}, CTX(HELD()))
    expect(columnErrors(cols).r).toMatchObject({ guard: 'script:reads-undeclared' })
    expect(columnErrors(cols).r.message).toContain('W')
    expect(columnErrors(cols).r.message).toContain('not saved with')       // the declaration check, before any read
  })

  it('⛔ a read the host refuses stops the run under ITS name, even when the script caught the error', async () => {
    const Q = await loadSandbox()
    const src = "indicator({ symbols: ['SPY'], outputs: { r: {} }, compute(bar) { try { return { r: bar.symbol('SPY') } } catch (e) { return { r: 1 } } } })"
    const run = () => runScript(Q, src, { bars: FX.bars, reads: { symbols: ['SPY'], timeframes: [],
      read: () => ({ guard: 'other-symbol:no-bars', message: 'not in hand' }) } })
    expect(run).toThrow(ScriptLaneError)
    expect(run).toThrow(expect.objectContaining({ code: 'other-symbol:no-bars' }))
  })

  it('⛔ a script cannot ask the host for a read it did not declare', async () => {
    const Q = await loadSandbox()
    const src = "indicator({ symbols: ['SPY'], outputs: { r: {} }, compute(bar) { return { r: JSON.parse(__hostRead('AAPL||close')).v ? 1 : 0 } } })"
    expect(() => runScript(Q, src, { bars: FX.bars, reads: { symbols: ['SPY'], timeframes: [],
      read: () => ({ v: FX.bars.map(() => 1) }) } })).toThrow(expect.objectContaining({ code: 'script:reads-undeclared' }))
  })

  it('a run with no host reader (the builder\'s check) reads null, and the check refuses an over-budget declaration', async () => {
    const ok = await checkJs(RATIO, { bars: FX.bars })
    expect(ok).toMatchObject({ ok: true })
    expect(ok.meta).toMatchObject({ symbols: ['SPY'], timeframes: ['W'] })
    const stored = definitionFromScript({ source: RATIO }, ok.meta, { id: 'u_stored' })
    expect(stored.compute).toMatchObject({ symbols: ['SPY'], timeframes: ['W'] })
    expect(definitionFromScript({ source: 'x' }, { outputs: { a: {} } }, { id: 'u_plain' }).compute).not.toHaveProperty('symbols')
    const many = `indicator({ symbols: ${JSON.stringify([...SECTORS, ...MORE, 'SPY', 'QQQ'])}, outputs: { r: {} }, compute(bar) { return { r: bar.symbol('SPY') } } })`
    const bad = await checkJs(many, { bars: FX.bars })
    expect(bad.ok).toBe(false)
    expect(bad.error).toContain('other-symbol:fan-out')
  })

  it('a stored declaration that is not a list of names is a schema error', () => {
    const errs = (d) => validateDefinition(d).errors.filter((e) => e.startsWith('compute'))
    expect(errs(script('indicator({})', { symbols: ['SPY'], timeframes: ['W'] }))).toEqual([])
    expect(errs(script('indicator({})', { symbols: 'SPY' })).join(' ')).toContain('compute.symbols')
    expect(errs(script('indicator({})', { timeframes: [7] })).join(' ')).toContain('compute.timeframes')
  })
})
