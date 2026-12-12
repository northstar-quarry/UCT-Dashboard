// ⭐⭐ (2026-12-12, canary session_seasonal-006) a running value's windows are run by MERGING: bit for bit the naive walk's
// values, at a cost that grows with the bars and not with bars × window, so a saved indicator that drew on the first bars
// is not refused when full-depth bars arrive. The oracle is the definition itself, written out here: for every bar, seed
// `warmup` bars back and step forward. Synthetic 5-minute-like bars.
import { describe, expect, it } from 'vitest'
import { interpret, MAX_RECURRENCE_STEPS } from '../ast/interpret.js'
import { DEFAULT_BUDGET } from '../ast/budget.js'
import { hostLaneRunsOffThread } from '../hostLaneAsync.js'
import { MAIN_THREAD_RECURRENCE_STEPS } from '../hostLaneCost.js'
import { fullBarsFor } from '../../../../utils/barsBackfill.js'

const mk = (n) => Array.from({ length: n }, (_, i) => {
  const c = 100 + 8 * Math.sin(i / 19) + 3 * Math.sin(i / 5.3) + ((i * 7919) % 13) / 17
  return { t: 1_700_000_000 + i * 300, o: i % 5 ? c - 0.2 : c + 0.3, h: c + 0.4 + (i % 3) * 0.1, l: c - 0.5, c, v: 1000 + (i * 104729) % 977 }
})
const S = (name) => ({ type: 'series', name })
const N = (value) => ({ type: 'num', value })
const op = (name, ...args) => ({ type: 'op', name, args })
const call = (name, ...args) => ({ type: 'call', name, args })
const self = S('self')
const lag = (k) => ({ type: 'offset', value: k, args: [self] })
const EVENT = op('>', S('close'), N(109))          // a run of bars every ~120
/** name: [seed, update, the same update by hand (bar, self, history)] */
const SHAPES = {
  'a total that resets on an event': [N(0), op('?:', EVENT, S('volume'), op('+', self, S('volume'))), (b, s) => (b.c > 109 ? b.v : s + b.v)],
  'a high that resets on an event': [S('high'), op('?:', EVENT, S('high'), call('max', self, S('high'))), (b, s) => (b.c > 109 ? b.h : Math.max(s, b.h))],
  'a plain high': [S('high'), call('max', self, S('high')), (b, s) => Math.max(s, b.h)],
  'a count of up bars': [N(0), op('?:', op('>', S('close'), S('open')), op('+', self, N(1)), N(0)), (b, s) => (b.c > b.o ? s + 1 : 0)],
  'a ratcheting stop': [op('-', S('close'), N(2)), op('?:', op('<', S('close'), self), op('-', S('close'), N(2)), call('max', self, op('-', S('close'), N(2)))), (b, s) => (b.c < s ? b.c - 2 : Math.max(s, b.c - 2))],
  'an average': [S('close'), op('+', self, op('*', N(0.1), op('-', S('close'), self))), (b, s) => s + 0.1 * (b.c - s)],
  'a total that never resets': [N(0), op('+', self, S('volume')), (b, s) => s + b.v],
  'a value that reads two bars back': [S('close'), op('?:', EVENT, S('close'), op('/', op('+', self, lag(1)), N(2))), (b, s, h) => (b.c > 109 ? b.c : (s + h[1]) / 2)],
}
const seedOf = (tree, b) => (tree.type === 'num' ? tree.value : tree.type === 'series' ? { high: b.h, close: b.c }[tree.name] : b.c - 2)
function naive([seed, , step], bars, W) {
  return bars.map((_, i) => {
    if (i < W) return NaN
    const first = seedOf(seed, bars[i - W])
    let h = [first, first, first]
    for (let j = i - W + 1; j <= i; j += 1) h = [step(bars[j], h[0], h), h[0], h[1]]
    return h[0]
  })
}
const run = (shape, bars, W) => {
  const sink = []
  const col = Array.from(interpret(call('accum', shape[0], shape[1], N(W)), bars, {}, undefined, undefined, { tf: '5', stepSink: sink }))
  return { col, walked: sink[0].walked }
}

