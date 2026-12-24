// app/src/components/chart/engine/runtime/__tests__/engine146.test.js
//
// ENGINE 146: shapes the run refused, as TradingView computed them on NYSE:RDDT 1D from the listing. `hist-check-132` (v6: a drawing in
// one arm of `?:` given with `:=` in a function) is asked whole here; `-237` (v6: what a sized matrix starts as) by its matrix lines. The cells of `-238` to `-247` this engine opened (a list
// of drawings changed as a method, a function that ends in a drawing's price or in a walk, a walk's own value,
// `label.all.size()` in a condition, a drawing made in an arm on a pass) are asked cell by cell in `engine145.test.js`.
// Below them, forms no reading holds: each is compared with the longhand it stands for, bar by bar.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'
import { translatePine } from '../../ast/pine.js'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { makeObjectStore } from '../objectStore.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../../..')
const capture = (n) => JSON.parse(fs.readFileSync(path.join(ROOT, `tests/fixtures/vendor/harness/hist-check-${n}-rddt-1d-2026-12-23.json`), 'utf8'))
const near = (a, b) => (b === null || Number.isNaN(b) ? a === null || Number.isNaN(a) : Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b)))
const wrongBars = (mine, theirs) => theirs.map((v, i) => (near(mine[i], v) ? null : [i, v, mine[i]])).filter(Boolean)
const barsOf = (cap) => cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v || 0 }))
const BARS = barsOf(capture(132))

/** A script run by the per-bar lane over a capture's bars: its columns and the drawings left on the chart. */
function play(source, bars = BARS) {
  const built = buildRuntimeIr(source, { bars, inputs: {}, objectsInRun: true, pane: true, symbolAtBind: true, realtimeLedger: true, plotColours: true })
  if (!built.ok) throw new Error(`refused: ${built.refusal.guard}: ${built.refusal.message}`)
  const program = lowerIrProgram(built.ir, { historyFromListing: true })
  const r = execute(program, { bars: bars.length, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t),
    series: ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k]))) })
  return { cols: r.outputs.map((o) => Array.from(o)), live: r.objects ? r.objects.finish().live : [] }
}
const V = (n) => (body) => `//@version=${n}\nindicator("t", overlay = true)\n${body}\n`
const V5 = V(5)
const V6 = V(6)
const why = (source) => { try { play(source) } catch (e) { return e.message } return null }
/** Two scripts with the same plots and the same drawings. */
const same = (a, b) => {
  const x = play(a)
  const y = play(b)
  expect(x.cols.length).toBe(y.cols.length)
  x.cols.forEach((c, k) => expect(wrongBars(c, y.cols[k]), `plot ${k}`).toEqual([]))
  expect(x.live.map((o) => [o.family, o.props])).toEqual(y.live.map((o) => [o.family, o.props]))
  return x
}

