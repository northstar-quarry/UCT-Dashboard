// ⭐⭐ (2026-12-21, set n N044) `bar.ticker`: the chart's own symbol, readable by a JavaScript indicator wherever one runs
// in the browser (a direct run, the chart's page run, the background worker, the builder's check). A planner for trades the
// member types in decided "is this trade on this chart" by comparing another symbol's close to this bar's, because a
// program could not read where it runs. Each run site is asked on one symbol and, as the control, on another.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane, installScriptSandbox } from './scriptColumns'
import { createJsWorkerClient } from './jsLane/jsWorkerClient.js'
import { answerJob } from './jsLane/jsWorkerCore.js'
import { packBars, scriptTicker } from './jsLane/packBars.js'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { checkJs } from '../builder/authoring/jsScriptAnswer'
import TABLE from './jsLane/helperTable.json'
import './jsLane/install.js'

const BARS = Array.from({ length: 40 }, (_, i) => ({ t: 1767225600 + i * 86400, o: 10, h: 11, l: 9, c: 10 + (i % 7), v: 1000 + i }))
// 1 on the chart of AAPL, 0 on any other: the name is compared, never a price
const ON_AAPL = "indicator({ pane: 'own', outputs: { r: {} }, compute(bar) { return { r: bar.ticker === 'AAPL' ? 1 : 0 } } })"
// a trade the member typed, with the ticker as they typed it: drawn only on that ticker's chart
const TYPED = `indicator({ pane: 'price', inputs: { t1: { type: 'text', default: '', label: 'Trade 1 ticker' }, e1: { type: 'float', default: 0, label: 'Trade 1 entry' } },
  outputs: { entry: {} }, compute(bar) { const mine = String(bar.input.t1).trim().toUpperCase() === bar.ticker; return { entry: mine ? bar.input.e1 : null } } })`
const script = (source, key = 'r') => ({ id: `u_tk${Math.random().toString(36).slice(2, 8)}`, name: 'js', version: 1,
  compute: { kind: 'script', fn: 'script:u_tk', rev: 1, source }, plots: [{ key, style: 'line' }], placement: { target: 'own' } })
const ctx = (sym) => ({ tf: 'D', sym, symbol: { ticker: sym }, newestBarIsForming: false, exchangeOf: () => null })
const all = (col, v) => Array.from(col).every((x) => x === v)

let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

describe('bar.ticker in one run', () => {
  it('is the symbol the host names, trimmed and upper case', () => {
    const read = (ticker) => runScript(Q, "indicator({ outputs: { v: { type: 'value' } }, compute(bar) { if (bar.isLast) bar.table('t', 'top_right', [['[' + bar.ticker + ']']]); return { v: 1 } } })",
      { bars: BARS, ticker }).drawings[0].cells[0].props.text
    expect(read('AAPL')).toBe('[AAPL]')
    expect(read(' brk.b ')).toBe('[BRK.B]')
  })
  it('CONTROL: a run the host names no symbol for reads \'\' (text, never null), and no typed ticker equals it', () => {
    const r = runScript(Q, "indicator({ outputs: { kind: { type: 'value' }, len: { type: 'value' }, hit: { type: 'value' } }, compute(bar) { return { kind: typeof bar.ticker === 'string' ? 1 : 0, len: bar.ticker.toLowerCase().length, hit: bar.ticker === 'AAPL' ? 1 : 0 } } })", { bars: BARS })
    expect(all(r.columns.kind, 1) && all(r.columns.len, 0) && all(r.columns.hit, 0)).toBe(true)
    for (const not of [null, undefined, 7, {}, '   ']) expect(scriptTicker(not)).toBe('')
  })
  it('a program cannot rename the chart', () => {
    const r = runScript(Q, "indicator({ outputs: { v: {} }, compute(bar) { try { bar.ticker = 'MSFT' } catch (e) { /* refused */ } return { v: bar.ticker === 'AAPL' ? 1 : 0 } } })", { bars: BARS, ticker: 'AAPL' })
    expect(all(r.columns.v, 1)).toBe(true)
  })
  it('the writer\'s table holds its row, handed over only when an ask names a ticker, with the steer to compare by name', () => {
    expect(TABLE.bar.map((r) => r[0])).toContain('ticker')
    const gate = TABLE.gated.ticker
    expect(gate.say).toMatch(/=== bar\.ticker/)
    expect(gate.say).toMatch(/Never by price/)
    const named = (ask) => new RegExp(gate.when).test(ask.toLowerCase())
    expect(named('Let me type in up to 8 trades (ticker, side, entry, stop). When I open one of those tickers draw its entry')).toBe(true)
    expect(named('show my positions with their stops')).toBe(true)
    expect(named('plot a 20 ema')).toBe(false)
    expect(named('rsi with a 50 line, green above and red below')).toBe(false)
  })
})