describe('the merged windows are the naive ones, bit for bit', () => {
  for (const [name, shape] of Object.entries(SHAPES)) {
    it.each([1, 7, 120, 300])(`${name}, %i bars back`, (W) => {
      const bars = mk(900)
      const want = naive(shape, bars, W)
      const { col } = run(shape, bars, W)
      const bad = col.findIndex((v, i) => !Object.is(v, want[i]))
      expect(bad, `bar ${bad}: ${col[bad]} vs ${want[bad]}`).toBe(-1)
    })
  }
  it.each([5, 60])('two windows that agree on this bar but not on the one before are not merged, %i bars back', (W) => {
    // the value is the one TWO bars back (1 on an event), from a seed of 0 or 1: windows seeded 0 and 1 agree on every
    // other bar and never on two in a row
    const bars = mk(600).map((b, i) => ({ ...b, v: i % 41 === 0 ? 5 : 1, c: i % 2 ? 1 : 0 }))
    const shape = [S('close'), op('?:', op('>', S('volume'), N(3)), N(1), lag(1)), (b, s, h) => (b.v > 3 ? 1 : h[1])]
    const want = naive(shape, bars, W)
    expect(new Set(want.slice(W)).size, 'CONTROL: both values occur').toBe(2)
    const { col } = run(shape, bars, W)
    expect(col.findIndex((v, i) => !Object.is(v, want[i]))).toBe(-1)
  })
  it('a total on an unknown event, or of an unknown amount, is unknown from there, as each step would answer', () => {
    const bars = mk(500).map((b, i) => ({ ...b, h: i === 260 ? NaN : b.h, v: i === 330 ? NaN : b.v }))
    // (the event is unknown on bar 260: `crossOver`-free, read straight off `high`)
    const shape = [N(0), op('?:', op('-', S('high'), S('high')), S('volume'), op('+', self, S('volume')))]
    const want = bars.map((_, i) => {
      if (i < 40) return NaN
      let s = 0
      for (let j = i - 39; j <= i; j += 1) s = Number.isNaN(bars[j].h) ? NaN : s + bars[j].v
      return s
    })
    const { col } = run(shape, bars, 40)
    expect(col.findIndex((v, i) => !Object.is(v, want[i]))).toBe(-1)
    expect(Number.isNaN(col[260]) && Number.isNaN(col[335]) && Number.isFinite(col[499])).toBe(true)
  })
  it('with holes in the bars', () => {
    const bars = mk(700).map((b, i) => (i % 97 === 0 ? { ...b, h: NaN, v: NaN } : b))
    for (const name of ['a high that resets on an event', 'a plain high', 'a total that resets on an event']) {
      const a = run(SHAPES[name], bars, 150).col
      // the same bars cut short: a value never depends on the bars after it, nor on which window was walked before it
      const b = run(SHAPES[name], bars.slice(0, 500), 150).col
      expect(b.every((v, i) => Object.is(v, a[i])), name).toBe(true)
    }
  })
})

describe('more history never refuses a running value', () => {
  const DEEPEST = Math.max(...['1', '5', '15', '30', '60', 'D', 'W', 'M'].map((tf) => fullBarsFor(tf)))
  const DEPTH = DEFAULT_BUDGET.maxLookback
  const walk = (shape, bars, W) => run(shape, bars, W).walked
  it('the ceiling is the deepest chart at the longest warm-up, so no chart can pass it', () => {
    expect(MAX_RECURRENCE_STEPS).toBe(DEEPEST * DEPTH)
  })
  it('a total that resets once a YEAR, 900 bars back, draws on 30,000 five-minute bars (session_seasonal-006, refused before)', () => {
    const YEAR = op('!=', S('year'), { type: 'offset', value: 1, args: [S('year')] })
    const pct = op('*', op('-', op('/', S('close'), S('open')), N(1)), N(100))
    const sink = []
    const col = Array.from(interpret(call('accum', pct, op('?:', YEAR, pct, op('+', self, pct)), N(900)), mk(30000), {}, undefined, undefined, { tf: '5', stepSink: sink }))
    expect(Number.isFinite(col[29999])).toBe(true)
    expect(sink[0].exceeded).toBe(false)
  })
  it.each(['a total that resets on an event', 'a high that resets on an event', 'a count of up bars', 'a ratcheting stop'])(
    '%s: the cost grows with the bars, not with bars × window', (name) => {
      expect(walk(SHAPES[name], mk(30000), 900)).toBeLessThan(30000 * 160)
    })
  it('whatever the page could not compute before is the worker\'s, never the page\'s', () => {
    const doc = (W) => ({ id: 'u_w', compute: { kind: 'ast', fn: 'x', trees: { a: call('accum', N(0), op('+', self, S('volume')), N(W)) } } })
    const past = Math.floor(MAIN_THREAD_RECURRENCE_STEPS / DEEPEST) + 1     // the shortest warm-up the old ceiling refused on the deepest chart
    for (const W of [past, 600, DEPTH]) expect(hostLaneRunsOffThread(doc(W), DEEPEST), `${W} bars back`).toBe(true)
    expect(hostLaneRunsOffThread(doc(past - 1), DEEPEST), 'CONTROL: a shorter one is still this tab\'s to measure').toBe(false)
  })
  it('a value whose windows merge is priced by what it walks, so it draws past that depth too', () => {
    const { col } = run(SHAPES['a high that resets on an event'], mk(DEEPEST + 500), DEPTH)
    expect(Number.isFinite(col[DEEPEST + 499])).toBe(true)
  })
  it('⛔ still a bound: one bar deeper is refused by name, before it has cost anything', () => {
    const sink = []
    const shape = SHAPES['a total that never resets']
    expect(() => interpret(call('accum', shape[0], shape[1], N(DEPTH)), mk(DEEPEST + 1), {}, undefined, undefined, { tf: '5', stepSink: sink }))
      .toThrow(/30720960 steps and the ceiling is 30720000/)
    expect(sink[0].walked).toBeLessThan(130 * DEPTH)
  })
})
