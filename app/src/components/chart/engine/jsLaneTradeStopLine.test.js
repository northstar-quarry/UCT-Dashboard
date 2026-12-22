// ⭐⭐ (2026-12-21, capability N535, 3 of 12 gradings: "the stop step runs straight from one trade's stop into the next with
// no gap", "tall vertical connectors that look like a large box") bar.trade.stop, THE STOP TO DRAW: the open trade's stop,
// null while no trade is held and on a bar a trade closed on, so a trade that opens on the bar another closed on does not
// have its stop joined to the one before.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import TABLE from './jsLane/helperTable.json'
import './jsLane/install.js'

// bar: [open, high, low, close]
const OHLC = [
  [100, 101, 99, 100],     // 0: flat
  [100, 101, 99, 100],     // 1: enter long, stop 95
  [100, 102, 99, 101],     // 2: held; the stop is moved to 97
  [101, 102, 96, 98],      // 3: low 96 touches 97 -> stopped; a short is entered on this same bar, stop 104
  [98, 99, 97, 98],        // 4: held short
  [98, 105, 97, 104],      // 5: high 105 touches 104 -> stopped; nothing entered
  [104, 105, 103, 104],    // 6: flat
  [104, 105, 103, 104],    // 7: enter long, stop 100
  [104, 106, 103, 105],    // 8: held
]
const BARS = OHLC.map(([o, h, l, c], i) => ({ t: 1700000000 + i * 86400, o, h, l, c, v: 1000 }))
let Q
beforeAll(async () => { Q = await loadSandbox() })
const col = (r, k) => Array.from(r.columns[k], (v) => (Number.isFinite(v) ? v : null))

const SRC = `indicator({ pane: 'price', outputs: { stop: { type: 'step' }, hand: { type: 'value' }, raw: { type: 'value' } },
  compute(bar) {
    const i = bar.index, t = bar.trade, st = bar.state
    if (t.last) st.stop = null
    if (i === 1 && t.enter('long', { stop: 95 })) st.stop = 95
    if (i === 2) { t.move({ stop: 97 }); st.stop = 97 }
    if (i === 3 && t.enter('short', { stop: 104 })) st.stop = 104
    if (i === 7 && t.enter('long', { stop: 100 })) st.stop = 100
    return { stop: t.stop, hand: t.open && st.stop != null ? st.stop : null, raw: t.open ? t.open.stop : null } } })`

describe('bar.trade.stop is the stop to draw', () => {
  it('THE CASE: a trade opened on the bar another closed on starts its stop on the bar after', () => {
    const r = runScript(Q, SRC, { bars: BARS })
    //                           0     1   2   3     4    5     6     7    8
    expect(col(r, 'stop')).toEqual([null, 95, 97, null, 104, null, null, 100, 100])
    // what the graded builds drew: the old stop (97, bar 2) runs straight into the new one (104, bar 3)
    expect(col(r, 'hand')).toEqual([null, 95, 97, 104, 104, null, null, 100, 100])
    expect(col(r, 'raw')).toEqual(col(r, 'hand'))            // bar.trade.open.stop is unchanged: the level itself
  })
  it('CONTROL: a trade with no stop, a trailed stop and a script\'s own value', () => {
    const none = runScript(Q, `indicator({ outputs: { s: { type: 'value' } }, compute(bar) {
      if (bar.index === 1) bar.trade.enter('long'); return { s: bar.trade.stop } } })`, { bars: BARS })
    expect(col(none, 's').every((v) => v === null)).toBe(true)
    const trail = runScript(Q, `indicator({ outputs: { s: { type: 'value' }, o: { type: 'value' } }, compute(bar) {
      if (bar.index === 7) bar.trade.enter('long', { trail: 3 })
      return { s: bar.trade.stop, o: bar.trade.open ? bar.trade.open.stop : null } } })`, { bars: BARS })
    expect(col(trail, 's')).toEqual(col(trail, 'o'))         // it follows the engine's own trailing stop
    expect(col(trail, 's')[8]).toBe(103)                     // 106 - 3
    const own = runScript(Q, `indicator({ outputs: { s: { type: 'value' } }, compute(bar) {
      bar.trade.stop = 42; return { s: bar.trade.stop } } })`, { bars: BARS })
    expect(col(own, 's').every((v) => v === 42)).toBe(true)
    const next = runScript(Q, SRC, { bars: BARS })           // a script's own value does not outlive its run
    expect(col(next, 'stop')[1]).toBe(95)
  })
  it('the writer is told with bar.trade, as a sentence and no new table row', () => {
    const g = TABLE.gated['trade.stop']
    expect(g.guide).toBe(true)
    expect(g.say).toContain('bar.trade.stop')
    expect(g.say).toContain("type: 'step'")
    expect(TABLE.tools.concat(TABLE.bar, TABLE.ta).some((row) => row[0].startsWith('trade.stop'))).toBe(false)
  })
})
