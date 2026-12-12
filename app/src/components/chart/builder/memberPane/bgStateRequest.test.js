// app/src/components/chart/builder/memberPane/bgStateRequest.test.js
//
// ⭐⭐ (2026-12-11, gallery market-direction-ftd) — A STATE-COLOURED `bgcolor` WHOSE STATE READS ANOTHER SYMBOL'S
// REQUEST IS PAINTED. BG-STATE (#4828) reads such a colour from the per-bar run on a host document
// (`runtimeReadPaints`), but that run (`runtimeObjectValues`) refused any script that requests other bars, and an
// input read inside the request (`ta.lowest(low, lowLen)`) refused `runtime:input-state` before it: the gallery's
// FTD background painted 0 bars. On the pane lane the run is now supplied its requests from the chart's
// other-symbol cache, and a scalar input inside a request is its settled value. Each bar's colour is checked here
// against the state recomputed by hand from the requested bars.
import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { memberPaneDefinition } from './memberPaneDefinition'
import { computeFor } from '../../engine/nativeRegistry'
import { __permitRuntimePaneForTests } from '../../engine/runtimePaneGate'
import { __allowEveryRuntimeScriptForTests } from '../../engine/runtimeKill'

const flagOf = (rel) => (fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8')
  .match(/source\.(VITE_[A-Z0-9_]+)\s*===\s*'1'/) || [])[1]
afterEach(() => vi.unstubAllEnvs())
const armPane = () => {
  vi.stubEnv(flagOf('src/components/chart/engine/objectsOnlyPaneGate.js'), '1')
  vi.stubEnv(flagOf('src/components/chart/engine/runtimePaneGate.js'), '1')
  __permitRuntimePaneForTests()
  __allowEveryRuntimeScriptForTests()
}

const N = 120
const day = (i) => new Date(Date.UTC(2025, 0, 6) + i * 86400000).toISOString().slice(0, 10)
// SPY: falls 40 bars, chops, then rallies with up days
const SPY = Array.from({ length: N }, (_, i) => {
  const c = i < 40 ? 600 - i : i < 70 ? 560 + ((i % 3) - 1) * 2 : 560 + (i - 70) * 1.5
  return { t: day(i), o: c - 1, h: c + 2, l: c - 2, c, v: 1e6 }
})
const CHART = SPY.map((b) => ({ ...b, o: b.o / 4, h: b.h / 4, l: b.l / 4, c: b.c / 4, v: 5e5 }))
const ctx = { tf: 'D', newestBarIsForming: false, historyFromListing: true, symbol: { ticker: 'AAPL', exchange: 'NASDAQ' },
  secondary: new Map([['SPY', { bars: SPY, status: 'available' }]]), exchangeOf: (t) => (t === 'SPY' ? 'NYSE Arca' : null) }
// a host document (it plots), whose bgcolor colour is a state machine the host lane cannot carry as a formula (nested
// `if` arms over `var` state with a float anchor, as the FTD gallery's), so the colour is read from the run
const SOURCE = [
  '//@version=5',
  'indicator("spy state background", overlay = true)',
  'lowLen = input.int(5, "New-low lookback", minval = 2)',
  'gain = input.float(0.2, "Up-day gain (%)", minval = 0.0)',
  // the input is read INSIDE the request's value (as the gallery's `distExpr`), not only as a window length
  'upDay = close > close[1] * (1 + gain / 100) ? 1 : 0',
  '[c, ll, up] = request.security("SPY", "D", [close, ta.lowest(low, lowLen), upDay])',
  'var int st = 0',
  'var float startLow = na',
  'if st == 1',
  '    if c < startLow',
  '        st := 0',
  '        startLow := na',
  '    else if up == 1',
  '        st := 2',
  'if st != 1 and c - 2 <= ll',
  '    st := 1',
  '    startLow := c - 2',
  'bgcolor(st == 2 ? color.new(color.green, 85) : st == 1 ? color.new(color.red, 85) : na)',
  'plot(ll, "SPY 5-bar low")',
].join('\n')

// the state by hand, from SPY's own bars (low = close - 2)
const expectedState = () => {
  const out = []
  let st = 0
  let startLow = NaN
  for (let i = 0; i < N; i += 1) {
    const c = SPY[i].c
    const pc = i > 0 ? SPY[i - 1].c : NaN
    const ll = i >= 4 ? Math.min(...SPY.slice(i - 4, i + 1).map((b) => b.l)) : NaN
    if (st === 1) {
      if (c < startLow) { st = 0; startLow = NaN } else if (c > pc * (1 + 0.2 / 100)) st = 2
    }
    if (st !== 1 && c - 2 <= ll) { st = 1; startLow = c - 2 }
    out.push(st)
  }
  return out
}

describe('a state-coloured bgcolor over another symbol\'s request, on a host document', () => {
  it('is painted, and every bar\'s colour is the state TradingView\'s rules give from the requested bars', () => {
    armPane()
    const d = memberPaneDefinition({ source: SOURCE, id: 'u_bgsr', name: 'bgsr' })
    expect(d.ok, d.reason).toBe(true)
    expect(d.definition.compute.kind).toBe('ast')
    const rc = d.definition.compute.runtimeColours
    expect(rc && rc.keys && rc.keys.length, 'the bgcolor is read from the run').toBe(1)
    const col = Array.from(computeFor(d.definition, CHART, {}, ctx)[rc.keys[0]] || [])
    expect(col.length).toBe(N)
    const st = expectedState()
    const green = new Set(); const red = new Set()
    for (let i = 0; i < N; i += 1) {
      if (st[i] === 0) expect(Number.isFinite(col[i]), `bar ${i}: no state, no paint`).toBe(false)
      else {
        expect(Number.isFinite(col[i]), `bar ${i}: state ${st[i]} is painted`).toBe(true);
        (st[i] === 2 ? green : red).add(col[i])
      }
    }
    // one colour per state, and two different ones
    expect(green.size).toBe(1)
    expect(red.size).toBe(1)
    expect([...green][0]).not.toBe([...red][0])
    expect(st.filter((x) => x === 2).length).toBeGreaterThan(10)
    expect(st.filter((x) => x === 1).length).toBeGreaterThan(10)
  })

  it('⛔ CONTROL: with no SPY bars in the chart\'s cache the colour is withheld by name, never guessed', () => {
    armPane()
    const d = memberPaneDefinition({ source: SOURCE, id: 'u_bgsr2', name: 'bgsr' })
    const rc = d.definition.compute.runtimeColours
    const cols = computeFor(d.definition, CHART, {}, { ...ctx, secondary: new Map() })
    const col = Array.from(cols[rc.keys[0]] || [])
    expect(col.filter((v) => Number.isFinite(v)).length).toBe(0)
  })
})
