// ⭐⭐⭐ (2026-12-15, JS capability: backtests) bar.trade: one position, filled by rules a member can trust -- the stop tested on
// the bar's LOW (never its close: set d strategy-D001), a gap through a level filled at the open, a bar touching both levels
// taking the stop -- and the stats a "how often does this work" table needs.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript, ScriptLaneError } from './jsLane/jsSandbox.js'
import './jsLane/install.js'

// bar: [open, high, low, close]
const OHLC = [
  [100, 101, 99, 100], [100, 101, 99, 100],   // 1: enter long 100, stop 95, target 110
  [101, 103, 96, 102], [102, 104, 94, 96],    // 3: low 94 touches the 95 stop -> -5% (the close, 96, never decides it)
  [100, 101, 99, 100],                         // 4: enter long 100, stop 95, target 105
  [107, 108, 106, 107],                        // 5: opens above the 105 target -> filled at the OPEN, 107: +7%
  [100, 101, 99, 100],                         // 6: enter short 100, stop 105, target 90
  [100, 106, 89, 95],                          // 7: touches both -> the STOP, 105: -5%
  [100, 101, 99, 100],                         // 8: enter long 100, no levels
  [102, 104, 101, 103],                        // 9: exit at the close, 103: +3%
  [100, 101, 99, 100],                         // 10: enter long 100, stop 90; move the stop to 99 on bar 11
  [101, 102, 100, 101], [100, 100.5, 98.5, 99],  // 12: low 98.5 touches the moved stop 99 -> -1%
]
const BARS = OHLC.map(([o, h, l, c], i) => ({ t: 1700000000 + i * 86400, o, h, l, c, v: 1000 }))
let Q
beforeAll(async () => { Q = await loadSandbox() })

const SRC = `indicator({ pane: 'own', outputs: { pct: { type: 'value' }, why: { type: 'value' }, wr: { type: 'value' },
  tot: { type: 'value' }, pf: { type: 'value' }, dd: { type: 'value' }, n: { type: 'value' } },
  compute(bar) {
    const i = bar.index, t = bar.trade
    if (i === 1) t.enter('long', { stop: 95, target: 110 })
    if (i === 4) t.enter('long', { stop: 95, target: 105 })
    if (i === 6) t.enter('short', { stop: 105, target: 90 })
    if (i === 8) t.enter('long')
    if (i === 9) t.exit()
    if (i === 10) t.enter('long', { stop: 90 })
    if (i === 11) t.move({ stop: 99 })
    const s = t.stats(), last = t.last
    return { pct: last ? last.pct : null, why: last ? ['stop', 'target', 'exit'].indexOf(last.reason) : null,
      wr: s.winRate, tot: s.totalPct, pf: s.profitFactor, dd: s.maxDrawdownPct, n: s.trades } } })`
const col = (r, k) => Array.from(r.columns[k], (v) => (Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : null))
const refusal = (src) => { try { runScript(Q, src, { bars: BARS }); return null } catch (e) { return e instanceof ScriptLaneError ? e.code : String(e) } }

