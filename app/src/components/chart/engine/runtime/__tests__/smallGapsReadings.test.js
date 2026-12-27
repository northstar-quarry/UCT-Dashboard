// app/src/components/chart/engine/runtime/__tests__/smallGapsReadings.test.js
//
// The small gaps of engine 144, as TradingView computed them on NYSE:RDDT 1D from the listing: `hist-check-106` (v5: pivots with no
// bars on one side, a `switch` with no default), `-107` (v6: record lists, drawings in one arm of `?:`), `-108` (v6: which lines of a
// choice run), `-109` (v5: a comparison with a missing side) and `-130` (v5: a global's past in a function's loop).
// Below them, forms no reading holds: each is compared with the longhand it stands for, bar by bar.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { evaluateObjects } from '../../objectRuntime.js'
import { objectReaderFor } from '../../objectColumns.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const reading = (n) => {
  const cap = JSON.parse(read(`tests/fixtures/vendor/harness/hist-check-${n}-rddt-1d-2026-12-23.json`))
  return {
    cap,
    bars: cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t: new Date(t * 1000).toISOString().slice(0, 10), o, h, l, c, v })),
    lines: cap.study.plots.map((p, k) => ({ title: p.title, values: cap.plotValues.rows.map((r) => r[k + 1]) })),
    source: read(`tools/visual_conformance/probes/hist-check-${n}.pine`),
  }
}
const BARS = reading(109).bars
const near = (a, b) => (b === null || Number.isNaN(b) ? a === null || Number.isNaN(a) : Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b)))
const wrongBars = (mine, theirs) => theirs.map((v, i) => (near(mine[i], v) ? null : [i, v, mine[i]])).filter(Boolean)
/** The drawings on the chart at the last bar, whichever lane made them. */
const drawn = (r, bars) => {
  if (r.objects) return r.objects.live
  const reader = objectReaderFor(r.def, bars, { tf: 'D', newestBarIsForming: false, historyFromListing: true })
  return !reader ? [] : [...evaluateObjects(reader.program, { barCount: bars.length, readNode: reader.readNode, readTime: (i) => bars[i].t, readUnknown: reader.readUnknown }).live]
}
const run = (source, bars = BARS) => {
  const r = paste(source, { bars })
  expect(r.ok, r.reason).toBe(true)
  expect(r.errors).toEqual({})
  return r
}
/** Every plot of a reading by its title, against TradingView's; `leave` names the ones not asked here. */
const check = (n, { cut = null, leave = null } = {}) => {
  const { bars, lines, source } = reading(n)
  const kept = source.split('\n').filter((l) => !(cut && cut.test(l))).join('\n')
  const r = run(kept, bars)
  const wrong = []
  let asked = 0
  for (const p of lines) {
    if ((cut && !kept.includes(`"${p.title}"`)) || (leave && leave.test(p.title))) continue
    const k = r.def.plots.findIndex((x) => x.label === p.title)
    const column = r.cols[r.def.plots[k === -1 ? 0 : k].key]
    asked += 1
    const bad = wrongBars(column, p.values)
    if (bad.length) wrong.push(`${p.title}: ${bad.length} bars, ${JSON.stringify(bad[0])}`)
  }
  expect(wrong).toEqual([])
  return { r, asked, bars }
}
const V6 = (body) => `//@version=6\nindicator("t", overlay = true)\n${body}\n`
const V5 = (body) => `//@version=5\nindicator("t", overlay = true)\n${body}\n`
const V4 = (body) => `//@version=4\nstudy("t", overlay = true)\n${body}\n`
const columns = (r) => Object.values(r.cols).map((c) => Array.from(c))
/** Two scripts with the same plots and the same drawings. */
const same = (a, b) => {
  const x = run(a)
  const y = run(b)
  const cx = columns(x)
  const cy = columns(y)
  expect(cx.length).toBe(cy.length)
  cx.forEach((c, k) => expect(wrongBars(c, cy[k]), `plot ${k}`).toEqual([]))
  const props = (r) => drawn(r, BARS).map((o) => [o.family, o.props])
  expect(props(x)).toEqual(props(y))
  return x
}

