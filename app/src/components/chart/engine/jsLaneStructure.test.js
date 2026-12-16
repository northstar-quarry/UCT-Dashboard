// ⭐⭐ (2026-12-15, JS capability: market structure) bar.ta.fvg and bar.ta.swings: exact on hand-built bars, and the swing list
// equal to the lane's own pivothigh / pivotlow events.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import './jsLane/install.js'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const mk = (hl) => hl.map(([h, l], i) => ({ t: 1700000000 + i * 86400, o: (h + l) / 2, h, l, c: (h + l) / 2, v: 1000 }))
const col = (r, k) => Array.from(r.columns[k], (v) => (Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : null))

describe('fair value gaps', () => {
  // 0-4: a bullish gap made on bar 2 (bar 2's low 11 above bar 0's high 10), open on 3, traded through on 4 (low 9.5)
  // 5-7: a bearish gap made on bar 7 (bar 7's high 6 under bar 5's low 8)
  const BARS = mk([[10, 9], [12, 10], [14, 11], [13, 12], [12, 9.5], [12, 8], [10, 7], [6, 5]])
  const SRC = `indicator({ pane: 'price', outputs: { side: { type: 'value' }, top: { type: 'value' }, bot: { type: 'value' }, mid: { type: 'value' }, open: { type: 'value' } },
    compute(bar) { const g = bar.ta.fvg(0, 10), c = g.created
      return { side: c ? (c.side === 'bull' ? 1 : -1) : 0, top: c ? c.top : null, bot: c ? c.bottom : null, mid: c ? c.bar : null, open: g.open.length } } })`
  it('⭐ each gap on the bar it is made, its zone, and open until traded through', () => {
    const r = runScript(Q, SRC, { bars: BARS })
    expect(col(r, 'side')).toEqual([0, 0, 1, 0, 0, 0, 0, -1])
    expect(col(r, 'top')[2]).toBe(11); expect(col(r, 'bot')[2]).toBe(10); expect(col(r, 'mid')[2]).toBe(1)
    expect(col(r, 'top')[7]).toBe(8); expect(col(r, 'bot')[7]).toBe(6); expect(col(r, 'mid')[7]).toBe(6)
    expect(col(r, 'open')).toEqual([0, 0, 1, 1, 0, 0, 0, 1])
  })
  it('CONTROL: a gap smaller than minPct is not one', () => {
    const r = runScript(Q, SRC.replace('bar.ta.fvg(0, 10)', 'bar.ta.fvg(50, 10)'), { bars: BARS })
    expect(col(r, 'side').every((v) => v === 0)).toBe(true)
  })
})

describe('swing points', () => {
  function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296 } }
  const r0 = rng(3); let c = 100
  const BARS = Array.from({ length: 300 }, (_, i) => { const o = c; c = o * (1 + (r0() - 0.5) * 0.04); const h = Math.max(o, c) * (1 + r0() * 0.01); const l = Math.min(o, c) * (1 - r0() * 0.01); return { t: 1700000000 + i * 86400, o, h, l, c, v: 1000 } })
  it('⭐ the list is the pivothigh / pivotlow events, newest first, each at its own bar', () => {
    const SRC = `indicator({ pane: 'price', outputs: { ph: { type: 'value' }, pl: { type: 'value' }, n: { type: 'value' }, i0: { type: 'value' }, p0: { type: 'value' } },
      compute(bar) { const s = bar.ta.swings(4, 3, 400)
        return { ph: bar.ta.pivothigh(4, 3), pl: bar.ta.pivotlow(4, 3), n: s.length, i0: s.length ? s[0].index : null, p0: s.length ? s[0].price : null } } })`
    const r = runScript(Q, SRC, { bars: BARS })
    const ph = col(r, 'ph'), pl = col(r, 'pl')
    const events = ph.filter((v) => v !== null).length + pl.filter((v) => v !== null).length
    expect(events).toBeGreaterThan(20)
    expect(col(r, 'n').at(-1)).toBe(events)
    const lastT = Math.max(ph.findLastIndex((v) => v !== null), pl.findLastIndex((v) => v !== null))
    expect(col(r, 'i0').at(-1)).toBe(lastT - 3)                               // the newest swing, 'right' bars before its event
    expect([ph[lastT], pl[lastT]]).toContain(col(r, 'p0').at(-1))
  })
})

describe('market structure: breaks of structure and changes of character', () => {
  // [high, low, close]; swings with left = right = 1
  const B = [[10, 9, 9.5], [12, 10, 11], [11, 9, 10], [13, 11, 12.5], [12, 8, 8.5], [9, 7, 8], [8.5, 7.5, 8], [8, 6, 6.5]]
  const BARS = B.map(([h, l, c], i) => ({ t: 1700000000 + i * 86400, o: c, h, l, c, v: 1000 }))
  const SRC = `indicator({ pane: 'price', outputs: { tr: { type: 'value' }, bos: { type: 'value' }, ch: { type: 'value' }, br: { type: 'value' } },
    compute(bar) { const s = bar.ta.structure(1, 1); return { tr: s.trend, bos: s.bos, ch: s.choch, br: s.broke } } })`
  it('⭐ the first break sets the trend, a break against it is a change of character, one with it a break of structure', () => {
    const r = runScript(Q, SRC, { bars: BARS })
    expect(col(r, 'tr')).toEqual([0, 0, 0, 1, -1, -1, -1, -1])
    expect(col(r, 'ch')).toEqual([0, 0, 0, 0, 1, 0, 0, 0])
    expect(col(r, 'bos')).toEqual([0, 0, 0, 0, 0, 0, 0, 1])
    expect(col(r, 'br')).toEqual([null, null, null, 12, 9, null, null, 7])
  })
})