describe('bar.trade fills by rules a member can trust', () => {
  const r = () => runScript(Q, SRC, { bars: BARS })
  it('⭐ each exit, on the bar it happens, at the price the rules give', () => {
    const pct = col(r(), 'pct'), why = col(r(), 'why')
    expect(pct[3]).toBe(-5); expect(why[3]).toBe(0)          // the stop, on the low, not the close
    expect(pct[5]).toBe(7); expect(why[5]).toBe(1)           // a gap through the target fills at the open
    expect(pct[7]).toBe(-5); expect(why[7]).toBe(0)          // both touched: the stop
    expect(pct[9]).toBe(3); expect(why[9]).toBe(2)           // exit at the close
    expect(pct[12]).toBe(-1); expect(why[12]).toBe(0)        // the moved (trailing) stop
    expect(pct.filter((v) => v !== null)).toHaveLength(5)    // nothing else closed
  })
  it('⭐ the stats a hit-rate table needs', () => {
    const last = (k) => col(r(), k).at(-1)
    expect(last('n')).toBe(5)
    expect(last('wr')).toBe(40)
    expect(last('pf')).toBe(Math.round((10 / 11) * 1e6) / 1e6)
    const eq = [0.95, 1.07, 0.95, 1.03, 0.99].reduce((a, x) => a * x, 1)
    expect(last('tot')).toBe(Math.round(100 * (eq - 1) * 1e6) / 1e6)
    expect(last('dd')).toBeGreaterThan(0)
  })
  it('one position at a time: a second entry while one is open is declined, not stacked', () => {
    const src = SRC.replace("if (i === 4) t.enter('long', { stop: 95, target: 105 })", "if (i === 2) t.enter('long'); if (i === 4) t.enter('long', { stop: 95, target: 105 })")
    expect(col(runScript(Q, src, { bars: BARS }), 'n').at(-1)).toBe(5)
  })
  it('⛔ a side that is not long / short is refused by name', () => {
    expect(refusal(SRC.replace("t.enter('long', { stop: 95, target: 110 })", "t.enter('buy')"))).toBe('script:object')
  })
  // ⭐⭐ (2026-12-16, capability set K006: "stop at the gap day low" on a day that closed on its low put the stop AT the entry, the
  // tester refused the whole script, and the chart drew nothing) AN ENTRY THAT CANNOT BE TAKEN IS SKIPPED AND COUNTED, never a crash:
  // one bad bar in ten years of history must not cost the member every other trade.
  it('⭐ a stop through the fill, or a target the wrong side of it, skips that entry and counts it; the rest of the test runs', () => {
    const src = SRC.replace("t.enter('long', { stop: 95, target: 110 })", "sk = [t.enter('long', { stop: 100.5 }), t.enter('long', { stop: 105 }), t.enter('long', { target: 99 })]")
      .replace("const i = bar.index, t = bar.trade", "const i = bar.index, t = bar.trade; let sk = null")
      .replace("outputs: { pct:", "outputs: { took: { type: 'value' }, skipped: { type: 'value' }, pct:")
      .replace("return { pct:", "return { took: sk ? sk.filter(Boolean).length : null, skipped: s.skipped, pct:")
    const r = runScript(Q, src, { bars: BARS })
    expect(col(r, 'took')[1]).toBe(0)
    expect(col(r, 'skipped').at(-1)).toBe(3)
    expect(col(r, 'n').at(-1)).toBe(4)                                     // the four later trades are all there
  })
  // ⭐⭐ (2026-12-16, K006 again) "buy every gap up at the open, stop at the gap day's low": 73 of 177 gap days opened AT their low,
  // so the stop sat at the fill and those days were left out of the numbers. A stop at the fill has nothing to lose and is a
  // real order: the trade is taken, and the stop is tested from the next bar like any other.
  it('⭐ a stop AT the fill is taken, and is out for 0% once price trades back through it', () => {
    const src = (stopBar) => `indicator({ pane: 'own', outputs: { took: { type: 'value' }, pct: { type: 'value' }, why: { type: 'value' }, skipped: { type: 'value' } },
      compute(bar) { const t = bar.trade; let took = null
        if (bar.index === ${stopBar}) took = t.enter('long', { price: bar.open, stop: bar.open })
        return { took: took === null ? null : took ? 1 : 0, pct: t.last ? t.last.pct : null, why: t.last ? t.last.reason === 'stop' ? 1 : 0 : null, skipped: t.stats().skipped } } })`
    const a = runScript(Q, src(1), { bars: BARS })                         // bought at 100; that bar trades down to 99
    expect(col(a, 'took')[1]).toBe(1)
    expect([col(a, 'pct')[2], col(a, 'why')[2]]).toEqual([0, 1])
    expect(col(a, 'skipped').at(-1)).toBe(0)
    const b = runScript(Q, src(5), { bars: BARS })                         // bought at 107; that bar trades down to 106
    expect(col(b, 'took')[5]).toBe(1)
    expect(col(b, 'pct')[6]).toBe(0)
    // the day that opens ON its low (the gap day of K006): nothing traded under the stop that day, so the trade lives on
    const flat = BARS.map((x, i) => (i === 1 ? { ...x, o: 99, l: 99 } : x))
    const c = runScript(Q, src(1), { bars: flat })                         // bought at 99 = that bar's low; bar 2's low is 96
    expect(col(c, 'took')[1]).toBe(1)
    expect([col(c, 'pct')[2], col(c, 'why')[2]]).toEqual([0, 1])
    const short = src(1).replace("'long'", "'short'")                     // a short's stop at the fill is taken too
    expect(col(runScript(Q, short, { bars: BARS }), 'took')[1]).toBe(1)
  })
  // ⭐⭐ (2026-12-16, K006 / K015: "the trade engine does not check a stop on the entry bar, so a stop touched that day is ignored",
  // every grading) BOUGHT AT THE OPEN, THE REST OF THAT BAR IS STILL AHEAD: a level it trades THROUGH takes the trade out there.
  describe('an entry filled at its bar\'s open is tested on that bar', () => {
    // bar 2 is [open 101, high 103, low 96, close 102]; bar 3 is [102, 104, 94, 96]
    const src = (opts) => `indicator({ pane: 'own', outputs: { pct: { type: 'value' }, why: { type: 'value' }, xbar: { type: 'value' }, held: { type: 'value' }, open: { type: 'value' } },
      compute(bar) { const t = bar.trade
        if (bar.index === 2) t.enter('long', ${opts})
        const last = t.last
        return { pct: last ? last.pct : null, why: last ? ['stop', 'target', 'exit', 'time'].indexOf(last.reason) : null, xbar: last ? last.exitBar : null,
          held: last ? last.bars : null, open: t.open ? 1 : 0 } } })`
    const at = (opts) => { const r = runScript(Q, src(opts), { bars: BARS }); return (k, i) => col(r, k)[i] }
    it('THE FINDING: a stop the entry bar trades through is out at the stop, on that bar, told on the next', () => {
      const c = at(`{ price: bar.open, stop: 98 }`)
      expect(c('pct', 3)).toBeCloseTo(100 * (98 - 101) / 101, 6)
      expect([c('why', 3), c('xbar', 3), c('held', 3), c('open', 3)]).toEqual([0, 2, 0, 0])
    })
    it('a target the entry bar trades through is taken there', () => {
      const c = at(`{ price: bar.open, target: 102.5 }`)
      expect(c('pct', 3)).toBeCloseTo(100 * (102.5 - 101) / 101, 6)
      expect([c('why', 3), c('xbar', 3)]).toEqual([1, 2])
    })
    it('through both on that bar is the stop, as on every other bar', () => {
      expect(at(`{ price: bar.open, stop: 98, target: 102.5 }`)('why', 3)).toBe(0)
    })
    it('a stop AT that bar\'s own low was not known at the open and is not hit there: bar 3 trades through it', () => {
      const c = at(`{ price: bar.open, stop: bar.low }`)                    // 96; bar 3's low is 94
      expect(c('pct', 3)).toBeCloseTo(100 * (96 - 101) / 101, 6)
      expect([c('why', 3), c('xbar', 3), c('held', 3)]).toEqual([0, 3, 1])
    })
    it('CONTROL: bought at the close, the entry bar is over: its range is never tested', () => {
      const c = at(`{ stop: 98 }`)                                           // close 102; bar 3 opens 102 and trades to 94
      expect(c('pct', 3)).toBeCloseTo(100 * (98 - 102) / 102, 6)
      expect([c('xbar', 3), c('held', 3)]).toEqual([3, 1])
    })
    it('CONTROL: a level the entry bar never reached leaves the trade open', () => {
      const c = at(`{ price: bar.open, stop: 90, target: 120 }`)
      expect([c('pct', 3), c('open', 3)]).toEqual([null, 1])
    })
  })
  // (2026-12-16, K009 / K015: "entries fill at the next open while exits fill at the same close", four notes a grading)
  it('⭐ an exit fills at the open when the script says so, and never at a price the bar did not trade', () => {
    const src = (px) => `indicator({ pane: 'own', outputs: { pct: { type: 'value' }, ok: { type: 'value' }, open: { type: 'value' } },
      compute(bar) { const t = bar.trade; let ok = null
        if (bar.index === 1) t.enter('long')                                  // the close, 100
        if (bar.index === 2) ok = t.exit({ price: ${px} })                    // bar 2 is [101, 103, 96, 102]
        return { pct: t.last ? t.last.pct : null, ok: ok === null ? null : ok ? 1 : 0, open: t.open ? 1 : 0 } } })`
    const a = runScript(Q, src('bar.open'), { bars: BARS })
    expect([col(a, 'ok')[2], col(a, 'pct')[2], col(a, 'open')[2]]).toEqual([1, 1, 0])        // out at 101: +1%, not the close's +2%
    const b = runScript(Q, src('150'), { bars: BARS })
    expect([col(b, 'ok')[2], col(b, 'pct')[2], col(b, 'open')[2]]).toEqual([0, null, 1])     // not traded there: still held
    const c = runScript(Q, src('bar.open').replace("t.exit({ price: bar.open })", "t.exit()"), { bars: BARS })
    expect(col(c, 'pct')[2]).toBe(2)                                                          // CONTROL: no price is the close
  })
  it('⭐ fills at the open when the script says so (price: bar.open), and never at a price the bar did not trade', () => {
    const src = `indicator({ pane: 'own', outputs: { entry: { type: 'value' }, took: { type: 'value' }, pct: { type: 'value' }, skipped: { type: 'value' } },
      compute(bar) { const t = bar.trade; let took = null
        if (bar.index === 2) took = t.enter('long', { price: bar.open, stop: 96.5 })       // open 101; that bar trades down to 96, through the stop
        if (bar.index === 8) took = t.enter('long', { price: 150 })                          // bar 8 traded 99-101
        return { entry: t.open ? t.open.entry : null, took: took === null ? null : took ? 1 : 0, pct: t.last ? t.last.pct : null, skipped: t.stats().skipped } } })`
    const r = runScript(Q, src, { bars: BARS })
    expect(col(r, 'entry')[2]).toBe(101); expect(col(r, 'took')[2]).toBe(1)
    expect(col(r, 'pct')[3]).toBeCloseTo(100 * (96.5 - 101) / 101, 6)      // out at the stop, told on bar 3
    expect(col(r, 'took')[8]).toBe(0); expect(col(r, 'skipped').at(-1)).toBe(1)
  })
})

