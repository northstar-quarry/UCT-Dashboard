// app/src/components/chart/engine/runtime/__tests__/colourBesideARequest.test.js
//
// ─── A FUNCTION HANDED A TIMEFRAME AND A COLOUR TOGETHER ────────────────────────────────────────────────────────────
//
// `pivot_levels(timeframe, len, color, style)`, called once for each timeframe a member may switch on: the copy made for its request has
// to know which parameter is a colour. Each is held to the same script with the function written out by hand.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { closeDoor, openDoor, paste } from './memberDoorRun.js'

vi.setConfig({ testTimeout: 120000 })
beforeEach(openDoor)
afterEach(closeDoor)

const cap = JSON.parse(readFileSync(resolve(__dirname, '../../../../../../../tests/fixtures/vendor/harness/hist-check-661-rddt-1d-2026-12-25.json'), 'utf8'))
const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const HEAD = `//@version=5
indicator("t", overlay = true, max_lines_count = 500)
color c1 = input.color(color.green, "")
string t1 = input.timeframe("W", "")
int l1 = input.int(5, "")
int see = input.int(80, "")
string st = input.string("Dashed", "", ["Solid", "Dashed"])
rq(tf, e) =>
    a = barstate.isrealtime ? 1 : 0
    b = barstate.isrealtime ? 0 : 1
    x = request.security(syminfo.tickerid, tf, e[a])[b]
    x
var seen = array.new_float()   // (a script the bar-by-bar engine runs)
seen.push(close)
plot(seen.sum() / seen.size())
`
const drawn = (src) => {
  const r = paste(HEAD + src, { bars, symbol: { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT' } })
  expect(r.ok, r.reason).toBe(true)
  expect(r.errors).toEqual({})
  return r.objects.live.filter((o) => o.family === 'line').map((o) => [o.props.x1, o.props.y1, o.props.x2, o.props.color, o.props.style])
}
const body = (value, ink, len) => `    float p = rq(${value})
    if not na(p) and (na(p[1]) or p != p[1])
        m = line.new(bar_index[${len}], p, last_bar_index, p, color = color.new(${ink}, see))
        m.set_style(style)
`
const style = (word) => `    style = switch ${word}\n        "Solid" => line.style_solid\n        "Dashed" => line.style_dashed\n`

it.each([
  ['a price', (len) => `high[${len}]`],
  ['a pivot, whose length is handed in too', (len) => `(not na(ph) ? high[${len}] : na)`],
])('%s', (_, value) => {
  const pivot = (len) => `    bool ph = not na(ta.pivothigh(${len}, ${len}))\n`.replace('bool ph = not na(', 'float ph = (')
  const f = `f(timeframe, len, color, stl) =>\n${style('stl')}${pivot('len')}${body(`timeframe, ${value('len')}`, 'color', 'len')}`
  const got = drawn(`${f}f(t1, l1, c1, st)\nf("M", 3, color.red, "Solid")`)
  const out = (tf, len, ink, stl) => `if true\n${style(stl)}${pivot(len)}${body(`${tf}, ${value(len)}`, ink, len)}`
  const root = (tf, len, ink, stl, n) => out(tf, len, ink, stl).split('\n').slice(1).map((l) => l.slice(4)).join('\n').replace(/\b(p|ph|style|m)\b(?!\()/g, `$1${n}`)
    .replace(new RegExp(`set_style${n}`, 'g'), 'set_style').replace(new RegExp(`line\\.style${n}`, 'g'), 'line.style')
  const want = drawn(`${root('t1', 'l1', 'c1', 'st', 1)}\n${root('"M"', '3', 'color.red', '"Solid"', 2)}`)
  expect(want.length).toBeGreaterThan(8)
  expect(got).toEqual(want)
  expect(new Set(got.map((l) => l[3])).size).toBe(2)
})