describe('what TradingView printed', () => {
  it('132: a drawing in one arm of `?:`, given with `:=` in a function on a test that moves from bar to bar', () => {
    const cap = capture(132)
    const { cols, live } = play(cap.source.text)
    const wrong = cap.study.plots.map((p, k) => [p.title, wrongBars(cols[k], cap.plotValues.rows.map((r) => r[k + 1]))]).filter(([, bad]) => bad.length)
    expect(cap.study.plots).toHaveLength(5)
    expect(wrong).toEqual([])
    const theirs = cap.objects.records
    const labels = live.filter((o) => o.family === 'label')
    expect(labels.map((o) => [o.props.text, o.props.y])).toEqual(theirs.labels.map((l) => [l.t, l.y]))
    expect(labels).toHaveLength(32)
    expect(live.filter((o) => o.family === 'line').map((o) => o.props.y1)).toEqual(theirs.lines.map((l) => l.y1))
  })
  it('237: a sized matrix of an enum or of texts starts missing, one of yes/no at `false`', () => {
    const cap = capture(237)
    const { cols } = play(cap.source.text, barsOf(cap))
    for (const title of ['m1', 'm2', 'm3']) {
      const k = cap.study.plots.findIndex((p) => p.title === title)
      expect(wrongBars(cols[k], cap.plotValues.rows.map((r) => r[k + 1])), title).toEqual([])
    }
  })
  it('248: `line.all.size()` and `box.all.size()` plotted on every bar, and what the script leaves on the chart', () => {
    const cap = capture(248)
    const { cols, live } = play(cap.source.text, barsOf(cap))
    expect(cap.study.plots.map((p) => p.title)).toEqual(['a1 lines', 'a2 boxes'])
    cap.study.plots.forEach((p, k) => expect(wrongBars(cols[k], cap.plotValues.rows.map((r) => r[k + 1])), p.title).toEqual([]))
    expect([cols[0].at(-1), cols[1].at(-1)]).toEqual([7, 4])
    const count = (f) => live.filter((o) => o.family === f).length
    expect(['line', 'box', 'polyline', 'table'].map(count)).toEqual([7, 4, 3, 1])
  })
  it('past the cap: lines and labels counted as TradingView counted them, and boxes read through the past stop the run by name', () => {
    const cap = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/vendor/harness/vw-draw-count-at-cap-rddt-1d-2026-11-16.json'), 'utf8'))
    const bars = barsOf(cap)
    const held = (title) => { const k = cap.study.plots.findIndex((p) => p.title === title); return cap.plotValues.rows.map((r) => r[k + 1]) }
    const [head, tail] = [cap.source.text, 'plot(box.all.size(), "C02_boxes_held")\n']
    expect(head.includes(tail)).toBe(true)
    const { cols } = play(head.replace(tail, ''), bars)
    expect(wrongBars(cols[3], held('C04_lines_held'))).toEqual([])
    expect(wrongBars(cols[5], held('C06_labels_held'))).toEqual([])
    // the boxes: this run would say 20 on bar 75 where the reading says 26, so it stops there and draws nothing
    expect(held('C02_boxes_held')[75]).toBe(26)
    expect(why(head)).toMatch(/`box\.all` is read, and which drawings that list holds here is not known: The script held more boxes/)
    expect(wrongBars(play(head, bars.slice(0, 75)).cols[2], held('C02_boxes_held').slice(0, 75))).toEqual([])
  })
  it('past the cap with labels held in an array: counted as TradingView counted them; held in a record, the run stops by name', () => {
    const cap = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/vendor/harness/vw-forin-collections-2-rddt-1d-2026-10-02.json'), 'utf8'))
    const k = cap.study.plots.findIndex((p) => p.title === 'S02_nonvar_sized_labels_held')
    const s02 = cap.plotValues.rows.map((r) => r[k + 1])
    expect([s02[40], s02[61], s02.at(-1)]).toEqual([105, 102, 102])
    expect(wrongBars(play(cap.source.text, barsOf(cap)).cols[k], s02)).toEqual([])
    const kept = (held) => V6(`type R\n    label l\n${held}\nplot(label.all.size())`).replace('overlay = true', 'overlay = true, max_labels_count = 5')
    expect(play(kept('var a = array.new<label>()\na.push(label.new(bar_index, 1))'), BARS.slice(0, 12)).cols[0].slice(8)).toEqual([9, 10, 5, 6])
    expect(why(kept('var a = array.new<R>()\na.push(R.new(label.new(bar_index, 1)))'))).toMatch(/`label\.all` is read, and which drawings/)
  })
  it('a run resumed past the cap still does not count them', () => {
    const none = () => ({ vars: new Set(), containers: new Set(), arrays: new Set() })
    const store = () => makeObjectStore({ pineVersion: 6, caps: { box: 3, historyHeld: ['box'] } })
    const first = store()
    for (let bar = 0; bar < 8; bar += 1) first.call('box.new', [bar, 2, bar + 1, 1], bar, none)
    expect(first.call('box.all', [], 7, none)).toHaveLength(8)
    first.call('box.new', [8, 2, 9, 1], 8, none)
    const resumed = store()
    resumed.restore(first.snapshot())
    for (const s of [first, resumed]) expect(() => s.call('box.all', [], 9, none)).toThrow(/which drawings that list holds here is not known/)
  })
  it('240: on a pass of a loop, the arm that is not taken makes nothing', () => {
    const cap = capture(240)
    const bars = barsOf(cap)
    const cell = cap.source.text.split('\n')
    const from = cell.findIndex((l) => l.startsWith('a17 = '))
    const { live } = play([...cell.slice(0, 2), ...cell.slice(from, cell.findIndex((l) => l.startsWith('plot(s17')) + 1)].join('\n'), bars.slice(0, 20))
    // one label a bar, at the price the second pass holds; that is what the vendor's `s17` says its second pass read
    const s17 = cap.study.plots.findIndex((p) => p.title === 'a17')
    const second = cap.plotValues.rows.slice(0, 20).map((r) => Math.floor(r[s17 + 1] / 10) % 10)
    expect(live.map((o) => o.props.y)).toEqual(second)
  })
})

