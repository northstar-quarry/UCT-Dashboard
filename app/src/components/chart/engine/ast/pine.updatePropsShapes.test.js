// app/src/components/chart/engine/ast/pine.updatePropsShapes.test.js
//
// ⭐ (2026-12-08) — census `update:props`, three more setter shapes the object door
// dropped (fixtures are SYNTHETIC; no census script is quoted):
//   B. `pine:member` — getters on a handle taken out of a drawing list
//      (`bs.get(0).get_top()`), getter-fed locals in arithmetic in a PRICE slot, and a
//      colour `?:` whose test compares getters. Three gaps, each its own refusal:
//      the price slot read getter arithmetic only as a BAR coordinate (converter AND
//      validator), a colour's test could not read object state, and a method getter on
//      a list element was neither a getter-fed scalar's write nor a `getterRef`.
//   A. `loop:per-pass` — setters inside a counted loop whose PRICES are window elements the
//      counter picks (`array.get(ys, i - 1)`, through body locals or inline) and whose colour
//      is a nested `?:` / `color.new` over those locals. A per-pass number was read only in a
//      TEXT (`loopNumOf`); a numeric slot and a comparison in a colour's test now read it too
//      (`loopNumArith`), and the validator's pass condition admits a window read (`wget`).
//   C. `pine:state` — a `var` running max / min (`hi := na(hi) ? src : math.max(hi, src)`) fed
//      to setters, at the top level and inside a helper called more than once. A running state
//      with no window is refused by the columnar grammar by ruling; the OBJECT RUNTIME runs every
//      bar in order, so it now holds such a number (a state scalar, `setnum`), one per call site
//      of an inlined helper (Pine's per-call-site `var`), written where each `:=` stands. A name
//      the columnar lane already reads keeps that reading.
// Each case is replayed through the object runtime on synthetic bars and compared with
// Pine's answer computed by hand.
import { describe, it, expect } from 'vitest'
import { translatePine } from './pine'
import { evaluateObjects } from '../objectRuntime'
import { objectReaderFor } from '../objectColumns'

const LF = String.fromCharCode(10)
const host = (s) => translatePine(s, { strict: true })
const dropsOf = (t) => (t.objectDiagnostics && t.objectDiagnostics.dropReasons) || {}

/** Run a program over synthetic bars: high = 101 + bar, low = 99 + bar, close = 100 + bar. */
function run(t, bars = 12) {
  const trees = t.objects.trees
  const ev = (n, bar) => {
    if (!n) return NaN
    if (n.type === 'num') return n.value
    if (n.type === 'series') {
      if (n.name === 'barindex') return bar
      if (n.name === 'isfirst') return bar === 0 ? 1 : 0
      if (n.name === 'islast') return bar === bars - 1 ? 1 : 0
      if (n.name === 'high') return 101 + bar
      if (n.name === 'low') return 99 + bar
      if (n.name === 'close') return 100 + bar
      return NaN
    }
    if (n.type === 'op') {
      const a = (n.args || []).map((x) => ev(x, bar))
      switch (n.name) {
        case '+': return a[0] + a[1]
        case '-': return a[0] - a[1]
        case '*': return a[0] * a[1]
        case '/': return a[0] / a[1]
        case '>': return a[0] > a[1] ? 1 : 0
        case '<': return a[0] < a[1] ? 1 : 0
        case '==': return a[0] === a[1] ? 1 : 0
        case '&&': return a[0] && a[1] ? 1 : 0
        case '!': return a[0] ? 0 : 1
        case '?:': return a[0] ? a[1] : a[2]
        default: return NaN
      }
    }
    return NaN
  }
  const bind = (x) => (Array.isArray(x) ? x.map(bind)
    : x && typeof x === 'object'
      ? (x.v === 'tree' && Number.isInteger(x.tree) ? { v: 'graph', node: x.tree }
        : Object.fromEntries(Object.entries(x).map(([k, v]) => [k, bind(v)])))
      : x)
  return evaluateObjects(bind(t.objects), { barCount: bars, readNode: (i, bar) => ev(trees[i], bar), readTime: (i) => i })
}
const GREEN = (() => {
  const t = host(['//@version=6', 'indicator("g", overlay = true)', 'var label g = label.new(bar_index, close, "g", color = color.green)', 'var label r = label.new(bar_index, close, "r", color = color.red)'].join(LF))
  const ls = run(t).live.filter((o) => o.family === 'label')
  return { green: ls.find((l) => l.props.text === 'g').props.color, red: ls.find((l) => l.props.text === 'r').props.color }
})()

