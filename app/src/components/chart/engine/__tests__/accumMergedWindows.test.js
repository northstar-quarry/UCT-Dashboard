// ⭐⭐ (2026-12-12, canary session_seasonal-006) a running value's windows are run by MERGING: bit for bit the naive walk's
// values, at a cost that grows with the bars and not with bars × window, so a saved indicator that drew on the first bars
// is not refused when full-depth bars arrive. The oracle is the definition itself, written out here: for every bar, seed
// `warmup` bars back and step forward. Synthetic 5-minute-like bars.
import { describe, expect, it } from 'vitest'
import { interpret, MAX_COUPLED_RECURRENCE_STEPS, MAX_RECURRENCE_STEPS, switchedVarSeed } from '../ast/interpret.js'
import { DEFAULT_BUDGET } from '../ast/budget.js'
import { hostLaneRunsOffThread } from '../hostLaneAsync.js'
import { MAIN_THREAD_RECURRENCE_STEPS } from '../hostLaneCost.js'
import { fullBarsFor } from '../../../../utils/barsBackfill.js'

const mk = (n) => Array.from({ length: n }, (_, i) => {
  const c = 100 + 8 * Math.sin(i / 19) + 3 * Math.sin(i / 5.3) + ((i * 7919) % 13) / 17
  return { t: 1_700_000_000 + i * 300, o: i % 78 === 11 ? 1000 : i % 5 ? c - 0.2 : c + 0.3, h: c + 0.4 + (i % 3) * 0.1, l: c - 0.5, c, v: 1000 + (i * 104729) % 977 }
})
const S = (name) => ({ type: 'series', name })
const N = (value) => ({ type: 'num', value })
const op = (name, ...args) => ({ type: 'op', name, args })
const call = (name, ...args) => ({ type: 'call', name, args })
const self = S('self')
const lag = (k) => ({ type: 'offset', value: k, args: [self] })
const EVENT = op('>', S('close'), N(109))          // a run of bars every ~120
const FIRST = op('>', S('open'), N(500))          // once every 78 bars (`mk`), like a session's first 5-minute bar
const TRADES = op('>=', S('low'), N(90))
/** name: [seed, update, the same update by hand (bar, self, history)] */
const SHAPES = {
  'a total that resets on an event': [N(0), op('?:', EVENT, S('volume'), op('+', self, S('volume'))), (b, s) => (b.c > 109 ? b.v : s + b.v)],
  'a high that resets on an event': [S('high'), op('?:', EVENT, S('high'), call('max', self, S('high'))), (b, s) => (b.c > 109 ? b.h : Math.max(s, b.h))],
  'a plain high': [S('high'), call('max', self, S('high')), (b, s) => Math.max(s, b.h)],
  'a count of up bars': [N(0), op('?:', op('>', S('close'), S('open')), op('+', self, N(1)), N(0)), (b, s) => (b.c > b.o ? s + 1 : 0)],
  'a ratcheting stop': [op('-', S('close'), N(2)), op('?:', op('<', S('close'), self), op('-', S('close'), N(2)), call('max', self, op('-', S('close'), N(2)))), (b, s) => (b.c < s ? b.c - 2 : Math.max(s, b.c - 2))],
  'an average': [S('close'), op('+', self, op('*', N(0.1), op('-', S('close'), self))), (b, s) => s + 0.1 * (b.c - s)],
  'a total that never resets': [N(0), op('+', self, S('volume')), (b, s) => s + b.v],
  // a session's own: starts again on its first bar, adds while it trades, holds outside it (a daily restart, ~78 bars apart)
  'a session total (two branches)': [N(0), op('?:', FIRST, S('volume'), op('?:', TRADES, op('+', self, S('volume')), self)), (b, s) => (b.o > 500 ? b.v : b.l >= 90 ? s + b.v : s)],
  // `if first: v := 0` then `if trading: v += volume`: it starts again and adds in ONE step
  'a total that starts again inside its own sum': [N(0), op('?:', TRADES, op('+', op('?:', FIRST, N(0), self), S('volume')), op('?:', FIRST, N(0), self)), (b, s) => { const r = b.o > 500 ? 0 : s; return b.l >= 90 ? r + b.v : r }],
  'a restart from nothing known': [S('high'), op('?:', FIRST, op('/', N(0), N(0)), op('?:', TRADES, call('max', self, S('high')), N(1))), (b, s) => (b.o > 500 ? NaN : b.l < 90 ? 1 : Math.max(s, b.h))],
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

describe('a value that starts again inside its window costs one step a bar', () => {
  const W = 250
  it.each(['a session total (two branches)', 'a restart from nothing known', 'a total that starts again inside its own sum'])('%s: 30,000 bars, 250 back, about one step a bar, and the naive values', (name) => {
    const bars = mk(30000)
    const { col, walked } = run(SHAPES[name], bars, W)
    expect(walked).toBeLessThan(30000 * 1.1)
    const want = naive(SHAPES[name], bars.slice(0, 1500), W)
    expect(col.slice(0, 1500).findIndex((v, i) => !Object.is(v, want[i]))).toBe(-1)
  })
  it('a restart just outside the window is not used, just inside it is', () => {
    // one restart, on bar 89 (11 + 78); W 60: the window of bar i walks bars i-59..i
    const bars = mk(160).map((b, i) => ({ ...b, o: i === 89 ? 1000 : 1 }))
    const shape = SHAPES['a session total (two branches)']
    const want = naive(shape, bars, 60)
    const { col } = run(shape, bars, 60)
    for (const i of [88, 89, 90, 147, 148, 149, 150, 159]) expect(Object.is(col[i], want[i]), `bar ${i}`).toBe(true)
    expect(want[149], 'CONTROL: the two bars differ in what they count').not.toBe(want[148] + bars[149].v)
  })
  it('two values that start again together (`accum2`), bit for bit, at one step a bar', () => {
    // price x volume and volume since the session's first bar: a session VWAP's two sums
    const pv = op('*', S('close'), S('volume'))
    const [a, b] = [S('state1'), S('state2')]
    const upd = (st, x) => op('?:', FIRST, x, op('?:', TRADES, op('+', st, x), st))
    const tree = (k) => call('accum2', N(k), N(W), N(0), N(0), upd(a, pv), upd(b, S('volume')))
    const bars = mk(3000)
    for (const [k, x] of [[1, (q) => q.c * q.v], [2, (q) => q.v]]) {
      const sink = []
      const col = Array.from(interpret(tree(k), bars, {}, undefined, undefined, { tf: '5', stepSink: sink }))
      const want = naive([N(0), null, (q, s) => (q.o > 500 ? x(q) : q.l < 90 ? s : s + x(q))], bars, W)
      expect(col.findIndex((v, i) => !Object.is(v, want[i])), `output ${k}`).toBe(-1)
      expect(sink[0].steps).toBeLessThan(3000 * 2 * 1.1)
    }
  })
  it('⛔ …nor where each starts again on a bar of its own', () => {
    const [a, b] = [S('state1'), S('state2')]
    const tree = call('accum2', N(1), N(50), N(0), N(1), op('?:', FIRST, N(0), op('+', a, b)), op('?:', EVENT, N(0), op('+', b, N(1))))
    const bars = mk(400)
    const col = Array.from(interpret(tree, bars, {}, undefined, undefined, { tf: '5' }))
    const want = bars.map((_, i) => { if (i < 50) return NaN; let x = 0; let y = 1; for (let j = i - 49; j <= i; j++) [x, y] = [bars[j].o > 500 ? 0 : x + y, bars[j].c > 109 ? 0 : y + 1]; return x })
    expect(col.findIndex((v, i) => !Object.is(v, want[i]))).toBe(-1)
  })
  it('⛔ only where ALL the coupled values start again: one that carries on is still walked', () => {
    const [a, b] = [S('state1'), S('state2')]
    const tree = call('accum2', N(1), N(50), N(0), N(1), op('?:', FIRST, b, op('+', a, N(1))), op('+', b, N(1)))
    const bars = mk(400)
    const col = Array.from(interpret(tree, bars, {}, undefined, undefined, { tf: '5' }))
    const want = bars.map((_, i) => { if (i < 50) return NaN; let x = 0; let y = 1; for (let j = i - 49; j <= i; j++) [x, y] = [bars[j].o > 500 ? y : x + 1, y + 1]; return x })
    expect(col.findIndex((v, i) => !Object.is(v, want[i]))).toBe(-1)
  })
})

// A Pine `var` whose first value lies before the bars this chart holds (`switchedVarSeed`): a bar is drawn only where the window
// says the same number whatever the value was before it, and it is drawn wherever a restart inside the window settles it.
describe('a value with an unknown start is drawn exactly where its window settles it', () => {
  const W = 60
  const HOLED = mk(1500).map((b, i) => (i % 211 === 100 ? { ...b, c: NaN, h: NaN, l: NaN, v: NaN } : b))
  const cases = {
    'a session total': ['a session total (two branches)', 'always'],
    'a total that starts again inside its own sum': ['a total that starts again inside its own sum', 'always'],
    'a high that resets on an event': ['a high that resets on an event', 'always'],
    // (`nz`, as a stop is written: without it a first `na` would stay)
    'a ratcheting stop (its test reads the value)': [[N(0), (() => {
      const stop = op('-', S('close'), N(2))
      const was = call('nz', self, stop)
      return op('?:', op('<', S('close'), was), stop, call('max', was, stop))
    })(), (b, s) => (Number.isNaN(b.c) ? s : b.c < s ? b.c - 2 : Math.max(s, b.c - 2))], 'some'],
    // its test reads the value AND it starts again each session
    'a capped session high': [[N(0), op('?:', FIRST, S('high'), op('?:', op('>', S('high'), self), S('high'), self)), (b, s) => (b.o > 500 ? b.h : b.h > s ? b.h : s)], 'always'],
  }
  const START = [-1e7, -50, 0, 99, 104, 108, 1e7]
  for (const [name, [shape, how]] of Object.entries(cases)) {
    const [, update, step] = typeof shape === 'string' ? SHAPES[shape] : shape
    const tree = call('accum', switchedVarSeed(N(0)), update, N(W))
    const col = (bars) => Array.from(interpret(tree, bars, {}, undefined, undefined, { tf: '5' }))
    it(`${name}: every bar drawn is the window's value from any start`, () => {
      const got = col(HOLED)
      const drawn = got.filter((v) => !Number.isNaN(v)).length
      expect(drawn).toBeGreaterThan(how === 'always' ? 300 : 50)
      for (let i = W; i < HOLED.length; i += 1) {
        if (Number.isNaN(got[i])) continue
        for (const s0 of START) {
          let s = s0
          for (let j = i - W + 1; j <= i; j += 1) s = step(HOLED[j], s, [s, s, s])
          expect(Object.is(s, got[i]), `bar ${i} from ${s0}: ${s} vs ${got[i]}`).toBe(true)
        }
      }
    })
    if (how === 'always') {
      it(`${name}: a bar with a restart inside its window is drawn, and one without is not`, () => {
        const bars = mk(700)
        const got = col(bars)
        const starts = bars.map((b) => (name === 'a high that resets on an event' ? b.c > 109 : b.o > 500))
        let outside = 0
        for (let i = 0; i < bars.length; i += 1) {
          const settled = starts.slice(Math.max(0, i - W + 1), i + 1).some(Boolean)
          if (settled) expect(Number.isFinite(got[i]), `bar ${i}`).toBe(true)
          else { outside += 1; if (name !== 'a capped session high') expect(got[i], `bar ${i}`).toBeNaN() }
        }
        expect(outside, 'CONTROL: some windows hold no restart').toBeGreaterThan(50)
      })
    }
  }
  it('the same windows asked twice over other numbers are run again, not answered from the first', () => {
    const tree = call('accum', switchedVarSeed(N(0)), op('?:', FIRST, op('+', S('volume'), S('k')), op('+', self, S('volume'))), N(W))
    const bars = mk(400)
    const switchedKept = new Map()                               // one store for the three, as one pass has
    const at = (k) => Array.from(interpret(tree, bars, { k }, undefined, undefined, { tf: '5', switchedKept }))
    const [a, b, again] = [at(1), at(1001), at(1)]
    const i = a.findIndex((v) => Number.isFinite(v))
    expect(b[i] - a[i]).toBe(1000)
    expect(again.every((v, j) => Object.is(v, a[j]))).toBe(true)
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
  it('coupled values keep the old ceiling: a step of theirs costs ten times as much', () => {
    expect(MAX_COUPLED_RECURRENCE_STEPS).toBe(MAIN_THREAD_RECURRENCE_STEPS)
    const [a, b] = [S('state1'), S('state2')]
    const two = (W) => call('accum2', N(1), N(W), N(0), N(0), op('+', op('*', a, N(0.97)), b), op('+', op('*', b, N(0.97)), S('close')))
    const bars = mk(10000)                                        // 2 × 10,000 × 700 steps: past 12,000,000, far under the new one
    expect(() => interpret(two(700), bars, {}, undefined, undefined, { tf: '5' })).toThrow(/the ceiling is 12000000/)
    expect(Number.isFinite(interpret(two(60), bars, {}, undefined, undefined, { tf: '5' })[9999]), 'CONTROL: a shorter one draws').toBe(true)
  })
  it('⛔ still a bound: one bar deeper is refused by name, before it has cost anything', () => {
    const sink = []
    const shape = SHAPES['a total that never resets']
    expect(() => interpret(call('accum', shape[0], shape[1], N(DEPTH)), mk(DEEPEST + 1), {}, undefined, undefined, { tf: '5', stepSink: sink }))
      .toThrow(/30720960 steps and the ceiling is 30720000/)
    expect(sink[0].walked).toBeLessThan(130 * DEPTH)
  })
})