beforeAll(openDoor)
afterAll(closeDoor)

describe('what TradingView printed', () => {
  it('106: pivots with no bars on one side and with named arguments, a `switch` or an `if` with no other arm', () => {
    // (`ta.linreg` ahead of the bar is refused by name; a list's percentile is not this unit's)
    const { asked } = check(106, { cut: /ta\.linreg|plot\(p\(|array\.percentile/ })
    expect(asked).toBe(13)
  })
  it('107: record lists and drawings in one arm of a choice', () => {
    const { r, bars } = check(107)
    const live = drawn(r, bars)
    expect(live.map((o) => o.family)).toEqual(['line', 'line', 'line', 'label'])
    expect(live[3].props.text).toBe('not up')
  })
  it('108: a choice on a line of its own runs only as the last line of a block that keeps it', () => {
    const { r, bars } = check(108)
    expect(drawn(r, bars).map((o) => o.props.text)).toEqual(reading(108).cap.objects.records.labels.map((l) => l.t))
  })
  it('109: a comparison with a missing side is `na` under every name it is given, and false where it is tested', () => {
    expect(check(109).asked).toBe(21)
  })
  it.each([[131, 21], [207, 14], [214, 9]])('%i: a crossing with a missing side is `na`, and `false` on the first bar that knows both', (n, plots) => {
    expect(check(n).asked).toBe(plots)
  })
  it('213: the one reading of `crossing == false` over a gap that says otherwise is known by name', () => {
    // 214 asks the same of the same gap and prints 0 there. What in the script decides is not found, so 214's rule stands and b1 is ours to miss.
    expect(check(213, { leave: /^b1$/ }).asked).toBe(9)
    const { bars, lines, source } = reading(213)
    const b1 = lines.find((p) => p.title === 'b1')
    expect(b1.values.every((v) => v === 1)).toBe(true)
    const r = run(source, bars)
    const mine = r.cols[r.def.plots.find((p) => p.label === 'b1').key]
    expect(wrongBars(mine, b1.values).map(([i]) => i)).toEqual(bars.map((_, i) => i).filter((i) => i % 7 < 3))
  })
  it.each([['ta.crossover', 4], ['ta.crossunder', 5], ['ta.cross', 5]])('%s of a value the run holds is the same', (fn, v) => {
    const head = 'g = bar_index % 4 == 1 ? na : close\n'
    const name = v === 4 ? fn.slice(3) : fn
    const V = v === 4 ? V4 : V5
    const ask = (x) => `u = ${name}(${x}, open)\nplot(na(u) ? -1 : u ? 1 : 0)\nplot(u == false ? 1 : 0)\nplot(${name}(open, ${x}) != true ? 1 : 0)\nplot(not u ? 1 : 0)`
    const r = same(V(`${head}var held = array.new_float(1, 0.0)\narray.set(held, 0, g)\ns = array.get(held, 0)\n${ask('s')}`), V(head + ask('g')))
    expect(r.def.compute.kind).toBe('runtime')
    same(V5(`${head}var held = array.new_float(1, 0.0)\nf(x) =>\n    array.set(held, 0, x)\n    u = ta.crossover(array.get(held, 0), open)\n    na(u) ? -1 : u ? 1 : 0\nplot(f(g))\nplot(f(open))`), V5(`${head}h(u) => na(u) ? -1 : u ? 1 : 0\nplot(h(ta.crossover(g, open)))\nplot(h(ta.crossover(open, open)))`))
  })
  it('Pine 6 has no `na` for it: `false`', () => {
    for (const x of ['g', 's']) same(V6(`g = bar_index % 4 == 1 ? na : close\nvar held = array.new_float(1, 0.0)\narray.set(held, 0, g)\ns = array.get(held, 0)\nplot(ta.crossover(${x}, open) == false ? 1 : 0)`), V6('g = bar_index % 4 == 1 ? na : close\nplot(ta.crossover(g, open) ? 0 : 1)'))
  })
  it("130: a global's past in a function's loop, on every bar and on some", () => {
    expect(check(130).asked).toBe(11)
  })
})

describe('pivots', () => {
  it('no bars on either side: every bar is one (engine 152: `hist-check-456` C1, C2)', () => {
    same(V5('plot(ta.pivothigh(high, 0, 0))'), V5('plot(high)'))
    same(V5('var s = 0.0\ns := nz(s[1]) + close\nplot(ta.pivotlow(low, 0, 0))\nplot(s)'), V5('var s = 0.0\ns := nz(s[1]) + close\nplot(low)\nplot(s)'))
  })
  it('in a run bar by bar too', () => {
    same(V5('var s = 0.0\ns := nz(s[1]) + close\nplot(ta.pivothigh(high, 3, 0))\nplot(s)'), V5('var s = 0.0\ns := nz(s[1]) + close\nt = high >= ta.highest(high, 4) and bar_index >= 3 ? high : na\nplot(t)\nplot(s)'))
  })
})

describe('a fill', () => {
  const HAND = V6('u = plot(high)\nd = plot(low)\nfill(u, d, color = color.new(color.red, 80))\nplot(close)')
  const fills = (r) => r.def.plots.map((p) => [p.fill ? r.def.plots.findIndex((x) => x.key === p.fill.with) : null, p.fillColor || null])
  for (const [what, body] of Object.entries({
    'holding its two plots': 'fill(plot(high), plot(low), color = color.new(color.red, 80))\nplot(close)',
    'holding them on two lines': 'fill(plot(high),\n   plot(low), color = color.new(color.red, 80))\nplot(close)',
    'naming its two lines': 'u = plot(high)\nd = plot(low)\nfill(plot1 = u, plot2 = d, color = color.new(color.red, 80))\nplot(close)',
    'naming the two plots it holds': 'fill(plot1 = plot(high), plot2 = plot(low), color = color.new(color.red, 80))\nplot(close)',
  })) {
    it(what, () => {
      const r = same(V6(body), HAND)
      expect(fills(r)).toEqual(fills(run(HAND)))
      expect(fills(r)[0]).toEqual([1, '#F23645'])
    })
  }
  it("a script's own `plot` or `fill` keeps its meaning", () => {
    same(V6('plot2(x) => x * 2\nfill(a, b) => a - b\nplot(fill(plot2(high), low))'), V6('plot(high * 2 - low)'))
    same(V6('fill(plot2, plot1) => plot2 - plot1\ng() =>\n    fill(plot1 = high, plot2 = low)\nplot(g())'), V6('plot(low - high)'))
  })
})

describe('drawings and records', () => {
  it('a record from a `switch` with no other arm is read by its field', () => {
    same(V6('type R\n    float v\no = switch\n    close > open => R.new(close)\nplot(na(o) ? -1 : o.v)'), V6('plot(close > open ? close : -1)'))
  })
  const NEST = 'm = bar_index % 2\nk = bar_index % 3\n'
  const R = 'type R\n    float v\n'
  // `0 => switch k` / `=> if c`: an arm that opens a block of its own hands back what that block does
  const NESTED = (a, b, c, d) => `o = switch m\n    0 => switch k\n        0 => ${a}\n        => ${b}\n    => if close > open\n        ${c}\n`
    + (d ? `if not na(o)\n    ${d}\n` : '')
  const LONG = (a, b, c) => `m == 0 ? (k == 0 ? ${a} : ${b}) : close > open ? ${c} : na`
  it('a `switch` and an `if` inside an arm: a number, a record and a drawing', () => {
    same(V6(`${NEST}${NESTED('close', 'low', 'high')}plot(o)`), V6(`${NEST}plot(${LONG('close', 'low', 'high')})`))
    same(V6(`${R}${NEST}${NESTED('R.new(close)', 'R.new(low)', 'R.new(high)')}plot(na(o) ? -1 : o.v)`),
      V6(`${NEST}x = ${LONG('close', 'low', 'high')}\nplot(na(x) ? -1 : x)`))
    const at = (y) => `label.new(bar_index, ${y}, "x")`
    const r = same(V6(`${NEST}${NESTED(at('close'), at('low'), at('high'), 'o.set_text("y")')}plot(na(o) ? -1 : o.get_y())`),
      V6(`${NEST}x = ${LONG('close', 'low', 'high')}\nif not na(x)\n    label.new(bar_index, x, "y")\nplot(na(x) ? -1 : x)`))
    expect(drawn(r, BARS).length).toBeGreaterThan(40)
  })
  it('an arm the look at its type cannot read is left to the lowering: a write, and an arm never taken', () => {
    same(V6(`${NEST}var float x = 0.0\nv = switch m\n    0 => x := close\n    => low\nplot(v)\nplot(x)`),
      V6(`${NEST}plot(m == 0 ? close : low)\nplot(m == 0 ? close : close[1])`))
    // an arm the setting never takes is not lowered at all, so one the look cannot read refuses nothing
    const dead = buildRuntimeIr(V6('t = input.string("a", "t", options = ["a", "b"])\nv = switch t\n    "a" => close\n    "b" =>\n        s = for i = 0 to 3\n'
      + '            request.earnings(syminfo.tickerid) + i\n        s\n    => low\nplot(v)'), { bars: BARS, inputs: {} })
    expect(dead.ok, dead.refusal && dead.refusal.message).toBe(true)
  })
  it('an arm that ends in a drawing that gives nothing back, beside one that gives a value', () => {
    same(V6('var line l = line.new(0, 1, 1, 1)\nif close > open\n    line.set_x2(l, bar_index)\nelse\n    close\nplot(close)'),
      V6('var line l = line.new(0, 1, 1, 1)\nif close > open\n    line.set_x2(l, bar_index)\nplot(close)'))
    // (in a function's last block, where the arm beside it hands a value on: the run stopped on its second bar)
    const r = run(V6('var line l = line.new(0, 1, 1, 1)\nvar q = array.from(0.0)\nf(up) =>\n    if up\n        l.set_x2(bar_index)\n    else\n        q.push(close)\n        q.size()\nf(close > open)\nplot(q.size())'))
    let size = 1
    expect(wrongBars(columns(r)[0], BARS.map((b) => (b.c > b.o ? size : (size += 1))))).toEqual([])
    expect(drawn(r, BARS).map((o) => o.props.x2)).toEqual([BARS.reduce((at, b, i) => (b.c > b.o ? i : at), 1)])
  })
  it('a list of records handed to a parameter with no type', () => {
    same(V6('type R\n    float v\nvar xs = array.new<R>()\nxs.push(R.new(close))\ntotal(list) =>\n    s = 0.0\n    for r in list\n        s += r.v\n    s\nplot(total(xs))'),
      V6('plot(ta.cum(close))'))
    same(V6('type R\n    float v\nget(r) => r.v * 2\nvar r = R.new(0.0)\nr.v := close\nplot(get(r))'), V6('plot(close * 2)'))
    same(V6('type R\n    float v\ntop(list) => list.last().v\nvar xs = array.new<R>()\nxs.push(R.new(close))\nplot(top(xs))'), V6('plot(close)'))
  })
  it('a list a record holds, written `float[]`', () => {
    same(V6('type R\n    float[] s\nvar r = R.new(array.new<float>())\nr.s.push(close)\nplot(r.s.size())'), V6('plot(bar_index + 1)'))
  })
  it("a field's window in a block a setting chooses", () => {
    same(V6('type R\n    float v\nshow = input.bool(true, "s")\nvar r = R.new(0.0)\nr.v := close\nx = 0.0\nif show\n    x := ta.sma(r.v, 5)\nplot(x)'), V6('plot(ta.sma(close, 5))'))
  })
  it('and where a called function writes it first, on the same bar: the window reads what it wrote, and a past of it is refused by name', () => {
    const src = (read) => V6(`type R\n    float v\nshow = input.bool(true, "s")\nvar r = R.new(0.0)\nput(x) =>\n    r.v := x\n    x\nx = 0.0\nif show\n    y = put(close)\n    x := ${read} + y * 0\nplot(x)`)
    same(src('ta.sma(r.v, 5)'), V6('plot(ta.sma(close, 5))'))
    // what the field held above the `if` is not what it holds at the read
    const r = paste(src('r.v[1]'), { bars: BARS })
    expect(r.ok).toBe(false)
    expect(r.declined.why).toMatch(/^runtime:function-global-state/)
  })
})

describe('lines and commas', () => {
  it('a second write after a comma is a write', () => {
    same(V6('up = 0.0\ndn = 0.0\nif close > open\n    up := high, dn := low\nplot(up)\nplot(dn)'), V6('plot(close > open ? high : 0)\nplot(close > open ? low : 0)'))
    same(V6('var q = array.from(0.0)\nf() =>\n    dn = 1.0\n    if close > open\n        q.push(1), dn += 2\n    dn\nplot(f())\nq.push(close)\nplot(q.last())'), V6('plot(close > open ? 3 : 1)\nplot(close)'))
  })
  it('a line that ends in a comma', () => {
    same(V6('a = high,\nb = low\nplot(a - b)'), V6('plot(high - low)'))
    same(V6('x = 0.0\nif close > open\n    x := high,\nplot(x)'), V6('plot(close > open ? high : 0)'))
  })
  it('Pine 4 `tostring` behind a name', () => {
    const r = run(V4('t = tostring(bar_index)\nif barstate.islast\n    label.new(bar_index, high, t)\nplot(close)'))
    expect(drawn(r, BARS).map((o) => o.props.text)).toEqual([String(BARS.length - 1)])
    const two = run(V4('var q = array.from(0.0)\narray.push(q, close)\nt = tostring(close)\nif barstate.islast\n    label.new(bar_index, high, tostring(array.size(q)) + t)\nplot(array.sum(q))'))
    expect(two.objects && two.objects.status).toBe('ok')           // (drawn by the run itself)
    expect(drawn(two, BARS).map((o) => o.props.text)).toEqual([`${BARS.length + 1}${BARS[BARS.length - 1].c}`])
  })
})

describe('a comparison with a missing side', () => {
  const NA = (n) => `g = bar_index % 4 == 1 ? na : close\nx = g > open\nf(b) => na(b) ? -1 : b ? 1 : 0\nplot(f(${n}))`
  const want = BARS.map((b, i) => (i % 4 === 1 ? -1 : b.c > b.o ? 1 : 0))
  it('is `na` in v4 as in v5, and off the listing the script is refused by name', () => {
    expect(wrongBars(columns(run(V4(NA('x'))))[0], want)).toEqual([])
    const off = buildRuntimeIr(V5(NA('x')), { bars: BARS, inputs: {}, pane: true, historyFromListing: false })
    expect([off.ok, off.refusal && off.refusal.guard]).toEqual([false, 'pine:bool-na-unwitnessed'])
  })
  it('in a value the run works out bar by bar, and never in an `and` of it', () => {
    const body = 'var s = 0.0\ns := nz(s[1]) + 1\ng = s % 4 == 1 ? na : s\nz = g > 5\nb = g > 5 and s > 0\nf(q) => na(q) ? -1 : q ? 1 : 0\nplot(f(z))\nplot(f(b))'
    for (const script of [V4(body), V5(body)]) {
      const [z, b] = columns(run(script))
      expect(wrongBars(z, BARS.map((_, i) => (i % 4 === 0 ? -1 : i + 1 > 5 ? 1 : 0)))).toEqual([])
      expect(wrongBars(b, BARS.map((_, i) => (i % 4 !== 0 && i + 1 > 5 ? 1 : 0)))).toEqual([])
    }
  })
  it('is false in v6', () => {
    expect(wrongBars(columns(run(V6('g = bar_index % 4 == 1 ? na : close\nx = g > open\nplot(x ? 1 : 0)')))[0], want.map((v) => Math.max(v, 0)))).toEqual([])
  })
  it('a script that never asks keeps the program it had', () => {
    const ir = (body) => buildRuntimeIr(V5(body), { bars: BARS, inputs: {}, pane: true, historyFromListing: true }).ir
    expect(ir('var s = 0.0\ns := close > s ? close : s\nplot(s)').keepBoolNa).toBe(undefined)
    expect(ir(NA('x')).keepBoolNa).toBe(true)
  })
})