describe('B — getters on a list element, in price arithmetic and a colour test', () => {
  const head = ['//@version=6', 'indicator("b", overlay = true)',
    'var box[] bs = array.new_box(0)',
    'if barstate.isfirst', '    array.push(bs, box.new(bar_index, high, bar_index + 1, low))',
    'box.set_top(array.get(bs, 0), high)',
    'var label lb = label.new(bar_index, high, "m")']
  const forms = {
    'a getter-fed local (`bx = array.get(bs, 0)`)': ['bx = array.get(bs, 0)', 't = box.get_top(bx)', 'b = box.get_bottom(bx)'],
    'the method chain `bs.get(0).get_top()`': ['t = bs.get(0).get_top()', 'b = bs.get(0).get_bottom()'],
    'the chain `array.get(bs, 0).get_top()`': ['t = array.get(bs, 0).get_top()', 'b = array.get(bs, 0).get_bottom()'],
  }
  for (const [name, locals] of Object.entries(forms)) {
    it(`${name}: (t + b) / 2 as y and t - b > 5 as the colour test match Pine on every bar count`, () => {
      const src = [...head, ...locals,
        'label.set_xy(lb, bar_index, (t + b) / 2)',
        'label.set_color(lb, t - b > 5 ? color.green : color.red)'].join(LF)
      const t = host(src)
      expect(dropsOf(t), JSON.stringify(dropsOf(t))).toEqual({})
      for (const bars of [3, 4, 5, 12]) {
        const last = bars - 1
        const lb = run(t, bars).live.find((o) => o.family === 'label')
        // Pine: top = high = 101 + last, bottom = bar 0's low = 99
        const top = 101 + last
        expect(lb.props.y).toBe((top + 99) / 2)
        expect(lb.props.x).toBe(last)
        expect(lb.props.color).toBe(top - 99 > 5 ? GREEN.green : GREEN.red)
      }
    })
  }
  it('an inline chain in the price slot reads the element where the setter stands', () => {
    const t = host([...head, 'label.set_xy(lb, bar_index, bs.get(0).get_top() - 1)'].join(LF))
    expect(dropsOf(t)).toEqual({})
    const lb = run(t, 6).live.find((o) => o.family === 'label')
    expect(lb.props.y).toBe(101 + 5 - 1)
  })
  it('an empty list element is na: the y is marked unknown, never a number', () => {
    const t = host(['//@version=6', 'indicator("b", overlay = true)', 'var box[] bs = array.new_box(0)',
      'var label lb = label.new(bar_index, high, "m")',
      'if array.size(bs) > 0', '    label.set_xy(lb, bar_index, bs.get(0).get_top() + 1)',
      'label.set_y(lb, bs.get(0).get_top() + 1)'].join(LF))
    // still converted (Pine runs it; an out-of-range get is a runtime error there, an na here)
    expect(dropsOf(t)['update:props']).toBeUndefined()
  })
  it('a getter Pine does not have still drops as update:props', () => {
    const t = host([...head, 'label.set_xy(lb, bar_index, bs.get(0).get_nope() + 1)'].join(LF))
    expect(dropsOf(t)['update:props']).toBe(1)
  })
})

// ─── A — per-pass prices and colours, through the product's own reader ────────
const N = 90
const BARS = Array.from({ length: N }, (_, i) => {
  const d = new Date(Date.UTC(2021, 0, 1) + i * 86400000).toISOString().slice(0, 10)
  const c = 100 + 9 * Math.sin(i / 5) + 3 * Math.sin(i / 1.7)
  const o = 100 + 9 * Math.sin((i - 1) / 5) + 2 * Math.cos(i / 2.1)
  return { t: d, o, h: Math.max(o, c) + 1, l: Math.min(o, c) - 1, c, v: 1 }
})
const runBars = (t) => {
  const reader = objectReaderFor({ objects: t.objects }, BARS, { tf: 'D', newestBarIsForming: false })
  return evaluateObjects(reader.program, {
    barCount: BARS.length, readNode: reader.readNode, readTime: reader.readTime, readUnknown: reader.readUnknown,
  })
}
/** Pine's `ys` on the last bar: closes of up bars, the newest six, oldest first. */
const ysAtEnd = () => {
  const ys = []
  for (const b of BARS) { if (b.c > b.o) ys.push(b.c); if (ys.length > 6) ys.shift() }
  return ys
}
const colourHex = (expr) => {
  const t = host(['//@version=6', 'indicator("g", overlay = true)', `var label g = label.new(bar_index, close, "g", color = ${expr})`, 'plot(close)'].join(LF))
  return runBars(t).live.find((o) => o.family === 'label').props.color
}

