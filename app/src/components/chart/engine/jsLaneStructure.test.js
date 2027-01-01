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

// ⭐⭐ (2027-01-01) each swing says what it is, so no program works HH, HL, LH and LL out by hand (one had every low reversed)
describe('a swing names itself', () => {
  // left = right = 1; highs on bars 1, 3, 5, 9, 11: 12, 14, 13, 13, 16; lows on bars 2, 4, 7, 10: 9, 8, 6, 7
  const BARS = mk([[10, 9.5], [12, 10], [11, 9], [14, 10], [12, 8], [13, 9], [11, 7], [10, 6], [11, 8], [13, 9], [12, 7], [16, 9], [11, 9.5]])
  const list = (turns, keep = 20) => {
    const SRC = `indicator({ pane: 'price', outputs: { v: { type: 'value' } },
      compute(bar) { if (bar.isLast) bar.label('x', bar.index, bar.close, JSON.stringify(bar.ta.swings(1, 1, ${keep}, ${turns}).reverse().map((s) => [s.index, s.kind, s.n])), {}); return { v: 1 } } })`
    return JSON.parse(runScript(Q, SRC, { bars: BARS }).drawings.find((d) => d.kind === 'label').props.text)
  }
  it('⭐ against the one before it on its own side, an equal one said to be equal', () => {
    expect(list(false).map(([i, k]) => [i, k])).toEqual([
      [1, null], [2, null], [3, 'HH'], [4, 'LL'], [5, 'LH'], [7, 'LL'], [9, 'EH'], [10, 'HL'], [11, 'HH']])
  })
  it('⭐ the oldest one kept is still named against the one dropped before it', () => {
    expect(list(false, 2).map(([i, k]) => [i, k])).toEqual([[10, 'HL'], [11, 'HH']])
  })
  it('⭐ taking turns: of several in a row the most extreme stands, with the number of the one it replaced', () => {
    // two highs in a row (bars 1 and 3: a higher one takes its place), two lows in a row (bars 4 and 6: a lower one does),
    // then a second high under the first (bar 10: it does not stand)
    const TWO = mk([[10, 9], [12, 9.9], [11, 9.95], [14, 10], [12, 8], [12.5, 9], [12.5, 7], [13, 8], [15, 9], [14, 10], [14.5, 10.5], [13, 10.6], [12.9, 10.7]])
    const SRC = (turns) => `indicator({ pane: 'price', outputs: { v: { type: 'value' } },
      compute(bar) { if (bar.isLast) bar.label('x', bar.index, bar.close, JSON.stringify(bar.ta.swings(1, 1, 20, ${turns}).reverse().map((s) => [s.index, s.isHigh, s.price, s.kind, s.n])), {}); return { v: 1 } } })`
    const at = (turns) => JSON.parse(runScript(Q, SRC(turns), { bars: TWO }).drawings.find((d) => d.kind === 'label').props.text)
    expect(at(false).map(([i]) => i)).toEqual([1, 3, 4, 6, 8, 10])
    expect(at(true)).toEqual([[3, true, 14, null, 1], [6, false, 7, null, 2], [8, true, 15, 'HH', 3]])
    expect(at('{ turns: true }')).toEqual(at(true))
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

// ⭐⭐ (2026-12-16, JS capability: market structure) bar.ta.orderBlocks: exact on hand-built bars
describe('order blocks (supply and demand zones)', () => {
  const ohlc = (rows) => rows.map(([o, h, l, c], i) => ({ t: 1700000000 + i * 86400, o, h, l, c, v: 1000 }))
  // 1: a swing high at 13. 4: a close of 14 breaks it; the lowest low between them is bar 3 (7 to 10): a bullish block.
  // 6: a low of 9.5 trades back into it (tested). 7: a close of 6.5 goes through its bottom (gone) and breaks the swing
  // low of bar 3; the highest high between them is bar 5 (12 to 15): a bearish block.
  const BARS = ohlc([[10, 11, 9, 10], [10, 13, 10, 12], [12, 12, 8, 9], [9, 10, 7, 8], [8, 14.5, 8, 14],
    [14, 15, 12, 13], [13, 13.5, 9.5, 11], [11, 11, 6, 6.5]])
  const SRC = `indicator({ pane: 'price', outputs: { side: { type: 'value' }, top: { type: 'value' }, bot: { type: 'value' }, at: { type: 'value' }, open: { type: 'value' }, tested: { type: 'value' } },
    compute(bar) { const g = bar.ta.orderBlocks(1, 1, 10), c = g.created
      return { side: c ? (c.side === 'bull' ? 1 : -1) : 0, top: c ? c.top : null, bot: c ? c.bottom : null, at: c ? c.bar : null,
        open: g.open.length, tested: g.open.length && g.open[0].touched ? 1 : 0 } } })`
  it('⭐ each block on the bar its swing breaks, its zone, tested when traded into, gone on a close through', () => {
    const r = runScript(Q, SRC, { bars: BARS })
    expect(col(r, 'side')).toEqual([0, 0, 0, 0, 1, 0, 0, -1])
    expect([col(r, 'top')[4], col(r, 'bot')[4], col(r, 'at')[4]]).toEqual([10, 7, 3])
    expect([col(r, 'top')[7], col(r, 'bot')[7], col(r, 'at')[7]]).toEqual([15, 12, 5])
    expect(col(r, 'open')).toEqual([0, 0, 0, 0, 1, 1, 1, 1])
    expect(col(r, 'tested')).toEqual([0, 0, 0, 0, 0, 0, 1, 0])
  })
  it('never looks ahead: every bar\'s answer is the same on a history cut at that bar', () => {
    const full = runScript(Q, SRC, { bars: BARS })
    for (const n of [5, 6, 7]) {
      const cut = runScript(Q, SRC, { bars: BARS.slice(0, n) })
      for (const k of ['side', 'open', 'tested']) expect(col(cut, k)).toEqual(col(full, k).slice(0, n))
    }
  })
  it('CONTROL: keep caps the open list, and a break is of a swing that the same rule as bar.ta.structure reads', () => {
    function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296 } }
    const r0 = rng(7); let c = 100
    const LONG = Array.from({ length: 400 }, (_, i) => { const o = c; c = o * (1 + (r0() - 0.5) * 0.04); return { t: 1700000000 + i * 86400, o, h: Math.max(o, c) * (1 + r0() * 0.01), l: Math.min(o, c) * (1 - r0() * 0.01), c, v: 1000 } })
    const S2 = `indicator({ pane: 'price', outputs: { made: { type: 'value' }, broke: { type: 'value' }, open: { type: 'value' } },
      compute(bar) { const g = bar.ta.orderBlocks(4, 3, 2), s = bar.ta.structure(4, 3)
        return { made: g.created ? 1 : 0, broke: s.broke !== null ? 1 : 0, open: g.open.length } } })`
    const r = runScript(Q, S2, { bars: LONG })
    expect(col(r, 'made')).toEqual(col(r, 'broke'))
    expect(col(r, 'made').filter(Boolean).length).toBeGreaterThan(5)
    expect(Math.max(...col(r, 'open'))).toBe(2)
  })
})

// ⭐⭐ (2027-01-01, drawing_set-016 "strong-move origin candles") a zone had no strength to set: every break of a swing made one
describe('bar.ta.orderBlocks: minMove', () => {
  // flat bars of range 2 around 100, a swing high of 103 on bar 20, the base on bar 24 (98 to 100), then a close at 104 on bar 25
  const closes = [...Array(20).fill(100), 102, 100, 100, 100, 99, 104, 104]
  const bars = closes.map((c, i) => ({ t: 1700000000 + i * 86400, o: c, h: i === 25 ? 104.5 : c + 1, l: c - 1, c, v: 1000 }))
  const made = (args) => runScript(Q, `indicator({ outputs: { n: { type: 'value' } }, compute(bar) { return { n: bar.ta.orderBlocks(${args}).created ? 1 : 0 } } })`, { bars }).columns.n.reduce((a, b) => a + b, 0)
  it('the close is 4 past the base of bar 24, whose average range is 2.14: a block at 1.8 average ranges, none at 1.9', () => {
    // true ranges of bars 11 to 24: ten of 2, bar 20 is 3 (103 from 100), bar 21 is 3 (102 to 99), and 2, 2 -> 30 / 14
    expect(made('2, 2, 10')).toBe(1)
    expect(made('2, 2, 10, 1.8')).toBe(1)
    expect(made('2, 2, 10, 1.9')).toBe(0)
  })
  it('CONTROL: a minMove that is no number is refused by name', () => {
    expect(() => made("2, 2, 10, 'big'")).toThrow(/minMove/)
  })
})
