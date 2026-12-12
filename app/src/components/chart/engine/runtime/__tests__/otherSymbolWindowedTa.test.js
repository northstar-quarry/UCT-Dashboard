// app/src/components/chart/engine/runtime/__tests__/otherSymbolWindowedTa.test.js
//
// ⛔⛔ FTD (gallery market-direction-ftd, rig 107952f61c39, 2026-12-11) — A WINDOWED `ta.*` OVER ANOTHER SYMBOL'S SERIES
// on the runtime lane. Measured on the rig's engine (current master): `l = request.security("SPY", timeframe.period, low)`
// plotted directly is SPY's low on every bar, but `ta.lowest(l, 20)` read `na` on all 1,499 bars (a literal length or
// an input), so every `var` state built on it never moved and the member's background never tinted: a SILENT wrong
// picture. The same call over the chart's own `low` works. This rail asks the answer by hand from the supply itself.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { computeRuntimeColumns, resetRuntimeSessions, resetRuntimeLedgers } from '../runtimeColumns.js'
import { memberPaneDefinition } from '../../../builder/memberPane/memberPaneDefinition'
import { computeFor } from '../../nativeRegistry'
import { __permitRuntimePaneForTests } from '../../runtimePaneGate'
import { __allowEveryRuntimeScriptForTests } from '../../runtimeKill'
import { __otherSymbolColumnDeclineOffForTests } from '../../ast/pineRuntimeFrontend.js'

beforeEach(() => { __otherSymbolColumnDeclineOffForTests(false); resetRuntimeSessions(); resetRuntimeLedgers() })

const N = 60
const day = (i) => new Date(Date.UTC(2026, 0, 5) + i * 86400000).toISOString().slice(0, 10)
const CHART = Array.from({ length: N }, (_, i) => ({ t: day(i), o: 100 + i, h: 101 + i, l: 99 + i, c: 100.5 + i, v: 1000 }))
// SPY: a low that falls for 30 bars then rises, so a 5-bar lowest is the low itself on the way down
const SPY = Array.from({ length: N }, (_, i) => {
  const lo = i < 30 ? 500 - i : 470 + (i - 30)
  return { t: day(i), o: lo + 1, h: lo + 2, l: lo, c: lo + 1.5, v: 1e6 }
})
const ctx = { tf: 'D', newestBarIsForming: false, historyFromListing: true, symbol: { ticker: 'AAPL', exchange: 'NASDAQ' },
  secondary: new Map([['SPY', { bars: SPY, status: 'available' }]]), exchangeOf: (t) => (t === 'SPY' ? 'NYSE Arca' : null) }
const pine = (lines) => ['//@version=5', 'indicator("ows", overlay = true)', ...lines].join('\n')
const def = (source, outputs) => ({ id: 'u_ows', compute: { kind: 'runtime', fn: 'runtime:u_ows', rev: 1, source, objects: true, outputs },
  inputs: [], meta: { runtimeHistory: 'listing' } })