describe('the equity curve', () => {
  // (2026-12-16, capability K031) the natural read: the stats object carries the curve too
  it('stats().equity is the same curve', () => {
    const r = runScript(Q, SRC.replace("outputs: { pct:", "outputs: { eq: { type: 'value' }, se: { type: 'value' }, pct:").replace("return { pct:", "return { eq: t.equity, se: t.stats().equity, pct:"), { bars: BARS })
    expect(col(r, 'se')).toEqual(col(r, 'eq'))
    expect(col(r, 'se').some((v) => v !== 100 && v !== null)).toBe(true)
  })
  it('⭐ starts at 100, compounds each closed trade and marks the open one at the close', () => {
    const r = runScript(Q, SRC.replace("outputs: { pct:", "outputs: { eq: { type: 'value' }, pct:").replace("return { pct:", "return { eq: t.equity, pct:"), { bars: BARS })
    const eq = col(r, 'eq')
    expect(eq[0]).toBe(100); expect(eq[1]).toBe(100)                           // entered at this close: nothing made yet
    expect(eq[2]).toBe(102)                                                    // open long from 100, close 102
    expect(eq[3]).toBe(95)                                                     // stopped at 95: -5%
    expect(eq[5]).toBe(Math.round(95 * 1.07 * 1e6) / 1e6)                      // +7% at the open through the target
    expect(eq[7]).toBe(Math.round(95 * 1.07 * 0.95 * 1e6) / 1e6)               // the short's stop: -5%
    expect(eq.at(-1)).toBe(Math.round(95 * 1.07 * 0.95 * 1.03 * 0.99 * 1e6) / 1e6)
  })
})

