// app/src/components/chart/engine/ast/varHeldFromReset.test.js
//
// ⭐⭐⭐ (engine 131, coordinator ruling 2026-12-22) A `var` WHOSE LAST RESET LIES ON THE LOADED CHART IS KNOWN, however far back
// that is. The proof is the reset itself: from it on, nothing carried from before it reaches the value. A write that keeps
// part of the old value (`x := x + 1`, `math.max(x, high)`) is not one, and what the reset wrote, and every event since,
// must itself be settled on these bars.
//
// ⛔ THE TRUTH IS THE SAME SCRIPT FROM THE LISTING: the series is run whole as the symbol's history and cut to its last
// bars as a chart that starts later. A served bar equals the truth or this file is red; `known` says the newest bar IS served.
// The fixture is this lane's answer, which `tests/test_ast_var_held_from_reset.py` holds the server lane to.
import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { translatePine } from './pine.js'
import { firstBarTimeFloor, interpret } from './interpret.js'

const FIXTURE = '../tests/fixtures/ast/var_held_from_reset_parity.json'
const WRITE = process.env.VAR_HELD_PARITY_WRITE === '1'
const N = 900
const CUTS = [800, 450]
/** Closes that wander around 100. Four rare events, each its own field of the bar: a jump up (`close > open * 1.1`) on bars
 *  60, 250 and 520, and a volume spike (`volume > 5000`) on bars 400 and 610. */
const BARS = Array.from({ length: N }, (_, i) => {
  const o = 100 + 9 * Math.sin(i / 23) + 3 * Math.sin(i / 5)
  const c = [60, 250, 520].includes(i) ? o * 1.2 : o + 1.5 * Math.cos(i * 1.7)
  const d = new Date(Date.UTC(2020, 0, 6))
  d.setUTCDate(d.getUTCDate() + i)
  return { t: d.toISOString().slice(0, 10), o, h: Math.max(o, c) + 1, l: Math.min(o, c) - 1, c, v: [400, 610].includes(i) ? 9000 : 1000 + (i % 7) }
})
const J = 'j = close > open * 1.1'
const V = 's = volume > 5000'
const num = (value) => ({ type: 'num', value })
const op = (name, ...args) => ({ type: 'op', name, args })
const CLOSE = { type: 'series', name: 'close' }
/** name → [lines of Pine, is the newest bar known on each cut, the update a jump makes (where the tree is written here),
 *  ⛔ how many bars the 250-bar window ITSELF serves wrong on each cut: it did before this rule too, all of them from its own
 *  bar 250 on, and a number here that falls is an improvement to write down, one that grows is this rule's fault] */
