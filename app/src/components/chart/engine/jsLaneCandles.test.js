// ⭐⭐ (2026-12-16, the pattern library) bar.ta.candles() IS UCT'S OWN CANDLE CATALOGUE, BAR FOR BAR. The fixture's answers are
// what `api/services/chart_iq/engine/uct_candles` says of each bar (written and re-checked by
// `tools/js_candle_parity_fixture.py`, `tests/test_js_candles.py`); this runs the same bars through the sandbox.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import './jsLane/install.js'
import fixture from './jsLane/candleParity.fixture.json'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const DAY0 = Date.UTC(2024, 0, 1, 15) / 1000
const asBars = (rows) => rows.map(([o, h, l, c], i) => ({ t: DAY0 + i * 86400, o, h, l, c, v: 1000 }))
const run = (source, bars) => { const r = runScript(Q, source, { bars, inputs: {} }); if (r.error) throw new Error(JSON.stringify(r.error)); return r }

// every key a bar can carry, in one fixed order, so a bar's answer crosses the sandbox as numbers
const KEYS = [...new Set(fixture.series.flatMap((s) => s.answers.flatMap((a) => (a ? [a[0], ...a[1]] : []))))].sort()
const TRENDS = ['unknown', 'neutral', 'up', 'down']
const sig = (matches) => matches.reduce((n, k, j) => n + (KEYS.indexOf(k) + 1) * 71 ** j, 0)
const SRC = `indicator({ outputs: { type: { type: 'value' }, sig: { type: 'value' }, count: { type: 'value' }, trend: { type: 'value' } },
  compute(bar) {
    const KEYS = ${JSON.stringify(KEYS)}, TRENDS = ${JSON.stringify(TRENDS)}
    const c = bar.ta.candles()
    if (c.type === null) return { type: -1, sig: -1, count: 0, trend: -1 }
    let s = 0
    c.matches.forEach((k, j) => { s += (KEYS.indexOf(k) + 1) * Math.pow(71, j) })
    return { type: KEYS.indexOf(c.type), sig: s, count: c.matches.length, trend: TRENDS.indexOf(c.trend) }
  } })`

describe("bar.ta.candles() against UCT's candle catalogue", () => {
  it('the fixture reaches nearly every pattern (a parity check over plain bars proves little)', () => {
    expect(fixture.reached.length).toBeGreaterThanOrEqual(60)
    expect(fixture.series.reduce((n, s) => n + s.bars.length, 0)).toBeGreaterThan(1500)
  })

  it('⭐ names every bar of every series as the catalogue does: its type, every match in rank order, and the trend it was read in', () => {
    const wrong = []
    for (const s of fixture.series) {
      const r = run(SRC, asBars(s.bars))
      s.answers.forEach((a, i) => {
        const want = a ? [KEYS.indexOf(a[0]), sig(a[1]), a[1].length, TRENDS.indexOf(a[2])] : [-1, -1, 0, -1]
        const got = [r.columns.type[i], r.columns.sig[i], r.columns.count[i], r.columns.trend[i]]
        if (want.some((v, k) => v !== got[k])) wrong.push(`seed ${s.seed} bar ${i}: catalogue ${JSON.stringify(a)} -> ${want}, script ${got}`)
      })
    }
    expect(wrong.slice(0, 8)).toEqual([])
  })

  it('reads as a member would write it: a label, a bias, and a named pattern to test for', () => {
    const s = fixture.series[0]
    const at = s.answers.findIndex((a) => a && a[1].length > 1)
    const r = run(`indicator({ outputs: { two: { type: 'value' }, bias: { type: 'value' }, has: { type: 'value' }, lab: { type: 'value' } },
      compute(bar) { const c = bar.ta.candles()
        return { two: c.matches.length > 1 ? 1 : 0, bias: c.bias === 'bullish' ? 1 : c.bias === 'bearish' ? -1 : 0,
          has: c.matches.includes(${JSON.stringify(s.answers[at][1][1])}) ? 1 : 0, lab: c.label ? c.label.length : 0 } } })`, asBars(s.bars))
    expect(r.columns.two[at]).toBe(1); expect(r.columns.has[at]).toBe(1); expect(r.columns.lab[at]).toBeGreaterThan(3)
    expect([1, 0, -1]).toContain(r.columns.bias[at])
  })

  // (2026-12-16, capability J003: "label every candlestick pattern" drew "Black Candle" / "White Candle" on every bar)
  it('⭐ pattern is true only where a reversal or a continuation completes: an ordinary candle is not one', () => {
    const s = fixture.series[0]
    const r = run(`indicator({ outputs: { p: { type: 'value' }, k: { type: 'value' } },
      compute(bar) { const c = bar.ta.candles()
        return { p: c.pattern ? 1 : 0, k: ['reversal', 'continuation', 'indecision', 'plain'].indexOf(c.kind) } } })`, asBars(s.bars))
    const p = Array.from(r.columns.p), k = Array.from(r.columns.k)
    p.forEach((v, i) => expect(v).toBe(k[i] === 0 || k[i] === 1 ? 1 : 0))
    expect(p.filter(Boolean).length).toBeGreaterThan(0)
    expect(p.filter(Boolean).length).toBeLessThan(p.length / 2)             // most bars are plain or indecision candles
  })

  it('a bar with no range names nothing, and the bars after it are still read', () => {
    const flat = Array.from({ length: 3 }, (_, i) => ({ t: DAY0 + i * 86400, o: 5, h: 5, l: 5, c: 5, v: 10 }))
    const r = run(SRC, [...flat, { t: DAY0 + 3 * 86400, o: 5, h: 6, l: 4.9, c: 5.9, v: 10 }])
    expect(Array.from(r.columns.type).slice(0, 3)).toEqual([-1, -1, -1])
    expect(r.columns.count[3]).toBe(1)
  })
})
