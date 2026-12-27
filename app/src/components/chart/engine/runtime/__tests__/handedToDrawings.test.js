// app/src/components/chart/engine/runtime/__tests__/handedToDrawings.test.js
//
// ENGINE 154: what reaches a drawing through a helper, a block, a request, a record or a list, and the small forms that stopped whole
// scripts. Read on TradingView on 2026-12-25 (NYSE:RDDT 1D from its listing): `hist-check-616` to `-622`.
import path from 'node:path'
import process from 'node:process'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { loadCapture, gradeCapture } from '../../__tests__/vendorHarness/harness.js'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { paste, walk, openDoor, closeDoor } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)
const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const BARS = walk(23, 160)
const V5 = '//@version=5\nindicator("t", overlay = true, max_lines_count = 500)\n'
const V6 = V5.replace('=5', '=6')
const grade = (id) => gradeCapture(loadCapture(path.join(DIR, `hist-check-${id}-rddt-1d-2026-12-25.json`)).capture, { objectColour: true, paints: true })
const build = (src) => buildRuntimeIr(src, { objectsInRun: true })
const opens = (src) => { const r = build(src); expect(r.ok, r.ok ? '' : r.refusal.message).toBe(true); return r }
// (built with its drawings too: a pane draws the plots of a script whose drawings it lost)
const drawn = (body, head = V6) => {
  opens(`${head}${body}`)
  const r = paste(`${head}${body}`, { bars: BARS })
  expect(r.ok, r.declined ? r.declined.why : r.reason).toBe(true)
  const row = r.built.definition.plots.find((p) => p.label === 'out')
  return Array.from(r.cols[row.key], (v) => (Number.isFinite(v) ? v : null))
}
const out = (x) => `plot(${x}, title = "out")`

describe('the captures', () => {
  it.each(['616', '617', '620', '621'])('hist-check-%s, every item on every bar', (id) => {
    const { verdict } = grade(id)
    expect(verdict.verdict, verdict.reason).toBe('MATCH')
  }, 60000)
  it.each([
    ['622', ['a1', 'a2', 'open', 'high', 'low', 'close', 'objects']],
    ['619', ['a7', 'a8', 'c1', 'c2', 'd1', 'd2', 'd3', 'd4', 'objects']],
  ])('hist-check-%s, what this engine answers', (id, want) => {
    const { plots, objects } = grade(id).verdict
    const got = Object.fromEntries([...plots.map((p) => [p.title ?? p.plot ?? p.name, p.verdict]), ["objects", objects.verdict]])
    for (const name of want) expect(got[name], name).toBe("MATCH")
  }, 60000)
})

describe('a colour keeps being one on its way to a drawing', () => {
  const use = (name) => `if bar_index % 10 == 0\n    label.new(bar_index, high, "a", color = color.new(${name}, 70))\n`
  it.each([
    ['a theme helper: a `switch` on what the call hands it', 'theme(string s) =>\n    switch s\n        "Dark" => [color.lime, color.maroon]\n        => [color.green, color.red]\n[up, dn] = theme("Dark")\n', 'up'],
    ['a block whose arm ends by naming it', 'f(bool b) =>\n    if b\n        k = close > high[1] ? color.aqua : color.navy\n    else\n        k = color.orange\nc = f(close > open)\n', 'c'],
    ['one asked of another timeframe', 'wk = request.security(syminfo.tickerid, "W", close > open ? color.green : color.red)\n', 'wk'],
  ])('%s', (_, before, name) => { opens(`${V6}${before}${use(name)}`) })
  it('candles this door cannot colour are asked of the run', () => {
    const r = paste(`${V6}f(bool b) =>\n    if b\n        k = close > high[1] ? color.aqua : color.navy\n    else\n        k = color.orange\nc = f(close > open)\nvar q = array.from(1)\nplotcandle(open, high, low, close, "c", color = c, wickcolor = c)\n`, { bars: BARS })
    expect(r.ok, r.declined ? r.declined.why : r.reason).toBe(true)
  })
})