// ⭐⭐ (2026-12-16, JS capability: strategies) a trailing stop, an exit after N bars, scaling out, costs, and the list of trades
describe('bar.trade: trailing stops, timed exits, partial exits and costs', () => {
  const O2 = [
    [100, 101, 99, 100],                        // 0: long 100, trail 5 -> stop 95
    [101, 106, 100, 105],                       // 1: high 106 -> stop 101
    [105, 110, 104, 109],                       // 2: low 104 is above 101; high 110 -> stop 105
    [108, 109, 104, 106],                       // 3: low 104 touches 105 -> +5%
    [100, 101, 99, 100],                        // 4: long 100, out after 2 bars
    [101, 102, 100, 101], [102, 104, 101, 103], // 6: the second bar after: out at its close, 103 -> +3%
    [100, 101, 99, 100],                        // 7: long 100
    [109, 111, 108, 110],                       // 8: half out at 110
    [119, 121, 118, 120],                       // 9: the rest at 120 -> (10 + 20) / 2 = +15%, ONE trade
    [100, 101, 99, 100],                        // 10: short 100, trailing 10% -> stop 110
    [95, 96, 90, 91],                           // 11: low 90 -> stop 99
    [92, 99.5, 91, 98],                         // 12: high 99.5 touches 99 -> +1%
  ]
  const B2 = O2.map(([o, h, l, c], i) => ({ t: 1700000000 + i * 86400, o, h, l, c, v: 1000 }))
  const S = (costs) => `indicator({ pane: 'own', outputs: { pct: { type: 'value' }, why: { type: 'value' }, n: { type: 'value' }, stop: { type: 'value' },
    aw: { type: 'value' }, al: { type: 'value' }, ab: { type: 'value' }, best: { type: 'value' }, worst: { type: 'value' }, eq: { type: 'value' },
    l0: { type: 'value' }, l0bar: { type: 'value' }, ln: { type: 'value' }, half: { type: 'value' } },
    compute(bar) {
      const i = bar.index, t = bar.trade
      ${costs}
      if (i === 0) t.enter('long', { trail: 5 })
      if (i === 4) t.enter('long', { bars: 2 })
      if (i === 7) t.enter('long')
      const half = i === 8 ? t.exit({ pct: 50 }) : null
      if (i === 9) t.exit()
      if (i === 10) t.enter('short', { trailPct: 10 })
      const s = t.stats(), last = t.last, list = t.trades(2)
      return { pct: last ? last.pct : null, why: last ? ['stop', 'target', 'exit', 'time'].indexOf(last.reason) : null, n: s.trades,
        stop: t.open ? t.open.stop : null, aw: s.avgWinPct, al: s.avgLossPct, ab: s.avgBars, best: s.bestPct, worst: s.worstPct, eq: t.equity,
        l0: list.length ? list[0].pct : null, l0bar: list.length ? list[0].bar : null, ln: list.length, half: half === null ? null : (half ? 1 : 0) } } })`
  const run = (costs = '') => runScript(Q, S(costs), { bars: B2 })
  it('⭐ the stop trails the best price by a distance or a percent and only ever tightens', () => {
    const r = run()
    expect(col(r, 'stop').slice(0, 4)).toEqual([95, 101, 105, null])
    expect(col(r, 'stop').slice(10)).toEqual([110, 99, null])
    expect(col(r, 'pct')[3]).toBe(5); expect(col(r, 'why')[3]).toBe(0)
    expect(col(r, 'pct')[12]).toBe(1); expect(col(r, 'why')[12]).toBe(0)
  })
  it('⭐ out at the close of the Nth bar after the entry', () => {
    const r = run()
    expect(col(r, 'pct').slice(4, 7)).toEqual([null, null, 3]); expect(col(r, 'why')[6]).toBe(3)
  })
  it('⭐ scaling out: part at one price, the rest at another, one trade at their weighted return', () => {
    const r = run()
    expect(col(r, 'half')[8]).toBe(1)
    expect(col(r, 'pct').slice(7, 10)).toEqual([null, null, 15])
    expect(col(r, 'n').slice(7, 10)).toEqual([2, 2, 3])
    expect(col(r, 'eq')[8]).toBeCloseTo(100 * 1.05 * 1.03 * 1.10, 6)      // half banked at +10, half marked at +10
  })
  it('⭐ the stats a table needs and the newest trades, newest first', () => {
    const r = run(), last = B2.length - 1
    expect([col(r, 'n')[last], col(r, 'aw')[last], col(r, 'al')[last], col(r, 'ab')[last], col(r, 'best')[last], col(r, 'worst')[last]])
      .toEqual([4, 6, null, 2.25, 15, 1])
    expect([col(r, 'ln')[last], col(r, 'l0')[last], col(r, 'l0bar')[last]]).toEqual([2, 1, 10])
  })
  it('⭐ costs: a commission and slippage per side come off every trade', () => {
    const r = run(`t.costs({ commissionPct: 0.1, slippagePct: 0.05 })`)
    expect(col(r, 'pct')[3]).toBe(4.7); expect(col(r, 'pct')[9]).toBe(14.7)
  })
  it('CONTROL: a trade with none of these is as before, and a wrong option is refused by name', () => {
    expect(refusal(S('').replace('trail: 5', 'trail: -1'))).toBe('script:object')
    expect(refusal(S('').replace('bars: 2', 'bars: 0'))).toBe('script:object')
    expect(refusal(S('').replace('pct: 50', 'pct: 0'))).toBe('script:object')
  })
})

