// ⭐⭐ (2026-12-12, canary session_seasonal-023) the self-check gets a HIDDEN output's values, on each of the three ways it
// computes a build, and still says the output is hidden. Synthetic builds, synthetic bars, truths by hand.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { answer } from './doorVerifyDrawings.js'
import { parseFormula } from '../../engine/ast/parse.js'
import { __resetRuntimePanePermission } from '../../engine/runtimePaneGate'
import { __allowEveryRuntimeScriptForTests, __resetRuntimeAllowList } from '../../engine/runtimeKill'

const GATE = (f) => fs.readFileSync(path.resolve(process.cwd(), `src/components/chart/engine/${f}`), 'utf8')
const FLAGS = ['objectsOnlyPaneGate.js', 'runtimePaneGate.js', 'strategyBrokerGate.js'].map((f) => (GATE(f).match(/(VITE_[A-Z0-9_]+)\s*===\s*'1'/) || [])[1])
// the bar number decides everything: up (close > open) on every third bar
const BARS = Array.from({ length: 120 }, (_, i) => ({ t: Math.floor(Date.UTC(2024, 0, 2) / 1000) + i * 86400,
  o: 100, h: 103, l: 97, c: i % 3 === 0 ? 102 : 98, v: 1000 + i }))
const UP = BARS.map((b) => (b.c > b.o ? 1 : 0))
const tree = (s) => { const r = parseFormula(s); if (!r.ok) throw new Error(r.error); return r.ast }
const build = (signal, ...more) => ({ contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'change', reply: 'Done.', ops: [
  { op: 'create', name: 'Up bars', placement: 'price', outputs: [{ key: 'line', tree: tree('close') }, { key: 'up', label: 'Up bar', tree: tree(signal), hidden: true }] },
  ...more] })
const REQ = { bars: BARS, sym: 'AAPL', tf: 'D', chartExchange: 'NASDAQ', cut: 0 }

beforeEach(() => { for (const f of FLAGS) vi.stubEnv(f, '1'); __allowEveryRuntimeScriptForTests() })
afterEach(() => { vi.unstubAllEnvs(); __resetRuntimeAllowList(); __resetRuntimePanePermission() })

describe('a hidden output in the self-check', () => {
  it('a formula: its values are there, on the short run too, and it is still called hidden', () => {
    const a = answer({ ...REQ, lane: 'formula', envelope: build('close > open'), cut: 20, rerunMs: 60000 })
    expect(a.ok, JSON.stringify(a).slice(0, 300)).toBe(true)
    expect(a.columns.up).toEqual(UP)
    expect(a.prefix.up).toEqual(UP.slice(0, 100))
    expect(a.meta.outputs.up).toMatchObject({ hidden: true, label: 'Close above Open' })
    expect(a.meta.outputs.line.hidden).toBe(false)
  })
  it('a formula that reads another symbol', () => {
    const SPY = BARS.map((b) => ({ ...b, c: 99 }))
    const a = answer({ ...REQ, lane: 'formula', envelope: build('close > sym("SPY", close)'), otherBars: { SPY }, exchanges: { SPY: 'NYSE Arca' } })
    expect(a.ok, JSON.stringify(a).slice(0, 300)).toBe(true)
    expect(a.supplied).toEqual(['SPY'])
    expect(a.columns.up).toEqual(UP)
  })
  it('a script the bar-by-bar lane runs: the hidden column holding its line\'s colour on each bar', () => {
    const source = ['//@version=5', 'strategy("t", overlay=true)', 'if close > open and strategy.position_size == 0', '    strategy.entry("L", strategy.long)',
      'plot(close, color = close > open ? color.green : color.red)'].join('\n')
    const a = answer({ ...REQ, lane: 'pine', source, runtimePermitted: true, strategyWindowBars: 12500, listingDepthBars: 5000 })
    expect(a.ok, JSON.stringify(a).slice(0, 300)).toBe(true)
    expect(a.lane).toBe('runtime')
    const hidden = Object.entries(a.meta.outputs).filter(([, o]) => o.hidden).map(([k]) => k)
    expect(hidden).toHaveLength(1)
    const col = a.columns[hidden[0]]
    expect(col).toHaveLength(BARS.length)
    const up = col.filter((_, i) => UP[i])
    const down = col.filter((_, i) => !UP[i])
    expect([new Set(up).size, new Set(down).size, up[0] !== down[0]]).toEqual([1, 1, true])
  })
})

