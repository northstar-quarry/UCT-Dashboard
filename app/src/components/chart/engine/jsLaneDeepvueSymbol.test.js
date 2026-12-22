// (2026-12-22) `bar.symbolInfo` OF A PASTED DEEPVUE PROGRAM NAMES THE CHART IT RUNS ON. The paste layer gave it
// `symbol: null` always, so a program that looks its ticker up in a table by `(bar.symbolInfo || {}).symbol` drew nothing.
// Asked wherever a program runs in the browser: one run, the page's run, the background worker, and one runtime that runs
// the same program for two symbols. The server's twin is `tests/test_deepvue_symbol_info.py`. The program is this test's own.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane, installScriptSandbox } from './scriptColumns'
import { createJsWorkerClient } from './jsLane/jsWorkerClient.js'
import { answerJob } from './jsLane/jsWorkerCore.js'
import { packBars, barTimeMs } from './jsLane/packBars.js'
import { loadSandbox, runScript, DRAWING_CAPS } from './jsLane/jsSandbox.js'
import { PRELUDE } from './jsLane/prelude.js'
import './jsLane/install.js'

const BARS = Array.from({ length: 30 }, (_, i) => ({ t: 1767225600 + i * 86400, o: 10, h: 11, l: 9, c: 10 + (i % 7), v: 1000 + i }))
/** A port of `compute`, in the shape `port_deepvue` writes. */
const ported = (outputs, compute) => `var __dvH = { name: "Lookup", pane: "own", timeframes: [], symbols: [], reqs: {  } };
globalThis.__dvDef = { name: 'Lookup', panel: 'separate', params: {}, outputs: ${outputs}, compute(bar) { ${compute} } };
indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));`
// a table of the program's own, looked up by the chart's ticker in compute and written in a table on the last bar
const LOOKUP = ported("{ level: { type: 'line' } }", `
  const LEVELS = { AAPL: 187.5, MSFT: 402 };
  const sym = (bar.symbolInfo || {}).symbol;
  if (bar.isLast) bar.table('t', 'top_right', 1, 1, {}).cell(0, 0, sym + '/' + bar.symbolInfo.ticker + '/' + bar.ticker, {});
  return { level: LEVELS[sym] === undefined ? null : LEVELS[sym] };`)
const all = (col, v) => col.length === BARS.length && Array.from(col).every((x) => x === v)
const none = (col) => Array.from(col).every((x) => !Number.isFinite(x))
const cellOf = (r) => r.drawings.find((d) => d.kind === 'table').cells[0].props.text
const def = { id: 'u_dvsym', name: 'Lookup', version: 1, compute: { kind: 'script', fn: 'script:u_dvsym', rev: 1, source: LOOKUP },
  plots: [{ key: 'level', style: 'line' }], placement: { target: 'own' } }
const ctx = (sym) => ({ tf: 'D', sym, symbol: { ticker: sym }, newestBarIsForming: false, exchangeOf: () => null })

let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

describe('bar.symbolInfo in one run', () => {
  it('names the chart in compute, and in a table drawn on the last bar, as bar.ticker spells it', () => {
    const r = runScript(Q, LOOKUP, { bars: BARS, ticker: ' aapl ' })
    expect(all(r.columns.level, 187.5)).toBe(true)
    expect(cellOf(r)).toBe('AAPL/AAPL/AAPL')
  })
  it('with no ticker both are null (never an empty string), and bar.ticker stays text', () => {
    const src = ported("{ ok: { type: 'line' } }", "const s = bar.symbolInfo; return { ok: s.symbol === null && s.ticker === null && bar.ticker === '' ? 1 : 0 };")
    for (const ticker of [undefined, null, '', '  ', 7]) expect(all(runScript(Q, src, { bars: BARS, ticker }).columns.ok, 1)).toBe(true)
  })
  it('the name and the exchange, which no host hands a run, stay null; the rest is as it was', () => {
    const src = ported("{ ok: { type: 'line' } }", "const s = bar.symbolInfo; return { ok: s.name === null && s.exchange === null && s.mintick === 0.01 && s.sessionHours.regular === '0930-1600' ? 1 : 0 };")
    expect(all(runScript(Q, src, { bars: BARS, ticker: 'AAPL' }).columns.ok, 1)).toBe(true)
  })
})

describe('one runtime, one program, two symbols', () => {
  // no host reuses a runtime today (each run is a fresh one): this holds the layer to it if one ever does
  const levels = (source, tickers) => {
    const vm = Q.newContext()
    try {
      const ev = (code) => { const h = vm.unwrapResult(vm.evalCode(code)); const v = vm.dump(h); h.dispose(); return v }
      ev(PRELUDE); ev(source)
      return tickers.map((ticker) => JSON.parse(ev(`__run(${JSON.stringify({ bars: BARS.map((b) => [b.o, b.h, b.l, b.c, b.v, barTimeMs(b.t)]),
        inputs: {}, data: {}, caps: DRAWING_CAPS, ...(ticker ? { ticker } : {}) })})`)).columns.level[BARS.length - 1])
    } finally { vm.dispose() }
  }
  it('each run reads its own symbol, in both orders, and none after one', () => {
    expect(levels(LOOKUP, ['AAPL', 'MSFT'])).toEqual([187.5, 402])
    expect(levels(LOOKUP, ['MSFT', 'AAPL'])).toEqual([402, 187.5])
    expect(levels(LOOKUP, ['AAPL', null, 'MSFT'])).toEqual([187.5, null, 402])
  })
  it('what a program writes on symbolInfo in one run is not there in the next', () => {
    const writes = ported("{ level: { type: 'line' } }", "const s = bar.symbolInfo; if (bar.index === 0) s.found = s.mine === undefined ? 0 : 1; s.mine = 1; return { level: s.found };")
    expect(levels(writes, ['AAPL', 'MSFT'])).toEqual([0, 0])
  })
})

describe('on the chart (the page\'s own run)', () => {
  it('the same document, settings and bars answer for each symbol, in both orders (the result cache is keyed by it)', () => {
    for (const order of [['AAPL', 'MSFT', 'AAPL'], ['MSFT', 'AAPL', 'MSFT']]) {
      resetScriptColumns()
      for (const sym of order) {
        const cols = computeFor(def, BARS, {}, ctx(sym))
        expect(columnErrors(cols)).toEqual({})
        expect(all(cols.level, sym === 'AAPL' ? 187.5 : 402)).toBe(true)
      }
      expect(none(computeFor(def, BARS, {}, ctx('NVDA')).level)).toBe(true)
    }
  })
})

// Last in this file: it installs the worker for the rest of it.
describe('in the background worker', () => {
  const settle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve() }
  const thread = () => {
    const w = { terminated: false, terminate() { w.terminated = true },
      postMessage(m) { queueMicrotask(() => { if (!w.terminated) w.onmessage?.({ data: answerJob(Q, structuredClone(m)) }) }) } }
    return w
  }
  it('two charts of one program each read their own symbol', async () => {
    installScriptSandbox({ client: createJsWorkerClient({ factory: thread }), pack: packBars, load: async () => { throw new Error('page') } })
    const at = (sym) => computeFor(def, BARS, {}, { ...ctx(sym), hostPane: `cell-${sym}` })
    at('AAPL'); at('MSFT')
    await settle()
    expect(all(at('AAPL').level, 187.5)).toBe(true)
    expect(all(at('MSFT').level, 402)).toBe(true)
  })
})