// ⭐⭐ (2026-12-16) SCALING IN. enter({ size }) takes a share of a full position and add({ pct }) adds to it: the entry is the
// average price of what is held weighted by the money in each part, so the trade's return is every part's.
describe('bar.trade: scaling in (size and add)', () => {
  // bar: [open, high, low, close]
  const O = [
    [100, 101, 99, 100],     // 0: enter long, half a position, at 100
    [110, 111, 109, 110],    // 1: add the other half at 110
    [121, 122, 120, 121],    // 2: exit all at 121: 0.5 * 21% + 0.5 * 10% = 15.5%
    [100, 101, 99, 100],     // 3: enter long, a full position at 100, stop 90
    [105, 106, 104, 105],    // 4: add a full position at 105 with the stop raised to 100
    [103, 104, 99, 100],     // 5: low 99 touches the 100 stop: 1 * 0% + 1 * (100 - 105) / 105
    [100, 101, 99, 100],     // 6: enter, then an add with no room to its stop is skipped
    [100, 101, 99, 100],     // 7
  ]
  const B = O.map(([o, h, l, c], i) => ({ t: 1700000000 + i * 86400, o, h, l, c, v: 1000 }))
  const S = (body) => `indicator({ pane: 'own', outputs: { pct: { type: 'value' }, entry: { type: 'value' }, size: { type: 'value' },
    adds: { type: 'value' }, eq: { type: 'value' }, sk: { type: 'value' }, ok: { type: 'value' } },
    compute(bar) { const i = bar.index, t = bar.trade; let ok = null
      ${body}
      const last = t.last, open = t.open
      return { pct: last ? last.pct : null, entry: open ? open.entry : null, size: last ? last.size : (open ? open.size : null),
        adds: last ? last.adds : null, eq: t.equity, sk: t.stats().skipped, ok: ok === null ? null : (ok ? 1 : 0) } } })`
  const r6 = (v) => (Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : null)
  const run = (body) => { const r = runScript(Q, S(body), { bars: B }); return (k) => Array.from(r.columns[k], r6) }

  it('⭐ THE CASE: half at 100, half at 110, out at 121 is +15.5% on a full position, with the entry averaged by money', () => {
    const c = run(`if (i === 0) t.enter('long', { size: 50 })
      if (i === 1) ok = t.add({ pct: 50 })
      if (i === 2) t.exit()`)
    expect(c('ok')[1]).toBe(1)
    expect(c('entry')[0]).toBe(100)
    expect(c('entry')[1]).toBe(r6(1 / (0.5 / 100 + 0.5 / 110)))     // 104.761905: the same money in each part
    expect(c('pct')[2]).toBe(15.5)
    expect(c('size')[2]).toBe(1)
    expect(c('adds')[2]).toBe(1)
    expect(c('eq')[1]).toBe(105)        // marked on bar 1: only the first half has moved (10% on half)
    expect(c('eq')[2]).toBe(115.5)
  })
  it('⚰️ exit() with no pct closes all that is held, past one full position too; exit({ pct: 100 }) closes one full position', () => {
    const body = (exit) => `if (i === 0) t.enter('long', { size: 100 })
      if (i === 1) ok = t.add({ pct: 100 })
      if (i === 2) ${exit}`
    const all = run(body('t.exit()'))
    expect(all('size')[2]).toBe(2)
    expect(all('entry').slice(2)).toEqual([null, null, null, null, null, null])
    expect(all('pct')[2]).toBe(31)                                    // 1 * 21% + 1 * 10%
    expect(all('eq')[2]).toBe(131)
    const one = run(body('t.exit({ pct: 100 })'))
    expect(one('pct')[2]).toBe(null)
    expect(one('entry')[2]).toBe(r6(2 / (1 / 100 + 1 / 110)))
    const big = run(`if (i === 0) t.enter('long', { size: 150 })
      if (i === 2) t.exit()`)
    expect(big('pct')[2]).toBe(31.5)
    expect(big('entry')[3]).toBe(null)
  })
  it('an add may carry the stop: both parts leave at it, and the return is each part\'s own', () => {
    const c = run(`if (i === 3) t.enter('long', { stop: 90 })
      if (i === 4) t.add({ stop: 100 })`)
    expect(c('pct')[5]).toBe(r6(100 * (100 - 105) / 105))            // -4.761905 on two full positions' money: 0% + -4.76%
    expect(c('size')[5]).toBe(2)
  })
  it('⛔ CONTROL: with no size and no add a trade is what it always was (size 1, no adds)', () => {
    const c = run(`if (i === 0) t.enter('long')
      if (i === 2) t.exit()`)
    expect(c('pct')[2]).toBe(21)
    expect(c('size')[2]).toBe(1)
    expect(c('adds')[2]).toBe(0)
  })
  it('an add with no position is false; one with no room to the stop, or past ten positions, is skipped and counted', () => {
    const c = run(`if (i === 5) ok = t.add({ pct: 50 })
      if (i === 6) { t.enter('long', { stop: 95 }); ok = t.add({ stop: 100.5 }) }
      if (i === 7) ok = t.add({ pct: 1000 })`)
    expect(c('ok')[5]).toBe(0)
    expect(c('sk')[5]).toBe(0)
    expect(c('ok')[6]).toBe(0)
    expect(c('sk')[6]).toBe(1)
    expect(c('ok')[7]).toBe(0)
    expect(c('sk')[7]).toBe(2)
  })
  it('costs come off every part bought and sold; a partial exit is a share of a full position', () => {
    const c = run(`if (i === 0) { t.costs({ commissionPct: 0.1 }); t.enter('long', { size: 50 }) }
      if (i === 1) { t.add({ pct: 50 }); t.exit({ pct: 50 }) }
      if (i === 2) t.exit()`)
    // bar 1: avg entry 104.761905, half out at 110 (+5% of that half = 2.5), then half at 121 (0.5 * 15.5%); costs 0.2 * 1
    const avg = 1 / (0.5 / 100 + 0.5 / 110)
    expect(c('pct')[2]).toBe(r6(0.5 * 100 * (110 - avg) / avg + 0.5 * 100 * (121 - avg) / avg - 0.2))
  })
  it('a size or a pct that is not a percent above 0 is refused by name', () => {
    const code = (body) => { try { runScript(Q, S(body), { bars: B }); return null } catch (e) { return e instanceof ScriptLaneError ? e.code : String(e) } }
    expect(code(`t.enter('long', { size: 0 })`)).toBe('script:object')
    expect(code(`t.enter('long'); t.add({ pct: -5 })`)).toBe('script:object')
    expect(code(`t.enter('long', { size: 'half' })`)).toBe('script:object')
  })
})