const CASES = {
  // the last jump is bar 520: loaded on both cuts, 379 bars before the newest
  'a price a jump sets': [[J, 'var float x = close', 'if j', '    x := close', 'plot(x)'], [true, true]],
  'the same, begun at na': [[J, 'var float x = na', 'if j', '    x := close', 'plot(x)'], [true, true]],
  'bars since a jump, counted': [[J, 'var int x = 0', 'x := j ? 0 : x + 1', 'plot(x)'], [true, true]],
  'volume since a jump': [[J, 'var float x = 0.0', 'x := j ? volume : x + volume', 'plot(x)'], [true, true]],
  'the high since a jump': [[J, 'var float x = high', 'x := j ? high : math.max(x, high)', 'plot(x)'], [true, true]],
  'a latch a jump turns on and nothing turns off': [[J, 'var bool x = false', 'if j', '    x := true', 'plot(x ? 1 : 0)'], [true, true]],
  // ⛔ no reset: each keeps part of what it held
  // (the translator hands these to the bar-by-bar run, so the update is written into a tree here)
  '⛔ a count of jumps': [[J, 'plot(j ? 1 : 0)'], [false, false], (self) => op('+', self, num(1))],
  '⛔ a level a jump only raises': [[J, 'plot(j ? 1 : 0)'], [false, false], (self) => ({ type: 'call', name: 'max', args: [self, CLOSE] }), [250, 70]],
  '⛔ half of the old value': [[J, 'plot(j ? 1 : 0)'], [false, false], (self) => op('+', op('/', self, num(2)), CLOSE)],
  // what the reset wrote is itself held: known only where THAT one's reset is loaded and came first (spike 610, jump 520)
  'a spike copies the price a jump set': [[J, V, 'var float a = close', 'if j', '    a := close', 'var float x = na', 'if s', '    x := a', 'plot(x)'], [true, true]],
  '⛔ a jump copies a value nothing here set': [[J, 'var float a = close', 'var float x = na', 'if j', '    x := a', 'plot(x)'], [false, false]],
  // ⛔ the reset reads further back than the chart holds: 500 bars before bar 520, and a 480-bar average
  '⛔ a jump copies the close of 480 bars before': [[J, 'var float x = na', 'if j', '    x := close[480]', 'plot(x)'], [false, false]],
  // ⛔ a LATER event this chart cannot rule out: the average is unknown on its first bars, where the test could be true
  'a jump, or a close under a 200-bar average by 8%': [[J, 'e = j or close < ta.sma(close, 200) * 0.92', 'var float x = na', 'if e', '    x := close', 'plot(x)'], [true, true]],
  '⛔ set on barstate.isfirst': [['var float x = na', 'if barstate.isfirst', '    x := close', 'plot(x)'], [false, false]],
  '⛔ a jump copies the bar number': [[J, 'var int x = 0', 'if j', '    x := bar_index', 'plot(x)'], [false, false]],
  // `false and ?` is false: the average has no value on its first 199 bars, and no answer is needed there
  'a jump, or an impossible fall under a 200-bar average': [[J, 'var float x = 0.0', 'if j', '    x := close',
    'if close < open * 0.5 and close < ta.sma(close, 200)', '    x := 0.0', 'plot(x)'], [true, false]],
  // `price != last` in the test: after the event the value is the price either way
  'a jump sets it unless it is already that': [[J, 'var float x = 0.0', 'if j and close != x', '    x := close', 'plot(x)'], [true, true]],
  // ⛔ the event writes one thing and asks about another: after it the value may still be the old one
  '⛔ a jump sets it unless it is something else': [[J, 'var float x = 0.0', 'if j and open != x', '    x := close', 'plot(x)'], [false, false]],
  // ⛔ a smoothed average is not settled 70 bars after it began: 0.03% off, and held
  'a jump copies a 20-bar smoothed average': [[J, 'var float x = na', 'if j', '    x := ta.ema(close, 20)', 'plot(x)'], [true, false], null, [150, 70]],
  // a test that reads the state: a stop that a jump sets and a fall clears
  'a stop a jump sets and a fall clears': [[J, V, 'var float x = na', 'x := j ? low : s ? 0 : x > 0 and close < x * 0.8 ? 0 : x', 'plot(x)'], [true, true]],
  // ⭐ the later of a bar's time and the first bar's
  'the later of 300 bars ago and the first bar': [['var int t0 = time', 'plot(math.max(time[300], t0) / 86400000)'], [true, true]],
  'the same, the first bar written by isfirst': [['var int t0 = time', 'if barstate.isfirst', '    t0 := time', 'plot(math.max(t0, time[300]) / 86400000)'], [true, true]],
  '⛔ the later of 700 bars ago and the first bar': [['var int t0 = time', 'plot(math.max(time[700], t0) / 86400000)'], [true, false]],
  '⛔ the EARLIER of the two is the first bar': [['var int t0 = time', 'plot(math.min(time[300], t0) / 86400000)'], [false, false]],
}
const treeOf = (lines, update) => {
  if (update) {
    const test = treeOf(lines)
    const self = { type: 'series', name: 'self' }
    return { type: 'call', name: 'accum', args: [num(1), op('?:', test, update(self), self), num(250)] }
  }
  const t = translatePine(`//@version=6\nindicator("p", max_bars_back = 800)\n${lines.join('\n')}\n`, { strict: true })
  if (!t.ok) throw new Error(`${lines.join(' | ')}: ${t.refusal && t.refusal.message}`)
  return t.outputs[t.selected >= 0 ? t.selected : 0].ast
}
const OFF = { tf: 'D', barIndexAbsolute: true, varOriginAbsolute: true }
const run = (ast, bars, opts) => {
  const sink = new Map()
  const col = Array.from(interpret(ast, bars, {}, undefined, undefined, { ...opts, chartClockSink: sink })).map((x) => (Number.isFinite(x) ? x : null))
  return { col, codes: [...sink.keys()].sort() }
}

