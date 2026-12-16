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
  it('⭐ a stop at or through the fill, or a target the wrong side of it, skips that entry and counts it; the rest of the test runs', () => {
    const src = SRC.replace("t.enter('long', { stop: 95, target: 110 })", "sk = [t.enter('long', { stop: 100 }), t.enter('long', { stop: 105 }), t.enter('long', { target: 99 })]")
      .replace("const i = bar.index, t = bar.trade", "const i = bar.index, t = bar.trade; let sk = null")
      .replace("outputs: { pct:", "outputs: { took: { type: 'value' }, skipped: { type: 'value' }, pct:")
      .replace("return { pct:", "return { took: sk ? sk.filter(Boolean).length : null, skipped: s.skipped, pct:")
    const r = runScript(Q, src, { bars: BARS })
    expect(col(r, 'took')[1]).toBe(0)
    expect(col(r, 'skipped').at(-1)).toBe(3)
    expect(col(r, 'n').at(-1)).toBe(4)                                     // the four later trades are all there
  })
  it('⭐ fills at the open when the script says so (price: bar.open), and never at a price the bar did not trade', () => {
    const src = `indicator({ pane: 'own', outputs: { entry: { type: 'value' }, took: { type: 'value' }, pct: { type: 'value' }, skipped: { type: 'value' } },
      compute(bar) { const t = bar.trade; let took = null
        if (bar.index === 2) took = t.enter('long', { price: bar.open, stop: 96.5 })       // open 101; the entry bar's own low (96) is not tested
        if (bar.index === 8) took = t.enter('long', { price: 150 })                          // bar 8 traded 99-101
        return { entry: t.open ? t.open.entry : null, took: took === null ? null : took ? 1 : 0, pct: t.last ? t.last.pct : null, skipped: t.stats().skipped } } })`
    const r = runScript(Q, src, { bars: BARS })
    expect(col(r, 'entry')[2]).toBe(101); expect(col(r, 'took')[2]).toBe(1)
    expect(col(r, 'pct')[3]).toBeCloseTo(100 * (96.5 - 101) / 101, 6)      // bar 3: low 94 touches the stop
    expect(col(r, 'took')[8]).toBe(0); expect(col(r, 'skipped').at(-1)).toBe(1)
  })
})

describe('the equity curve', () => {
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
