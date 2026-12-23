// app/src/components/chart/builder/memberPane/runtimeOtherSymbolState.test.js
//
// ─── ⭐⭐ (2026-12-10) A SCRIPT WITH `var` STATE THAT READS ANOTHER SYMBOL IS DRAWN BAR BY BAR ON ITS OWN PANE ─────────
//
// The gallery's `market-direction-ftd` (SPY follow-through days, a `var` market state) and every script like it: the host
// lane refuses its unbounded `var` (`pine:state`), and the runtime lane declined it on its own pane by name ("it reads
// another symbol, which a script drawn bar by bar on its own pane is not handed yet"): the runtime document carried no
// spelling table, so the chart fetched nothing for its supply. The run already reads another symbol by the host's
// rules (`requestSupply.js`, RS RATING L5: same-timeframe reads on the other symbol's own session date, look-ahead off;
// the newest bar withheld unless known closed; any other gap refused or waited on BY NAME).
// Now the runtime document carries the host translation's `meta.otherSymbols`, the chart fetches by it
// (`otherSymbols.js::fetchableOtherSymbols`), and the run reads it.
// ⭐ ENGINE 135 — a request whose ARGUMENT is a value the script builds up runs the lines that build it on SPY's bars.
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { memberPaneDefinition } from './memberPaneDefinition'
import { __permitRuntimePaneForTests } from '../../engine/runtimePaneGate'
import { __allowEveryRuntimeScriptForTests } from '../../engine/runtimeKill'
import { fetchableOtherSymbols } from '../../engine/otherSymbols'
import { computeRuntimeColumns, resetRuntimeSessions, resetRuntimeLedgers } from '../../engine/runtime/runtimeColumns'

const flagOf = (rel) => (fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8')
  .match(/source\.(VITE_[A-Z0-9_]+)\s*===\s*'1'/) || [])[1]
vi.stubEnv(flagOf('src/components/chart/engine/objectsOnlyPaneGate.js'), '1')
vi.stubEnv(flagOf('src/components/chart/engine/runtimePaneGate.js'), '1')
beforeAll(() => { __permitRuntimePaneForTests(); __allowEveryRuntimeScriptForTests() })
afterEach(() => { resetRuntimeSessions(); resetRuntimeLedgers() })

const DAYS = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2026, 0, 5) + i * 86400000).toISOString().slice(0, 10))
const BARS = DAYS.map((t, i) => ({ t, o: 100, h: 102, l: 98, c: 100 + i, v: 1000 + i }))
// SPY up on even bars, down on odd ones: a `var` count of SPY's up closes is not the chart's own
const SPY_C = DAYS.map((_, i) => 500 + (i % 2 === 0 ? i : -i))
const SPY = DAYS.map((t, i) => ({ t, o: 500, h: 520, l: 480, c: SPY_C[i], v: 9000 }))
const CTX = { tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, historyFromListing: true, newestBarIsForming: false,
  exchangeOf: (t) => (t === 'SPY' ? 'NYSE Arca' : null),
  secondary: new Map([['SPY', { status: 'available', exchange: 'NYSE Arca', bars: SPY }]]) }

const STATE = `//@version=6
indicator("SPY up days")
s = request.security("AMEX:SPY", timeframe.period, close)
var float ups = 0
if s > s[1]
    ups += 1
plot(ups, "Ups")
`
let n = 0
const door = (source) => memberPaneDefinition({ source, id: `u_ros_${n += 1}`, name: 'ros' })

describe('the past of another symbol\'s request is the run\'s committed series (`s[1]`)', () => {
  const runSrc = (body) => {
    const doc = { id: `u_rosh${n += 1}`, meta: { runtimeHistory: 'listing' },
      compute: { kind: 'runtime', fn: `runtime:u_rosh${n}`, outputs: { a: 0 }, source: `//@version=6\nindicator("h")\n${body}\n` } }
    return Array.from(computeRuntimeColumns(doc, BARS, CTX).a).map((v) => (Number.isFinite(v) ? v : null))
  }
  const R = 'request.security("AMEX:SPY", timeframe.period, close)'
  const back = (k) => SPY_C.map((_, i) => (i >= k ? SPY_C[i - k] : null))
  it('`s[1]`, `s[2]`, `(s * 2)[1]` and an inline `request.security(…)[1]` read SPY\'s past (they were `na` on every bar)', () => {
    expect(runSrc(`s = ${R}\nplot(s[1])`)).toEqual(back(1))
    expect(runSrc(`s = ${R}\nplot(s[2])`)).toEqual(back(2))
    expect(runSrc(`s = ${R}\nplot((s * 2)[1])`)).toEqual(back(1).map((v) => (v === null ? null : 2 * v)))
    expect(runSrc(`plot(${R}[1])`)).toEqual(back(1))
  })
  it('CONTROL: `ta.change(s)` (always the run\'s) agrees with `s - s[1]`', () => {
    expect(runSrc(`s = ${R}\nplot(s - s[1])`)).toEqual(runSrc(`s = ${R}\nplot(ta.change(s))`))
  })
})

describe('`var` state over another symbol, on its own pane', () => {
  it('is a runtime document carrying the spelling table, and the chart fetches SPY for it', () => {
    const d = door(STATE)
    expect(d.ok, JSON.stringify(d.runtimeDeclined || d.reason)).toBe(true)
    expect(d.definition.compute.kind).toBe('runtime')
    expect(d.definition.meta.otherSymbols).toEqual([{ ticker: 'SPY', spellings: ['AMEX'] }])
    expect(fetchableOtherSymbols(d.definition)).toEqual(['SPY'])
  })

  it('the run counts SPY\'s up closes bar by bar (the newest bar, known closed, included)', () => {
    const d = door(STATE)
    const key = Object.keys(d.definition.compute.outputs)[0]
    const got = Array.from(computeRuntimeColumns(d.definition, BARS, CTX)[key])
    let ups = 0
    const want = SPY_C.map((c, i) => { if (i > 0 && c > SPY_C[i - 1]) ups += 1; return ups })
    expect(got).toEqual(want)
  })

  it('SPY not supplied: the run refuses BY NAME, never a silent value', () => {
    const d = door(STATE)
    const none = { ...CTX, secondary: new Map([['SPY', { status: 'no_data', exchange: 'NYSE Arca', bars: [] }]]) }
    expect(() => computeRuntimeColumns(d.definition, BARS, none)).toThrow(/SPY/)
  })

  it('⭐ a request whose argument is a value the script builds up counts SPY\'s own bars, never the chart\'s', () => {
    const d = door(`//@version=6
indicator("state in")
var float acc = 0
acc := acc + (close > close[1] ? 1 : 0)
s = request.security("AMEX:SPY", timeframe.period, acc)
plot(s)
`)
    expect(d.ok, JSON.stringify(d.runtimeDeclined || d.reason)).toBe(true)
    const got = Array.from(computeRuntimeColumns(d.definition, BARS, CTX)[Object.keys(d.definition.compute.outputs)[0]])
    let ups = 0
    expect(got).toEqual(SPY_C.map((c, i) => { if (i > 0 && c > SPY_C[i - 1]) ups += 1; return ups }))
    expect(got[got.length - 1]).not.toBe(BARS.length - 1)   // the chart's own closes rise on every bar
  })

  it('⛔ CONTROL: a formula (non-runtime) document with a recorded spelling but no Pine origin fetches by its trees only', () => {
    expect(fetchableOtherSymbols({ meta: { otherSymbols: [{ ticker: 'SPY', spellings: ['AMEX'] }] }, compute: { kind: 'ast' } }))
      .not.toContain('SPY')
  })
})