if (WRITE) {
  writeFileSync(FIXTURE, `${JSON.stringify({
    _: 'Engine 131: a `var` whose last reset is on the loaded bars. Written by app/src/components/chart/engine/ast/varHeldFromReset.test.js '
      + '(VAR_HELD_PARITY_WRITE=1), read by it and by tests/test_ast_var_held_from_reset.py. `runs[cut]` is the JS lane\'s answer over the last `cut` bars.',
    bars: BARS, opts: OFF,
    cases: Object.entries(CASES).map(([name, [pine, , update]]) => {
      const ast = treeOf(pine, update)
      return { name, pine, ast, runs: Object.fromEntries(CUTS.map((cut) => { const r = run(ast, BARS.slice(-cut), OFF); return [cut, { expected: r.col, codes: r.codes }] })) }
    }),
  })}\n`)
}
const PARITY = JSON.parse(readFileSync(FIXTURE, 'utf8'))

describe('a `var` whose last reset lies on the loaded chart is known, and nothing else is', () => {
  it.each(Object.entries(CASES))('%s', (name, [pine, known, update, already = [0, 0]]) => {
    const ast = treeOf(pine, update)
    const truth = run(ast, BARS, { ...OFF, historyFromListing: true }).col
    expect(truth[N - 1], 'the truth itself has a value').not.toBe(null)
    CUTS.forEach((cut, k) => {
      const got = run(ast, BARS.slice(-cut), OFF)
      const wrong = []
      got.col.forEach((v, i) => { const t = truth[N - cut + i]; if (v !== null && (t === null || Math.abs(v - t) > 1e-9 * Math.max(1, Math.abs(t)))) wrong.push([i, v, t]) })
      expect(wrong.length, `${cut} bars: served wrong ${JSON.stringify(wrong.slice(0, 3))}`).toBe(already[k])
      expect(wrong.every(([i]) => i >= 250)).toBe(true)
      expect(got.col[cut - 1] !== null, `${cut} bars: is the newest bar served?`).toBe(known[k])
      if (!known[k]) expect(got.codes.length, `${cut} bars: blank and nothing said`).toBeGreaterThan(0)
    })
  })

  it('CONTROL: the ruler can fail. A 250-bar window alone serves wrong bars for the same scripts', () => {
    const ast = treeOf(CASES['a price a jump sets'][0])
    const truth = run(ast, BARS, { ...OFF, historyFromListing: true }).col
    const bare = run(ast, BARS.slice(-800), { tf: 'D' }).col
    expect(bare.filter((v, i) => v !== null && Math.abs(v - truth[N - 800 + i]) > 1e-9).length).toBeGreaterThan(100)
  })

  it('CONTROL: a formula\'s own accum is its 250-bar window still, whatever was reset before it', () => {
    const ast = treeOf(CASES['a price a jump sets'][0])
    const col = run(ast, BARS.slice(-800), { tf: 'D' }).col
    expect(col[799]).not.toBeCloseTo(BARS[520].c, 6)
    expect(col.slice(0, 250).every((v) => v === null)).toBe(true)
  })

  it('only `max` with the first bar\'s time is the floor: no `min`, no third argument, no other `var`', () => {
    const find = (ast) => { const s = [ast]; while (s.length) { const n = s.pop(); if (firstBarTimeFloor(n)) return true; if (n && Array.isArray(n.args)) s.push(...n.args) } return false }
    expect(find(treeOf(CASES['the later of 300 bars ago and the first bar'][0]))).toBe(true)
    expect(find(treeOf(CASES['⛔ the EARLIER of the two is the first bar'][0]))).toBe(false)
    expect(find(treeOf(['var float c0 = close', 'plot(math.max(close[3], c0))']))).toBe(false)
    expect(find(treeOf(['var int t0 = time', 'if close > open', '    t0 := time', 'plot(math.max(time[3], t0))']))).toBe(false)
  })

  it('the fixture the server lane is held to is this lane\'s answer today', () => {
    expect(PARITY.cases.map((c) => c.name)).toEqual(Object.keys(CASES))
    expect(PARITY.bars).toEqual(BARS)
    for (const c of PARITY.cases) {
      expect(c.ast, c.name).toEqual(treeOf(CASES[c.name][0], CASES[c.name][2]))
      for (const cut of CUTS) {
        const r = run(c.ast, BARS.slice(-cut), OFF)
        expect({ expected: r.col, codes: r.codes }, `${c.name}, ${cut} bars`).toEqual(c.runs[cut])
      }
    }
  })
})
