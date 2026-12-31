// (2026-12-30, the standard set's strategy-008: "Trades 2, -26.98%" beside an equity curve up 61%) bar.trade.open.pct: where
// the open trade stands at this bar's close, so a results table can say the trade its closed-trade counts leave out.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import EXAMPLES from '../../../../../api/data/js_capability_examples.json'
import './jsLane/install.js'

const CLOSES = [100, 100, 110, 120, 90, 100, 100, 150]
const BARS = CLOSES.map((c, i) => ({ t: 1700000000 + i * 86400, o: c, h: c + 1, l: c - 1, c, v: 1000 }))
let Q
beforeAll(async () => { Q = await loadSandbox() })
const col = (r, k) => Array.from(r.columns[k], (v) => (Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : null))
const src = (body) => `indicator({ pane: 'own', outputs: { now: { type: 'line' }, eq: { type: 'line' }, tot: { type: 'line' } },
  compute(bar) { const i = bar.index, t = bar.trade
    ${body}
    return { now: t.open ? t.open.pct : null, eq: t.equity, tot: t.stats().totalPct } } })`

describe('where the open trade stands', () => {
  it('OR1 is marked at each close, for a long and a short, and is nothing while flat', () => {
    const r = runScript(Q, src(`if (i === 1) t.enter('long'); if (i === 3) t.exit(); if (i === 5) t.enter('short')`), { bars: BARS })
    expect(col(r, 'now')).toEqual([null, 0, 10, null, null, 0, 0, -50])
  })
  it('OR2 closed trades and the open one make the equity curve', () => {
    const r = runScript(Q, src(`if (i === 1) t.enter('long'); if (i === 3) t.exit(); if (i === 5) t.enter('long')`), { bars: BARS })
    const [now, eq, tot] = ['now', 'eq', 'tot'].map((k) => col(r, k)[7])
    expect([now, tot]).toEqual([50, 20])
    expect(eq).toBeCloseTo(100 * (1 + tot / 100) * (1 + now / 100), 6)
  })
  it('OR3 the taught results table has a row for it while a trade is open, and none when flat', () => {
    const list = Array.isArray(EXAMPLES) ? EXAMPLES : EXAMPLES.examples || Object.values(EXAMPLES).find(Array.isArray)
    const example = list.find((e) => e.id === 'capability-backtest')
    const source = Object.values(example).find((v) => typeof v === 'string' && v.includes('compute(bar)'))
    const falls = Array.from({ length: 40 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100 - i * 0.1, h: 100.2 - i * 0.1, l: 99.8 - i * 0.1, c: 100 - i * 0.1, v: 1000 }))
    const rises = falls.map((b, i) => ({ ...b, o: 100 + i, h: 101 + i, l: 99 + i, c: 100 + i }))
    const words = (bars) => JSON.stringify(runScript(Q, source, { bars }))
    expect(words(falls)).toContain('Open trade now')
    expect(words(rises)).not.toContain('Open trade now')
    expect(words(rises)).toContain('Total return')
  })
})

describe('a weekly average drawn smooth', () => {
  it('OR4 the taught program eases from one closed week to the next, a fifth of the way each day', async () => {
    await warmScriptLane()
    resetScriptColumns()
    const { source } = EXAMPLES.programs.find((e) => e.id === 'capability-smooth')
    const bars = Array.from({ length: 600 }, (_, i) => {
      const c = 100 + 20 * Math.sin(i / 40)
      return { t: new Date(Date.UTC(2020, 0, 6) + (Math.floor(i / 5) * 7 + (i % 5)) * 86400000).toISOString().slice(0, 10), o: c, h: c + 1, l: c - 1, c, v: 1000 }
    })
    const def = { id: 'u_smooth', name: 'js', version: 1, outputs: ['fastLine', 'slowLine'].map((key) => ({ key, type: 'line' })),
      compute: { kind: 'script', fn: 'script:u_smooth', rev: 1, source, timeframes: ['W'] } }
    const cols = computeFor(def, bars, { fast: 10, slow: 30, ease: 5 }, { tf: 'D', sym: 'AAPL', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null })
    expect(columnErrors(cols)).toEqual({})
    const at = (i) => cols.fastLine[i]
    const average = (w) => Array.from({ length: 10 }, (_, k) => bars[(w - k) * 5 + 4].c).reduce((a, b) => a + b, 0) / 10
    // a Friday's bar knows its own week or the one before (the lane's own rule for a closing bar), so the weeks are read
    // off the line itself where it stands on one: the bar before a new week's value arrives
    const steps = Array.from({ length: 100 }, (_, k) => at(301 + k) - at(300 + k))
    for (let k = 0; k + 5 <= 100; k += 5) {
      const five = steps.slice(k, k + 5)
      expect(Math.max(...five.map(Math.abs))).toBeLessThan(2.1 * (Math.abs(five.reduce((a, b) => a + b, 0)) / 5) + 0.35)
    }
    const known = Array.from({ length: 110 }, (_, w) => (w < 12 ? null : average(w))).filter((v) => v !== null)
    const onAWeek = Array.from({ length: 200 }, (_, k) => at(300 + k)).filter((v) => known.some((a) => Math.abs(a - v) < 1e-6)).length
    expect(onAWeek).toBeGreaterThanOrEqual(40)
  })
})