describe('a windowed ta.* over another symbol\'s series, on the runtime lane', () => {
  it('ta.lowest(l, 5) over SPY\'s low is SPY\'s 5-bar low from bar 4 on, and state built on it moves', () => {
    const src = pine([
      'l = request.security("SPY", timeframe.period, low)',
      'var int k = 0',
      'if l <= ta.lowest(l, 5)',
      '    k += 1',
      'plot(l, "l")',
      'plot(ta.lowest(l, 5), "lo5")',
      'plot(k, "k")',
    ])
    const cols = computeRuntimeColumns(def(src, { l: 0, lo5: 1, k: 2 }), CHART, ctx, { now: () => 0 })
    const col = (k) => Array.from(cols[k] || [])
    console.log('OWSDBG', JSON.stringify(Object.keys(cols)), JSON.stringify(col('l').slice(0, 6)), JSON.stringify(col('lo5').slice(0, 8)), JSON.stringify(col('k').slice(0, 8)))
    const want = SPY.map((b, i) => (i < 4 ? NaN : Math.min(...SPY.slice(i - 4, i + 1).map((x) => x.l))))
    expect(col('l').slice(0, 3)).toEqual([500, 499, 498])
    for (let i = 4; i < N; i += 1) expect(col('lo5')[i], `bar ${i}`).toBe(want[i])
    // on the way down every bar is a new 5-bar low: the counter moves
    expect(col('k')[29]).toBeGreaterThan(20)
  })
  it('⭐ THROUGH THE MEMBER DOOR AND THE CHART\'S ROUTER (memberPaneDefinition -> computeFor), as the chart runs it: never a silent na', () => {
    const flagOf = (rel) => (fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8')
      .match(/source\.(VITE_[A-Z0-9_]+)\s*===\s*'1'/) || [])[1]
    vi.stubEnv(flagOf('src/components/chart/engine/objectsOnlyPaneGate.js'), '1')
    vi.stubEnv(flagOf('src/components/chart/engine/runtimePaneGate.js'), '1')
    __permitRuntimePaneForTests()
    __allowEveryRuntimeScriptForTests()
    try {
      const src = pine([
        'lowLen = input.int(5, "len", minval=2)',
        'l = request.security("SPY", timeframe.period, low)',
        'var int k = 0',
        'if l <= ta.lowest(l, lowLen)',
        '    k += 1',
        'plot(ta.lowest(l, lowLen), "lo5")',
        'plot(k, "k")',
      ])
      const d = memberPaneDefinition({ source: src, id: 'u_ows2', name: 'ows' })
      // ⛔ NEVER A SILENT na: this script's unbounded counter is no host formula, so with the run declining the
      // subtree by name the member is told why; were it drawn, every value below must be the right one
      if (!d.ok) { expect(String(d.reason || '')).toMatch(/\S/); return }
      // whichever document the member gets (the runtime lane, or the host lane when the run declines a subtree it
      // cannot read per bar, by name), the background's state must be the one TradingView computes
      const cols = computeFor(d.definition, CHART, {}, ctx)
      const keyOf = (label) => d.definition.plots.find((p) => p.label === label).key
      const lo5 = Array.from(cols[keyOf('lo5')] || [])
      const k = Array.from(cols[keyOf('k')] || [])
      console.log('OWSDOOR', JSON.stringify(lo5.slice(0, 8)), JSON.stringify(k.slice(0, 8)))
      for (let i = 4; i < N; i += 1) expect(lo5[i], `bar ${i}`).toBe(Math.min(...SPY.slice(i - 4, i + 1).map((x) => x.l)))
      expect(k[29]).toBeGreaterThan(20)
    } finally { vi.unstubAllEnvs() }
  })
  it('⭐ the FTD shape (bounded var state over the SPY 5-bar low, a state-coloured bgcolor) is DRAWN and its state moves', () => {
    const flagOf = (rel) => (fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8')
      .match(/source\.(VITE_[A-Z0-9_]+)\s*===\s*'1'/) || [])[1]
    vi.stubEnv(flagOf('src/components/chart/engine/objectsOnlyPaneGate.js'), '1')
    vi.stubEnv(flagOf('src/components/chart/engine/runtimePaneGate.js'), '1')
    __permitRuntimePaneForTests()
    __allowEveryRuntimeScriptForTests()
    try {
      const src = pine([
        'lowLen = input.int(5, "New-low lookback", minval=2)',
        'l = request.security("SPY", timeframe.period, low)',
        'c = request.security("SPY", timeframe.period, close)',
        'newLow = l <= ta.lowest(l, lowLen)',
        'var int tint = 0',
        'if newLow',
        '    tint := -1',
        'if c > c[1] and not newLow',
        '    tint := 1',
        'bgcolor(tint == 1 ? color.new(color.green, 85) : tint == -1 ? color.new(color.red, 85) : na)',
        'plot(tint, "tint")',
      ])
      const d = memberPaneDefinition({ source: src, id: 'u_ows3', name: 'ftd' })
      expect(d.ok, d.reason).toBe(true)
      const cols = computeFor(d.definition, CHART, {}, ctx)
      const tint = Array.from(cols[d.definition.plots.find((p) => p.label === 'tint').key] || [])
      // SPY falls for 30 bars (every bar a new 5-bar low: red), then rises (green)
      expect(tint[10]).toBe(-1)
      expect(tint[45]).toBe(1)
    } finally { vi.unstubAllEnvs() }
  })
  it('⛔ CONTROL: with the columnOf decline off, the door path reads the supply-less na on every bar (the defect)', () => {
    const flagOf = (rel) => (fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8')
      .match(/source\.(VITE_[A-Z0-9_]+)\s*===\s*'1'/) || [])[1]
    vi.stubEnv(flagOf('src/components/chart/engine/objectsOnlyPaneGate.js'), '1')
    vi.stubEnv(flagOf('src/components/chart/engine/runtimePaneGate.js'), '1')
    __permitRuntimePaneForTests()
    __allowEveryRuntimeScriptForTests()
    __otherSymbolColumnDeclineOffForTests(true)
    try {
      const src = pine([
        'lowLen = input.int(5, "len", minval=2)',
        'l = request.security("SPY", timeframe.period, low)',
        'var int k = 0',
        'if l <= ta.lowest(l, lowLen)',
        '    k += 1',
        'plot(ta.lowest(l, lowLen), "lo5")',
        'plot(k, "k")',
      ])
      const d = memberPaneDefinition({ source: src, id: 'u_ows4', name: 'ows' })
      expect(d.ok, d.reason).toBe(true)
      const cols = computeFor(d.definition, CHART, {}, ctx)
      const lo5 = Array.from(cols[d.definition.plots.find((p) => p.label === 'lo5').key] || [])
      const k = Array.from(cols[d.definition.plots.find((p) => p.label === 'k').key] || [])
      expect(lo5.every((v) => v === null || Number.isNaN(v))).toBe(true)
      expect(k[N - 1]).toBe(0)
    } finally { __otherSymbolColumnDeclineOffForTests(false); vi.unstubAllEnvs() }
  })
  it('⛔ CONTROL: the same windowed call over the chart\'s own low works', () => {
    const src = pine(['plot(ta.lowest(low, 5), "own")'])
    const cols = computeRuntimeColumns(def(src, { own: 0 }), CHART, ctx, { now: () => 0 })
    expect(Array.from(cols.own)[10]).toBe(Math.min(...CHART.slice(6, 11).map((b) => b.l)))
  })
})
