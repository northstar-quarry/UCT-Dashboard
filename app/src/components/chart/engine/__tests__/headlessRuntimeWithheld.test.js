// ⭐⭐ (2026-12-11, lane G strategy-002) `computeHeadless` on the runtime lane: a plot the run WITHHELD BY NAME (a
// strategy's broker refused, so every output a broker value reaches is withheld, `runtimeColumns.js` `withheldByTaint`)
// is refused by THAT name, as the host lane's `hostRefusalOf` does, never as `engine-error` "no column". Synthetic
// script, synthetic bars (no listing, so the broker refuses [B-START] and the run stands in without it).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { __permitRuntimePaneForTests } from '../runtimePaneGate'
import { __allowEveryRuntimeScriptForTests, __resetRuntimeAllowList } from '../runtimeKill'
import { memberPaneDefinition } from '../../builder/memberPane/memberPaneDefinition'
import { computeHeadless } from '../headlessCompute.js'

const GATE = (f) => fs.readFileSync(path.resolve(process.cwd(), `src/components/chart/engine/${f}`), 'utf8')
const FLAGS = ['objectsOnlyPaneGate.js', 'runtimePaneGate.js', 'strategyBrokerGate.js']
  .map((f) => (GATE(f).match(/(VITE_[A-Z0-9_]+)\s*===\s*'1'/) || [])[1])
const BARS = Array.from({ length: 300 }, (_, i) => {
  const c = 100 + 10 * Math.sin(i / 9) + i * 0.05
  return { t: Math.floor((Date.UTC(2024, 0, 2) + i * 86400000) / 1000), o: c - 0.5, h: c + 1.5, l: c - 1.5, c, v: 1e6 }
})
const HEAD = '//@version=5\nstrategy("s", overlay=true)\nhi = ta.highest(close, 20)[1]\nlo = ta.lowest(close, 10)[1]\n'
  + 'if close > hi and strategy.position_size <= 0\n    strategy.entry("L", strategy.long)\n'
  + 'if close < lo and strategy.position_size > 0\n    strategy.close("L")\nplot(hi)\nplot(lo)\n'
const TAINTED = `${HEAD}plotshape(close > hi and strategy.position_size <= 0, "b", shape.triangleup)\n`
const run = (source) => {
  const d = memberPaneDefinition({ source, id: 'u_headless-withheld', name: 'w' })
  expect(d.ok, d.reason).toBe(true)
  expect(d.lane).toBe('runtime')
  return computeHeadless(d.definition, BARS, { tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, events: true })
}

describe('headless runtime lane: a plot withheld by name is refused by that name', () => {
  beforeEach(() => {
    for (const f of FLAGS) { expect(f).toMatch(/^VITE_/); vi.stubEnv(f, '1') }
    __permitRuntimePaneForTests()
    __allowEveryRuntimeScriptForTests()
  })
  afterEach(() => { vi.unstubAllEnvs(); __resetRuntimeAllowList() })

  it('a plotshape reading strategy.position_size, broker refused: refused runtime:strategy-value naming that plot', () => {
    const out = run(TAINTED)
    expect(out.outputs).toBe(null)
    expect(out.refusal.code).toBe('runtime:strategy-value')
    expect(out.refusal.code).not.toBe('engine-error')
    expect(out.refusal.plots).toHaveLength(1)
    expect(out.refusal.message).toMatch(/strategy\.position_size/)
  })
  it('control: the same strategy with no broker value in a plot draws its plots', () => {
    const out = run(HEAD)
    expect(out.refusal || null).toBe(null)
    expect(out.outputs.length).toBe(2)
    expect(out.outputs.every((o) => o.values.some(Number.isFinite))).toBe(true)
  })
})