describe('worked out once', () => {
  const ZONE = 'type Zone\n    float top\n    float bot\nvar zones = array.new<Zone>()\nif zones.size() < 40\n    zones.push(Zone.new(high, low))\n'
  it('a copy of a record taken off a list takes one', () => {
    expect(drawn(`${ZONE}zones.push(Zone.new(open, close))\nz = zones.pop().copy()\nz.top += 1\n${out('zones.size() * 1000 + z.top - z.bot')}`))
      .toEqual(drawn(`${ZONE}${out('zones.size() * 1000 + (open + 1) - close')}`))
  })
  it('…and changing the copy leaves the list\'s own', () => {
    expect(drawn(`${ZONE}z = Zone.copy(zones.get(0))\nz.top := 5\n${out('zones.get(0).top + z.top')}`)).toEqual(drawn(`${ZONE}${out('zones.get(0).top + 5')}`))
  })
  const PEN = 'type Pen\n    int n\nvar pen = Pen.new(0)\nmethod spot(Pen p, float y) =>\n    p.n += 1\n    chart.point.from_index(bar_index, y)\n'
  it('a point a method works out', () => {
    expect(drawn(`${PEN}if bar_index % 5 == 0\n    line.new(pen.spot(low), pen.spot(high))\n${out('pen.n + close')}`)).toEqual(drawn(`var n = 0\nif bar_index % 5 == 0\n    n += 2\n${out('n + close')}`))
  })
  it('⛔ …but not in an arm, whose lines would run on every bar', () => {
    const r = build(`${V6}${PEN}t = close > open ? line.new(pen.spot(low), pen.spot(high)) : na\n${out('pen.n')}`)
    expect(r.ok).toBe(false)
  })
})

describe('an arm of `?:`', () => {
  it('reads a drawing only where it is taken', () => {
    expect(drawn(`var line l = line.new(na, na, na, na)\nl := bar_index % 4 == 0 ? line.new(bar_index, low, bar_index + 1, high) : l\n${out('bar_index % 4 == 0 ? l.get_price(bar_index + 1) : close')}`))
      .toEqual(drawn(out('bar_index % 4 == 0 ? high : close')))
  })
  it('…so one that would stop the drawings, the price of an upright line, stands in a jump', () => {
    const jumps = []
    const walkIr = (n) => {
      if (!n || typeof n !== 'object') return
      if (!Array.isArray(n) && n.then && /line\.get_price/.test(JSON.stringify(n.then))) jumps.push(n.lazy === true)
      Object.values(n).forEach(walkIr)
    }
    const r = opens(`${V6}var line l = line.new(bar_index, low, bar_index, high)\n${out('close < 0 ? l.get_price(1) : close')}`)
    walkIr(r.ir ?? r.program ?? r)
    expect(jumps).toEqual([true])
  })
  it.each(['kept.push(', 'array.push(kept, ', 'kept.unshift('])('makes the drawing it pushes only where it is taken: %s', (add) => {
    expect(drawn(`var kept = array.new<line>()\n${add}close > open ? line.new(bar_index, low, bar_index + 1, high) : na)\n${out('kept.size() * 1000 + line.all.size()')}`))
      .toEqual(drawn(`var n = 0\nn += close > open ? 1 : 0\n${out('(bar_index + 1) * 1000 + math.min(n, 550)')}`))
  })
  it('may call a helper that keeps nothing', () => {
    opens(`${V5}sty(x) => x == "dotted" ? line.style_dotted : line.style_solid\nt = close > open ? line.new(bar_index, low, bar_index + 5, low, style = sty("dotted")) : na\n`)
  })
  it('⛔ …and not one that does', () => {
    expect(build(`${V5}avg(x) => ta.sma(x, 5)\nt = close > open ? line.new(bar_index, avg(low), bar_index + 5, low) : na\n`).ok).toBe(false)
  })
})