describe('a paint as an output of its own: what the chart paints on each bar', () => {
  const painted = (channel) => {
    const a = answer({ ...REQ, lane: 'formula', envelope: build('close > open', { op: 'set_paint', output: 'up', channel, color: '#089981' }) })
    expect(a.ok, JSON.stringify(a).slice(0, 300)).toBe(true)
    return a
  }
  it('a background a formula tints: 1 where it is painted, 0 where it is not', () => {
    const a = painted('bgcolor')
    expect(a.meta.outputs['up@bgcolor']).toEqual({ type: 'background', label: 'Close above Open', hidden: false })
    expect(a.columns['up@bgcolor']).toEqual(UP)
  })
  it('bars it colours', () => {
    const a = painted('barcolor')
    expect(a.meta.outputs['up@barcolor']).toEqual({ type: 'barcolor', label: 'Close above Open', hidden: false })
    expect(a.columns['up@barcolor']).toEqual(UP)
  })
  it('a script whose two colours are both seen: painted on every bar, 1 and 2, never "nothing" where its signal is 0', () => {
    const source = ['//@version=5', 'indicator("t", overlay=true)', 'plot(close)', 'barcolor(close > open ? color.green : color.red)'].join('\n')
    const a = answer({ ...REQ, lane: 'pine', source })
    expect(a.ok, JSON.stringify(a).slice(0, 300)).toBe(true)
    const key = Object.keys(a.meta.outputs).find((k) => k.endsWith('@barcolor'))
    expect(a.columns[key]).toEqual(UP.map((u) => (u ? 1 : 2)))
  })
  it('a build that paints nothing lists no such output', () => {
    const a = answer({ ...REQ, lane: 'formula', envelope: build('close > open') })
    expect(Object.keys(a.meta.outputs)).toEqual(['line', 'up'])
    expect(Object.keys(a.columns)).toEqual(['line', 'up'])
  })
})

describe('a running value that does not reach the point it counts from', () => {
  const year = (w) => build(`accum(volume, year != year[1] ? volume : self + volume, ${w})`)
  // a New Year on bar 60 of 120
  const bars = BARS.map((b, i) => ({ ...b, t: Date.UTC(2024, 10, 2, 14, 30) / 1000 + i * 86400 }))
  it('is named with its counts, a hidden output too, on the chart\'s bars and on a data-fed run', () => {
    const a = answer({ ...REQ, bars, lane: 'formula', envelope: year(20) })
    expect(a.ok, JSON.stringify(a).slice(0, 300)).toBe(true)
    expect(a.shortResets).toEqual([{ output: 'up', window: 20, barsShort: 120 - 60 - 21, barsShown: 100, restarts: 1, event: 'the start of the year' }])
    const SPY = bars.map((b) => ({ ...b, v: 1000 }))
    const fed = answer({ ...REQ, bars, lane: 'formula', envelope: build('accum(volume, year != year[1] ? volume : self + volume, 20) / sym("SPY", volume)'),
      otherBars: { SPY }, exchanges: { SPY: 'NYSE Arca' } })
    expect(fed.ok, JSON.stringify(fed).slice(0, 300)).toBe(true)
    expect(fed.shortResets.map((r) => [r.output, r.barsShort])).toEqual([['up', 39]])
  })
  it('is an empty list where every bar reaches it', () => {
    expect(answer({ ...REQ, bars, lane: 'formula', envelope: year(60) }).shortResets.filter((r) => r.restarts > 0)).toEqual([])
  })
})