// (2026-12-17, K001) An exit the script makes AT THIS BAR'S OPEN is ahead of a stop or target the bar reached later: the open
// is the bar's first price. The engine tests the levels before compute runs, so it takes that close back.
describe('bar.trade: an exit at the open comes before a level the same bar reaches later', () => {
  // bar: [open, high, low, close]; enter long 100 at bar 0's close, stop 95
  const mk = (rows) => rows.map(([o, h, l, c], i) => ({ t: 1700000000 + i * 86400, o, h, l, c, v: 1000 }))
  const src = (exit) => `indicator({ pane: 'own', outputs: { pct: { type: 'value' }, why: { type: 'value' }, n: { type: 'value' }, ok: { type: 'value' } },
    compute(bar) {
      const t = bar.trade
      if (bar.index === 0) t.enter('long', { stop: 95, target: 120 })
      let ok = null
      if (bar.index === 2) ok = (${exit}) ? 1 : 0
      const last = t.last
      return { pct: last ? last.pct : null, why: last ? ['stop', 'target', 'exit'].indexOf(last.reason) : null, n: t.stats().trades, ok } } })`
  const run = (rows, exit) => runScript(Q, src(exit), { bars: mk(rows) })
  const INSIDE = [[100, 101, 99, 100], [100, 102, 99, 101], [102, 103, 94, 96], [96, 97, 95.5, 96]]   // bar 2 opens 102, trades to 94
  it('⭐ THE CASE: sold at the open, 102 (+2%), not at the 95 stop the bar reached afterwards', () => {
    const r = run(INSIDE, 't.exit({ price: bar.open })')
    expect(col(r, 'pct')[2]).toBe(2); expect(col(r, 'why')[2]).toBe(2); expect(col(r, 'ok')[2]).toBe(1)
    expect(col(r, 'n')[3]).toBe(1)
  })
  it('⛔ CONTROL: with no exit the stop takes it, -5%; and an exit at the close is too late for a stopped trade', () => {
    const a = run(INSIDE, 'false')
    expect(col(a, 'pct')[2]).toBe(-5); expect(col(a, 'why')[2]).toBe(0)
    const b = run(INSIDE, 't.exit()')
    expect(col(b, 'pct')[2]).toBe(-5); expect(col(b, 'ok')[2]).toBe(0)
  })
  it('⛔ a bar that OPENED through the stop was out at that open already: the exit changes nothing', () => {
    const r = run([[100, 101, 99, 100], [100, 102, 99, 101], [94, 96, 93, 95], [95, 96, 94, 95]], 't.exit({ price: bar.open })')
    expect(col(r, 'pct')[2]).toBe(-6); expect(col(r, 'why')[2]).toBe(0); expect(col(r, 'ok')[2]).toBe(0)
  })
  it('half sold at the open, the rest still leaves at the stop the bar reached: +1% and -2.5%', () => {
    const r = run(INSIDE, 't.exit({ price: bar.open, pct: 50 })')
    expect(col(r, 'pct')[2]).toBe(-1.5); expect(col(r, 'why')[2]).toBe(0); expect(col(r, 'n')[3]).toBe(1)
  })
  it('the same for a target reached inside the bar', () => {
    const r = run([[100, 101, 99, 100], [100, 102, 99, 101], [102, 121, 101, 118], [118, 119, 117, 118]], 't.exit({ price: bar.open })')
    expect(col(r, 'pct')[2]).toBe(2); expect(col(r, 'why')[2]).toBe(2)
  })
})