describe('the small forms', () => {
  it('a past read at a place a list holds, in an arm inside a loop', () => {
    const before = 'var spots = array.new_int(4, 2)\narray.set(spots, 1, bar_index % 6)\navg = ta.sma(close, 5)\ns = 0.0\nfor y = 0 to 3\n    '
    expect(drawn(`${before}v = close > open ? avg[array.get(spots, y)] : high[array.get(spots, y)]\n    s += nz(v)\n${out('s')}`))
      .toEqual(drawn(`avg = ta.sma(close, 5)\nk = bar_index % 6\ns = close > open ? nz(avg[2]) + nz(avg[k]) + nz(avg[2]) + nz(avg[2]) : nz(high[2]) + nz(high[k]) + nz(high[2]) + nz(high[2])\n${out('s')}`).map((v) => expect.closeTo(v, 8)))
  })
  it('a list of tables', () => {
    expect(drawn(`var tabs = array.new_table()\ncol = array.from(color.red, color.blue)\ncell(t, int r) =>\n    table.cell(array.get(t, 0), 0, r, "a", bgcolor = array.get(col, r))\nif array.size(tabs) == 0\n    array.push(tabs, table.new(position.top_right, 2, 2))\n    cell(tabs, 1)\n${out('array.size(tabs) + close')}`, V5))
      .toEqual(drawn(out('1 + close')))
  })
  it('a request for a bracket list of one value', () => {
    for (const tf of ['"W"', 'timeframe.period']) {
      expect(drawn(`[a] = request.security(syminfo.tickerid, ${tf}, [ta.atr(3)])\nvar q = array.from(0)\n${out('a + q.size()')}`))
        .toEqual(drawn(`a = request.security(syminfo.tickerid, ${tf}, ta.atr(3))\nvar q = array.from(0)\n${out('a + q.size()')}`))
    }
  })
  it('the bare `ta.vwap` in a request is `ta.vwap(hlc3)`', () => {
    const q = 'var q = array.from(0)\n'
    expect(drawn(`${q}${out('request.security(syminfo.tickerid, "W", ta.vwap) + q.size()')}`)).toEqual(drawn(`${q}${out('request.security(syminfo.tickerid, "W", ta.vwap(hlc3)) + q.size()')}`))
  })
  it('⛔ another symbol\'s bar number is refused for what it is', () => {
    const r = build(`${V6}var q = array.from(0)\n${out('request.security("AMEX:SPY", timeframe.period, bar_index) + q.size()')}`)
    expect(r.ok).toBe(false)
    expect(r.refusal.message).toMatch(/counts from that symbol's first day of trading/)
  })
  it('a method on a yes or no written out', () => {
    const pick = 'method pick(bool b, float x, float y) => b ? x : y\nmethod flip(bool b) => b ? 1 : 2\n'
    expect(drawn(`${pick}${out('true.pick(high, low) - false.pick(high, low) + false.flip()')}`)).toEqual(drawn(out('high - low + 2')))
  })
  it('a comma left at the end of the line above a function', () => {
    expect(drawn(`a = 1,\nf(x) => x + a\n${out('f(close)')}`)).toEqual(drawn(out('close + 1')))
  })
  it.each([['input.bool(false, "r")', 'false'], ['input.string("Off", "r", options = ["On", "Off"]) == "On"', 'false'], ['input.string("On", "r", options = ["On", "Off"]) == "On"', 'true']])(
    'the Keltner range chosen by a setting: %s', (setting, same) => {
      expect(drawn(`flag = ${setting}\n[m, u, l] = ta.kc(close, 20, 1.5, flag)\n${out('u')}`)).toEqual(drawn(`[m, u, l] = ta.kc(close, 20, 1.5, ${same})\n${out('u')}`))
    })
  it.each(['close > open', 'input.string("a", "r") == syminfo.ticker or close > open'])('⛔ …and by nothing that moves: %s', (flag) => {
    expect(paste(`${V6}flag = ${flag}\n[m, u, l] = ta.kc(close, 20, 1.5, flag)\n${out('u')}`, { bars: BARS }).ok).toBe(false)
  })
  it('a date setting written with seconds', () => {
    expect(drawn(`t = input.time(timestamp("15 Aug 2025 09:30:15"), "to")\n${out('t')}`)[0]).toBe(1755250215000)
  })
})