describe('a list of drawings, and a line that reads one', () => {
  it('every way to change the list as a method', () => {
    const L = 'a = array.from(label.new(bar_index, 1), label.new(bar_index, 2))\no = label.new(bar_index, 7)\n'
    const end = '\nplot(a.size())\nplot(label.get_y(array.get(a, 0)))'
    for (const [m, f] of [['a.set(0, o)', 'array.set(a, 0, o)'], ['a.push(o)', 'array.push(a, o)'], ['a.reverse()', 'array.reverse(a)'], ['a.insert(0, o)', 'array.insert(a, 0, o)']]) {
      same(V5(L + m + end), V5(L + f + end))
    }
    same(V5(`${L}x = a.copy()\na.clear()\nplot(x.size())\nplot(a.size())`), V5(`${L}plot(2)\nplot(0)`))
  })
  it('a function that ends in a price read off a drawing, bare or in a sum, on every bar or in a block', () => {
    same(V6('f(y) =>\n    l = label.new(bar_index, y)\n    label.get_y(l)\nplot(f(high))'), V6('label.new(bar_index, high)\nplot(high)'))
    same(V6('f(y) =>\n    l = line.new(0, y, 1, y + 1)\n    line.get_y1(l) * 2 + line.get_y2(l)\nplot(f(high))'),
      V6('line.new(0, high, 1, high + 1)\nplot(high * 3 + 1)'))
    same(V6('var l = label.new(bar_index, 5)\nf(up) =>\n    if up\n        label.get_y(l)\n    else\n        0.0\nplot(f(close > open))'),
      V6('var l = label.new(bar_index, 5)\nplot(close > open ? 5 : 0)'))
  })
  it('a function that ends by changing a drawing still gives nothing back', () => {
    expect(why(V6('var l = label.new(bar_index, 5)\nf(y) =>\n    label.set_y(l, y)\nplot(f(high))'))).toMatch(/`f` ends in a drawing/)
  })
})

