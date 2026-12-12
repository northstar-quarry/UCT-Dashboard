// ⭐⭐ (2026-12-12, canary strategy-008) the door's self-check runs a Pine STRATEGY as the member's chart does: the broker
// run is handed the window the server states. Synthetic strategy, synthetic bars.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { answer } from './doorVerifyDrawings.js'
import { __resetRuntimePanePermission } from '../../engine/runtimePaneGate'
import { __allowEveryRuntimeScriptForTests, __resetRuntimeAllowList } from '../../engine/runtimeKill'

const GATE = (f) => fs.readFileSync(path.resolve(process.cwd(), `src/components/chart/engine/${f}`), 'utf8')
const FLAGS = ['objectsOnlyPaneGate.js', 'runtimePaneGate.js', 'strategyBrokerGate.js']
  .map((f) => (GATE(f).match(/(VITE_[A-Z0-9_]+)\s*===\s*'1'/) || [])[1])
const BARS = Array.from({ length: 300 }, (_, i) => {
  const c = 100 + 10 * Math.sin(i / 9) + i * 0.05
  return { t: Math.floor(Date.UTC(2024, 0, 2) / 1000) + i * 86400, o: c - 0.5, h: c + 1.5, l: c - 1.5, c, v: 1e6 }
})
const STRATEGY = ['//@version=5', 'strategy("s", overlay=true)', 'hi = ta.highest(close, 20)[1]', 'lo = ta.lowest(close, 10)[1]',
  'if close > hi and strategy.position_size == 0', '    strategy.entry("L", strategy.long)',
  'if close < lo and strategy.position_size > 0', '    strategy.close("L")',
  'plot(strategy.position_size > 0 ? lo : na, "stop")'].join('\n')
const REQ = { lane: 'pine', source: STRATEGY, bars: BARS, sym: 'AAPL', tf: 'D', chartExchange: 'NASDAQ', cut: 0, runtimePermitted: true }

beforeEach(() => {
  for (const f of FLAGS) { expect(f).toMatch(/^VITE_/); vi.stubEnv(f, '1') }
  __allowEveryRuntimeScriptForTests()
})
afterEach(() => { vi.unstubAllEnvs(); __resetRuntimeAllowList(); __resetRuntimePanePermission() })

describe('a strategy in the self-check', () => {
  it('runs with the server\'s window, and its in-trade plot has values', () => {
    const a = answer({ ...REQ, strategyWindowBars: 12500, listingDepthBars: 5000 })
    expect(a.ok, JSON.stringify(a).slice(0, 400)).toBe(true)
    const col = Object.values(a.columns)[0]
    expect(col.some((v) => v !== null)).toBe(true)     // in a trade
    expect(col.some((v) => v === null)).toBe(true)     // flat
  })
  it('CONTROL: no window stated, the run is still refused, never guessed', () => {
    const a = answer(REQ)
    expect(a.ok).toBe(false)
    expect(a.skip).toBe('runtime:runtime:strategy-start')
  })
})