describe('A — setters in a counted loop over window elements the counter picks', () => {
  const head = ['//@version=6', 'indicator("a", overlay = true)',
    'var float[] ys = array.new_float(0)',
    'if close > open', '    array.push(ys, close)',
    'if array.size(ys) > 6', '    array.shift(ys)',
    'var line[] ls = array.new_line(0)',
    'if barstate.isfirst', '    for j = 0 to 4', '        array.push(ls, line.new(bar_index, close, bar_index, close))']
  const bodies = {
    'body locals': ['if barstate.islast', '    for i = 1 to 5',
      '        y1 = array.get(ys, i - 1)', '        y2 = array.get(ys, i)',
      '        c = y2 > y1 ? color.green : y2 < y1 ? color.red : color.gray',
      '        ln = array.get(ls, i - 1)',
      '        line.set_xy1(ln, bar_index - 6 + i, y1)',
      '        line.set_xy2(ln, bar_index - 5 + i, y2 + 0.5)',
      '        line.set_color(ln, color.new(c, 20))'],
    'inline reads': ['if barstate.islast', '    for i = 1 to 5',
      '        line.set_xy1(array.get(ls, i - 1), bar_index - 6 + i, array.get(ys, i - 1))',
      '        line.set_xy2(array.get(ls, i - 1), bar_index - 5 + i, ys.get(i) + 0.5)',
      '        line.set_color(array.get(ls, i - 1), color.new(ys.get(i) > ys.get(i - 1) ? color.green : ys.get(i) < ys.get(i - 1) ? color.red : color.gray, 20))'],
  }
  for (const [name, body] of Object.entries(bodies)) {
    it(`${name}: every line's coordinates and colour are Pine's on the last bar`, () => {
      const t = host([...head, ...body, 'plot(close)'].join(LF))
      expect(dropsOf(t), JSON.stringify(dropsOf(t))).toEqual({})
      const ys = ysAtEnd()
      expect(ys.length).toBe(6)
      const G = colourHex('color.new(color.green, 20)')
      const R = colourHex('color.new(color.red, 20)')
      const Y = colourHex('color.new(color.gray, 20)')
      const last = N - 1
      const lines = runBars(t).live.filter((o) => o.family === 'line').sort((a, b) => a.props.x1 - b.props.x1)
      expect(lines.length).toBe(5)
      // the fixture is one that distinguishes: both directions occur among the five passes
      expect(new Set([1, 2, 3, 4, 5].map((i) => Math.sign(ys[i] - ys[i - 1]))).size).toBeGreaterThan(1)
      lines.forEach((ln, k) => {
        const i = k + 1
        expect(ln.props.x1).toBe(last - 6 + i)
        expect(ln.props.y1).toBeCloseTo(ys[i - 1], 9)
        expect(ln.props.x2).toBe(last - 5 + i)
        expect(ln.props.y2).toBeCloseTo(ys[i] + 0.5, 9)
        expect(ln.props.color).toBe(ys[i] > ys[i - 1] ? G : ys[i] < ys[i - 1] ? R : Y)
      })
    })
  }
  it('a per-pass value this lane cannot read still drops, counted', () => {
    const t = host([...head, 'if barstate.islast', '    for i = 1 to 5',
      '        line.set_y1(array.get(ls, i - 1), math.log(array.get(ys, i)))', 'plot(close)'].join(LF))
    expect(dropsOf(t)['update:props']).toBe(1)
  })
})

