// ⭐⭐ (2026-12-16, tools on demand) bar.ta.volumeProfile (volume by price, point of control, value area) and
// bar.ta.seasonality (finished calendar periods only, never the one still forming), each against numbers worked by hand
import { describe, it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import './jsLane/install.js'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const last = (r, k) => { const v = r.columns[k][r.columns[k].length - 1]; return Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : null }
const col = (r, k) => Array.from(r.columns[k], (v) => (Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : null))
const DAY0 = Date.UTC(2024, 0, 1, 15) / 1000                                   // Monday 2024-01-01, 10:00 New York
const run = (source, bars) => { const r = runScript(Q, source, { bars, inputs: {} }); if (r.error) throw new Error(JSON.stringify(r.error)); return r }

describe('volume by price', () => {
  // lows and highs 10-12, 12-14, 10-14 in four rows of 1: the first bar reaches rows 0-1 (its high rests on row 2's floor),
  // the second rows 2-3, the third all four -> 150, 150, 250, 250 of 800
  const BARS = [[10, 12, 100], [12, 14, 300], [10, 14, 400]].map(([l, h, v], i) => ({ t: DAY0 + i * 86400, o: l, h, l, c: h, v }))
  const SRC = `indicator({ outputs: { poc: { type: 'value' }, vah: { type: 'value' }, val: { type: 'value' }, r0: { type: 'value' }, r2: { type: 'value' }, pct3: { type: 'value' }, start: { type: 'value' } },
    compute(bar) { const p = bar.ta.volumeProfile(3, 4, 70); if (!p) return {}
      return { poc: p.poc, vah: p.vah, val: p.val, r0: p.rows[0].volume, r2: p.rows[2].volume, pct3: p.rows[3].pct, start: p.start } } })`
  it('⭐ shares each bar over the rows it reaches; the busiest row is the point of control; the value area grows to 70%', () => {
    const r = run(SRC, BARS)
    expect(last(r, 'r0')).toBe(150); expect(last(r, 'r2')).toBe(250); expect(last(r, 'pct3')).toBe(31.25)
    expect(last(r, 'poc')).toBe(12.5)                                          // row 2 (12-13), the first of the two busiest
    expect(last(r, 'vah')).toBe(14); expect(last(r, 'val')).toBe(11)           // 250 + 250 + 150 = 650 of 800 >= 70%
    expect(last(r, 'start')).toBe(0)
  })
  it('a window with no range has no profile, and a bad row count is said', () => {
    const flat = [0, 1].map((i) => ({ t: DAY0 + i * 86400, o: 5, h: 5, l: 5, c: 5, v: 10 }))
    expect(col(run(SRC, flat), 'poc')).toEqual([null, null])
    expect(() => runScript(Q, `indicator({ outputs: { x: { type: 'value' } }, compute(bar) { bar.ta.volumeProfile(10, 500); return { x: 1 } } })`, { bars: BARS, inputs: {} })).toThrow(/at most 200 rows/)
  })
})

describe('seasonality', () => {
  const closes = (n) => Array.from({ length: n }, (_, i) => 100 + ((i * 37) % 11) - 5 + i * 0.3)
  const bars = (n) => closes(n).map((c, i) => ({ t: DAY0 + i * 86400, o: c, h: c + 1, l: c - 1, c, v: 1000 }))
  it('⭐ by weekday: each finished session against the one before, the forming one never counted', () => {
    const C = closes(21)
    const r = run(`indicator({ outputs: { n: { type: 'value' }, avg: { type: 'value' }, wr: { type: 'value' }, tue: { type: 'value' } },
      compute(bar) { const s = bar.ta.seasonality('weekday'); const m = s.rows[0]
        return { n: m.count, avg: m.avgPct, wr: m.winRate, tue: s.rows[1].count } } })`, bars(21))
    const rets = [7, 14].map((i) => 100 * (C[i] - C[i - 1]) / C[i - 1])             // Mondays 8 and 15 Jan; Monday 1 Jan has no day before
    expect(last(r, 'n')).toBe(2)
    expect(last(r, 'avg')).toBe(Math.round(((rets[0] + rets[1]) / 2) * 1e6) / 1e6)
    expect(last(r, 'wr')).toBe(100 * rets.filter((x) => x > 0).length / 2)
    expect(col(r, 'n').slice(0, 9)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 1])              // Monday 8 Jan counts on Tuesday, once it has finished
    expect(last(r, 'tue')).toBe(3)                                                  // 2, 9, 16 Jan
  })
  it('by month: February counts when March begins, and April (still forming) does not', () => {
    const C = closes(100)                                                           // 1 Jan .. 9 Apr 2024
    const r = run(`indicator({ outputs: { jan: { type: 'value' }, feb: { type: 'value' }, febAvg: { type: 'value' }, mar: { type: 'value' }, apr: { type: 'value' } },
      compute(bar) { const s = bar.ta.seasonality('month')
        return { jan: s.rows[0].count, feb: s.rows[1].count, febAvg: s.rows[1].avgPct, mar: s.rows[2].count, apr: s.rows[3].count + (s.current === 'Apr' ? 0 : 100) } } })`, bars(100))
    expect([last(r, 'jan'), last(r, 'feb'), last(r, 'mar'), last(r, 'apr')]).toEqual([0, 1, 1, 0])
    expect(last(r, 'febAvg')).toBe(Math.round((100 * (C[59] - C[30]) / C[30]) * 1e6) / 1e6)   // 29 Feb over 31 Jan
  })
  it('an unknown grouping is said', () => {
    expect(() => runScript(Q, `indicator({ outputs: { x: { type: 'value' } }, compute(bar) { bar.ta.seasonality('year'); return { x: 1 } } })`, { bars: bars(5), inputs: {} })).toThrow(/'month', 'quarter' or 'weekday'/)
  })
})