// ⭐⭐ (2026-12-22, set x X034 "charge 0.1% commission per side and 0.2% slippage on every fill and show net and gross results
// next to each other") the gross column came from a second book the script kept by hand, which measured the drawdown and the
// average its own way, so the two columns did not describe the same trades. ONE book, both numbers.
// ⭐⭐ (2027-01-01, strategy-014) a table's "max drawdown" read 8.5% beside an equity curve that fell 11%: it was read off closed
// trades alone, so a fall a trade came back from was never in it
describe('bar.trade: the drawdown is the equity curve\'s own', () => {
  const CLOSES = [100, 100, 120, 90, 130, 130, 130], bars = CLOSES.map((c, i) => ({ t: 1700000000 + i * 86400, o: c, h: c + 1, l: c - 1, c, v: 1000 }))
  const src = (exitAt) => `indicator({ pane: 'own', outputs: { dd: { type: 'value' }, eq: { type: 'line' } }, compute(bar) { const t = bar.trade
    if (bar.index === 1) t.enter('long')
    if (bar.index === ${exitAt}) t.exit()
    const s = t.stats(); return { dd: s.maxDrawdownPct, eq: s.equity } } })`
  it('⭐⭐ THE CASE: one winning trade that fell from 120 to 90 on the way drew down 25%, the curve\'s own fall', () => {
    const r = runScript(Q, src(5), { bars }), eq = col(r, 'eq')
    let peak = 0, dd = 0
    for (const v of eq) { peak = Math.max(peak, v); dd = Math.max(dd, 100 * (1 - v / peak)) }
    expect(dd).toBeCloseTo(25, 6)
    expect(col(r, 'dd').at(-1)).toBeCloseTo(25, 6)
    expect(col(r, 'dd')[4]).toBeNull()                       // no closed trade yet: as before
  })
  it('read on the last bar alone it is the same: the bars before are marked whether or not the script asked', () => {
    const once = src(5).replace('const s = t.stats(); return { dd: s.maxDrawdownPct, eq: s.equity }', 'return { dd: bar.isLast ? t.stats().maxDrawdownPct : null, eq: null }')
    expect(col(runScript(Q, once, { bars }), 'dd').at(-1)).toBeCloseTo(25, 6)
  })
})