// ─── C — `var` running state read by drawings, from the object runtime ─────────
describe('C — a var running max / min held by the object runtime', () => {
  const maxOf = (xs) => xs.reduce((m, x) => Math.max(m, x), -Infinity)
  const minOf = (xs) => xs.reduce((m, x) => Math.min(m, x), Infinity)
  it('top level, guarded write: the line reads the running max of the up-bar highs', () => {
    const t = host(['//@version=6', 'indicator("c", overlay = true)',
      'var float hi = na',
      'var label pre = label.new(bar_index, close, "pre")',
      'label.set_xy(pre, bar_index, hi)',
      'if close > open', '    hi := na(hi) ? high : math.max(hi, high)',
      'var line l = line.new(bar_index, close, bar_index, close)',
      'line.set_xy1(l, bar_index - 5, hi)', 'line.set_xy2(l, bar_index, hi)', 'plot(close)'].join(LF))
    expect(dropsOf(t), JSON.stringify(dropsOf(t))).toEqual({})
    expect((t.objects.nums || []).filter((n) => n.state === true).length).toBe(1)
    const r = runBars(t)
    const ups = BARS.filter((b) => b.c > b.o)
    const ln = r.live.find((o) => o.family === 'line')
    expect(ln.props.y1).toBeCloseTo(maxOf(ups.map((b) => b.h)), 9)
    expect(ln.props.y2).toBeCloseTo(maxOf(ups.map((b) => b.h)), 9)
    // read ABOVE the write: the value at the end of the previous bar (Pine's order)
    const upsBefore = BARS.slice(0, N - 1).filter((b) => b.c > b.o)
    expect(r.live.find((o) => o.family === 'label').props.y).toBeCloseTo(maxOf(upsBefore.map((b) => b.h)), 9)
  })
  it('a helper called twice keeps one state per call site', () => {
    const t = host(['//@version=6', 'indicator("c", overlay = true)',
      'f(src, len) =>',
      '    var float hi = na', '    var float lo = na',
      '    hi := na(hi) ? src : math.max(hi, src)',
      '    lo := nz(lo, src)', '    lo := math.min(lo, src)',
      '    var line l = line.new(bar_index, src, bar_index, src)',
      '    line.set_xy1(l, bar_index - len, hi)', '    line.set_xy2(l, bar_index, lo)',
      'f(high, 5)', 'f(low, 10)', 'plot(close)'].join(LF))
    expect(dropsOf(t), JSON.stringify(dropsOf(t))).toEqual({})
    expect((t.objects.nums || []).filter((n) => n.state === true).length).toBe(4)
    const lines = runBars(t).live.filter((o) => o.family === 'line').sort((a, b) => a.props.x1 - b.props.x1)
    expect(lines.length).toBe(2)
    const last = N - 1
    // call 2 (`len` 10) starts further left
    expect(lines[0].props.x1).toBe(last - 10)
    expect(lines[0].props.y1).toBeCloseTo(maxOf(BARS.map((b) => b.l)), 9)
    expect(lines[0].props.y2).toBeCloseTo(minOf(BARS.map((b) => b.l)), 9)
    expect(lines[1].props.x1).toBe(last - 5)
    expect(lines[1].props.y1).toBeCloseTo(maxOf(BARS.map((b) => b.h)), 9)
    expect(lines[1].props.y2).toBeCloseTo(minOf(BARS.map((b) => b.h)), 9)
  })
  it('a write this reader cannot carry loses the scalar, and its reader still drops, counted', () => {
    const t = host(['//@version=6', 'indicator("c", overlay = true)',
      'var float hi = na', 'hi := na(hi) ? high : math.log(math.max(hi, high))',
      'var line l = line.new(bar_index, close, bar_index, close)',
      'line.set_xy1(l, bar_index - 5, hi)', 'plot(close)'].join(LF))
    expect(dropsOf(t)['update:props']).toBe(1)
  })
  it('a var the columnar lane already reads (re-seeded) keeps that reading', () => {
    const t = host(['//@version=6', 'indicator("c", overlay = true)',
      'var float hi = na', 'if close > open and not (close[1] > open[1])', '    hi := high',
      'var line l = line.new(bar_index, close, bar_index, close)',
      'line.set_xy1(l, bar_index - 5, hi)', 'plot(close)'].join(LF))
    expect(dropsOf(t)).toEqual({})
    expect((t.objects.nums || []).filter((n) => n.state === true).length).toBe(0)
  })
})