describe('on the chart (the page\'s own run)', () => {
  it('reads the chart\'s symbol; CONTROL: the same bars on another symbol read that one', () => {
    const def = script(ON_AAPL)
    const here = computeFor(def, BARS, {}, ctx('AAPL'))
    expect(columnErrors(here)).toEqual({})
    expect(all(here.r, 1)).toBe(true)
    // the same document, settings and bars: only the symbol differs, and the answer is that symbol's own
    const there = computeFor(def, BARS, {}, ctx('MSFT'))
    expect(all(there.r, 0)).toBe(true)
    expect(all(computeFor(def, BARS, {}, ctx('aapl')).r, 1)).toBe(true)
  })
  it('a trade typed for this ticker draws here and not on another chart', () => {
    const def = script(TYPED, 'entry')
    const typed = { t1: ' aapl', e1: 187.5 }
    expect(all(computeFor(def, BARS, typed, ctx('AAPL')).entry, 187.5)).toBe(true)
    expect(Array.from(computeFor(def, BARS, typed, ctx('MSFT')).entry).some((v) => Number.isFinite(v))).toBe(false)
    // nothing typed: the empty slot is no chart's
    expect(Array.from(computeFor(def, BARS, {}, ctx('AAPL')).entry).some((v) => Number.isFinite(v))).toBe(false)
  })
})

describe('the builder\'s check', () => {
  const NEEDS = "indicator({ outputs: { v: {} }, compute(bar) { if (bar.ticker !== 'AAPL') throw new Error('not on AAPL: [' + bar.ticker + ']'); return { v: 1 } } })"
  it('runs on the chart\'s symbol, from the box\'s chart and from the studio\'s', async () => {
    expect((await checkJs(NEEDS, { bars: BARS, symbol: 'AAPL' })).ok).toBe(true)
    expect((await checkJs(NEEDS, { bars: BARS, ctx: { sym: 'AAPL' } })).ok).toBe(true)
  })
  it('CONTROL: on another symbol it is that symbol', async () => {
    const other = await checkJs(NEEDS, { bars: BARS, symbol: 'MSFT' })
    expect(other.ok).toBe(false)
    expect(other.error).toMatch(/\[MSFT\]/)
  })
})

// Last in this file: it installs the worker for the rest of it (`jsLaneFitHistory.test.js`).
describe('in the background worker (the member\'s chart, and each cell of a multi-chart)', () => {
  const posted = []
  const settle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve() }
  const thread = () => {
    const w = { terminated: false, terminate() { w.terminated = true },
      postMessage(m) { posted.push(m.ticker); queueMicrotask(() => { if (!w.terminated) w.onmessage?.({ data: answerJob(Q, structuredClone(m)) }) }) } }
    return w
  }
  beforeEach(() => { posted.length = 0; installScriptSandbox({ client: createJsWorkerClient({ factory: thread }), pack: packBars, load: async () => { throw new Error('page') } }) })

  it('each chart\'s run is handed its own symbol, two charts of one indicator at once', async () => {
    const def = script(ON_AAPL)
    // two cells, the same indicator and bars, different symbols, both asked before either answers
    computeFor(def, BARS, {}, { ...ctx('AAPL'), hostPane: 'cell-1' })
    computeFor(def, BARS, {}, { ...ctx('MSFT'), hostPane: 'cell-2' })
    await settle()
    expect(posted).toEqual(['AAPL', 'MSFT'])
    expect(all(computeFor(def, BARS, {}, { ...ctx('AAPL'), hostPane: 'cell-1' }).r, 1)).toBe(true)
    expect(all(computeFor(def, BARS, {}, { ...ctx('MSFT'), hostPane: 'cell-2' }).r, 0)).toBe(true)
  })
})