describe('bar.trade: net and gross from one book', () => {
  // the first describe's five trades (-5, +7, -5, +3, -1 before costs), and one still open at the last bar
  const KEYS = ['trades', 'winRate', 'avgPct', 'totalPct', 'profitFactor', 'maxDrawdownPct', 'bestPct', 'worstPct', 'avgBars', 'equity']
  const S = (costs, more = '') => `indicator({ pane: 'own', outputs: { one: { type: 'value' }, oneGross: { type: 'value' },
    ${KEYS.map((k) => `n_${k}: { type: 'value' }, g_${k}: { type: 'value' }`).join(', ')} },
    compute(bar) {
      const i = bar.index, t = bar.trade
      ${costs}
      if (i === 1) t.enter('long', { stop: 95, target: 110 })
      if (i === 4) t.enter('long', { stop: 95, target: 105 })
      if (i === 6) t.enter('short', { stop: 105, target: 90 })
      if (i === 8) t.enter('long')
      if (i === 9) t.exit()
      if (i === 10) t.enter('long', { stop: 90 })
      if (i === 11) t.move({ stop: 99 })
      ${more}
      const s = t.stats(), last = t.last, out = { one: last ? last.pct : null, oneGross: last ? last.grossPct : null }
      for (const k of ${JSON.stringify(KEYS)}) { out['n_' + k] = s[k]; out['g_' + k] = s.gross[k] }
      return out } })`
  const COST = 't.costs({ commissionPct: 0.1, slippagePct: 0.2 })'
  const last = (r, k) => col(r, k).at(-1)
  const near = (x) => Math.round(x * 1e6) / 1e6
  it('⭐ THE CASE: each trade before and after its 0.6% of costs, and every measure of both', () => {
    const r = runScript(Q, S(COST), { bars: BARS }), G = [-5, 7, -5, 3, -1], N = G.map((x) => x - 0.6)
    expect(col(r, 'oneGross').filter((v) => v !== null)).toEqual(G)
    expect(col(r, 'one').filter((v) => v !== null)).toEqual(N.map(near))
    for (const [pre, xs] of [['g_', G], ['n_', N]]) {                       // by hand, the same way for both
      const up = xs.filter((x) => x > 0), sum = (a) => a.reduce((p, q) => p + q, 0)
      // the equity at every close: the open long of bar 1 stands at 102 on bar 2, the one of bar 10 at 101 on bar 11
      let eq = 1, peak = 1, dd = 0
      const at = (v) => { peak = Math.max(peak, v); dd = Math.max(dd, 100 * (1 - v / peak)) }
      xs.forEach((x, k) => { if (k === 0) at(eq * 1.02); if (k === 4) at(eq * 1.01); eq *= 1 + x / 100; at(eq) })
      expect(last(r, `${pre}trades`)).toBe(5)
      expect(last(r, `${pre}winRate`)).toBe(40)
      expect(last(r, `${pre}avgPct`)).toBeCloseTo(sum(xs) / 5, 5)
      expect(last(r, `${pre}totalPct`)).toBeCloseTo(100 * (eq - 1), 5)
      expect(last(r, `${pre}profitFactor`)).toBeCloseTo(sum(up) / -sum(xs.filter((x) => x <= 0)), 5)
      expect(last(r, `${pre}maxDrawdownPct`)).toBeCloseTo(dd, 5)
      expect(last(r, `${pre}bestPct`)).toBeCloseTo(Math.max(...xs), 5)
      expect(last(r, `${pre}equity`)).toBeCloseTo(100 * eq, 5)
    }
    expect(last(r, 'g_avgBars')).toBe(last(r, 'n_avgBars'))
  })
  it('CONTROL: with no costs the two sides are the same, and the net side is what it was', () => {
    const r = runScript(Q, S(''), { bars: BARS })
    for (const k of KEYS) expect(col(r, `g_${k}`), k).toEqual(col(r, `n_${k}`))
    expect(col(r, 'n_totalPct')).toEqual(col(runScript(Q, SRC, { bars: BARS }), 'tot'))
  })
  it('an open trade is marked at the close on both, and the gross curve carries no cost', () => {
    const r = runScript(Q, S(COST), { bars: BARS })
    expect(col(r, 'g_equity')[2]).toBeCloseTo(102, 6)                      // entered at 100, this close is 102
    expect(col(r, 'n_equity')[2]).toBeCloseTo(102, 6)                      // a cost comes off when the trade closes
    expect(col(r, 'g_equity')[3]).toBeCloseTo(95, 6)
    expect(col(r, 'n_equity')[3]).toBeCloseTo(94.4, 6)
  })
  it('an exit at the open that takes back a stop reached later takes it back from both', () => {
    // bar 3 opens at 102 and later falls to the 95 stop: the script sells at that open, +2%, and the -5% never happened
    const r = runScript(Q, S(COST, 'if (i === 3) t.exit({ price: bar.open })'), { bars: BARS })
    expect(col(r, 'oneGross')[3]).toBeCloseTo(2, 6)
    expect(col(r, 'g_equity')[3]).toBeCloseTo(102, 6)
    expect(col(r, 'n_equity')[3]).toBeCloseTo(101.4, 6)
  })
  it('stats() kept from an earlier bar still says what it said there', () => {
    const src = `indicator({ pane: 'own', outputs: { a: { type: 'value' }, b: { type: 'value' } }, compute(bar) {
      const t = bar.trade, i = bar.index; t.costs({ commissionPct: 0.1 })
      if (i === 1) t.enter('long', { stop: 95 })
      if (i === 4) t.enter('long', { stop: 95, target: 105 })
      if (i === 3) bar.state.kept = t.stats()
      return { a: bar.state.kept ? bar.state.kept.gross.trades : null, b: bar.state.kept ? bar.state.kept.gross.equity : null } } })`
    const r = runScript(Q, src, { bars: BARS })
    expect(last(r, 'a')).toBe(1)
    expect(last(r, 'b')).toBeCloseTo(95, 6)
  })
})