describe('the value of a loop', () => {
  const A = 'a = array.from(high, low, close)\n'
  it('`z = for …` is what the last pass ended with, by a walk, a count or a condition', () => {
    same(V5(`${A}z = for v in a\n    v * 2\nplot(z)`), V5('plot(close * 2)'))
    same(V5(`${A}z = for [i, v] in a\n    x = v + i\n    x\nplot(z)`), V5('plot(close + 2)'))
    same(V5('z = for i = 0 to 3\n    close + i\nplot(z)'), V5('plot(close + 3)'))
    same(V5('n = 0\nz = while n < 3\n    n += 1\n    n * 2\nplot(z)\nplot(n)'), V5('plot(6)\nplot(3)'))
    same(V6(`${A}float z = for v in a\n    v\nz := z + 1\nplot(z)`), V6('plot(close + 1)'))
  })
  it('a loop that never runs gives `na`', () => {
    same(V6('a = array.new_float(0)\nz = for v in a\n    v\nplot(na(z) ? -1 : z)'), V6('plot(-1)'))
  })
  it('a function that ends in a walk hands it on, a text as a text', () => {
    same(V6(`${A}f(q) =>\n    for v in q\n        v + 1\nplot(f(a))`), V6('plot(close + 1)'))
    same(V6('f() =>\n    for s in array.from("ab", "cde")\n        s\nplot(str.length(f() + "x"))'), V6('plot(4)'))
    same(V6('z = for s in array.from("ab", "cde")\n    s\nplot(str.length(z + "x"))'), V6('plot(4)'))
  })
  it('a record out of a walk is read by its fields, through a function or a name', () => {
    const R = 'type R\n    float x\nrs = array.from(R.new(high), R.new(low))\n'
    same(V6(`${R}f() =>\n    for r in rs\n        r\no = f()\nplot(o.x)`), V6('plot(low)'))
    same(V6(`${R}o = for r in rs\n    r\nplot(o.x)`), V6('plot(low)'))
  })
  it('refused by name: a yes/no in Pine 6, a pass that reads the name itself, a loop that ends in a drawing', () => {
    expect(why(V6('z = for i = 0 to 3\n    close > open\nplot(z ? 1 : 0)'))).toMatch(/a yes\/no taken from a loop/)
    expect(why(V6('z = for i = 0 to 3\n    i + nz(z[1])\nplot(z)'))).not.toBeNull()
    expect(why(V6('z = for i = 0 to 3\n    label.new(bar_index, i)\nplot(close)'))).not.toBeNull()
  })
})

describe('a list out of an `if` or a `switch`, used by its methods', () => {
  it('reads and changes the list that arm handed on', () => {
    const L = 'a = array.from(1.0, 2.0)\n'
    same(V6(`${L}g = if close > open\n    a\nelse\n    array.from(5.0)\ng.push(9)\nplot(g.get(0))\nplot(a.size())`),
      V6('plot(close > open ? 1 : 5)\nplot(close > open ? 3 : 2)'))
    same(V6(`${L}g = switch\n    close > open => a\n    => array.from(5.0)\nplot(g.last())\nplot(g.size())`),
      V6('plot(close > open ? 2 : 5)\nplot(close > open ? 2 : 1)'))
    same(V6(`${L}g = if close > open\n    a\nelse\n    array.from(5.0)\nfloat s = 0\nfor v in g\n    s += v\nplot(s)`), V6('plot(close > open ? 3 : 5)'))
  })
})

describe('the fast lane', () => {
  beforeAll(openDoor)
  afterAll(closeDoor)
  const day = BARS.map((b) => ({ ...b, t: new Date(b.t * 1000).toISOString().slice(0, 10) }))
  const first = (body) => {
    const r = paste(V6(body), { bars: day })
    expect(r.ok, r.reason).toBe(true)
    return Array.from(Object.values(r.cols)[0])
  }
  it('a `var` given a new value on every bar has it on the first one too', () => {
    expect(wrongBars(first('var k = 0.0\nk := close\nplot(k)'), day.map((b) => b.c))).toEqual([])
    expect(wrongBars(first('var k = 0.0\nk := close > open ? high : low\nplot(k)'), day.map((b) => (b.c > b.o ? b.h : b.l)))).toEqual([])
  })
  it('and its past on the bar before, a fixed number included', () => {
    expect(wrongBars(first('var k = 0.0\nk := close\nplot(k[1])'), day.map((b, i) => (i ? day[i - 1].c : NaN)))).toEqual([])
    expect(wrongBars(first('var k = 0.0\nk := 3\nplot(nz(k[1]) + close)'), day.map((b, i) => (i ? 3 : 0) + b.c))).toEqual([])
    // the text it is stored as reads back (`3[1]` read as a 3 and a list, and the plot was refused)
    const [out] = translatePine(V6('k = 3\nplot(k[1] + close)')).outputs
    expect([out.refusal, out.formula]).toEqual([null, '(3)[1] + close'])
  })
  it('one that keeps its value on some bars is as it was', () => {
    let k = NaN
    expect(wrongBars(first('var float k = na\nif close > open\n    k := close\nplot(k)'), day.map((b) => { if (b.c > b.o) k = b.c; return k }))).toEqual([])
  })
})
