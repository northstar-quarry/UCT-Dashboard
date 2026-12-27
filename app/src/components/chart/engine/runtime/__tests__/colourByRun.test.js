// A colour the page's own reader cannot work out is worked out by the run, bar by bar; and a style's transparency (`transp`, or the
// version's default) goes on the bars whose colour has none of its own. `hist-check-958` (Pine 4, NYSE:RDDT, 1D): in the background
// and in a line, `color.new(color.red, 50)` is drawn at 50 beside `color.red` at 90. (2026-12-27)
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'
import { COLOUR_FNS, COLOUR_STYLE_FADE, hexToPacked } from '../colours.js'
import { packedThemeColour } from '../../objectTheme.js'

beforeAll(openDoor)
afterAll(closeDoor)
const at = (...p) => path.join(process.cwd(), '..', ...p)
const cap = JSON.parse(fs.readFileSync(at('tests', 'fixtures', 'vendor', 'harness', 'hist-check-958-rddt-1d-2026-12-27.json'), 'utf8'))
const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const open = (src, o = {}) => {
  const p = paste(src, { bars, symbol: { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT', securityType: 'Stock' }, exchangeOf: () => 'NYSE', ...o })
  expect(p.ok, p.reason).toBe(true)
  expect(p.errors).toEqual({})
  return p
}
const column = (p, mode) => Array.from(p.cols[mode.replace('column:', '')])
/** a packed colour's own transparency, 0 to 100 */
const own = (v) => (Number.isNaN(v) ? null : Math.round(((v >>> 24) / 255) * 100))
const V4 = (body) => `//@version=4\nstudy("t")\n${body}`

describe('hist-check-958, as TradingView painted it', () => {
  const p = () => open(fs.readFileSync(at('tools', 'visual_conformance', 'probes', 'hist-check-958.pine'), 'utf8'))
  it('the background: 50 where the colour says 50, the default 90 where it says nothing', () => {
    const [paint] = p().def.paints
    const k = column(p(), paint.colorIndex || paint.colorMode)
    const seen = k.map((v) => (paint.colorPalette ? paint.colorPalette[v] : v))
    expect([seen[3], seen[13]]).toEqual(['#FF525280', '#FF52521A'])
  })
})

describe('a paint, a band and a line take it only where the colour has none', () => {
  const up = bars.findIndex((b) => b.c > b.o); const down = bars.findIndex((b) => b.c < b.o)
  const pair = (seen) => [own(seen[up]), own(seen[down])]
  it.each([
    ['a background, by default', V4('bgcolor(close > open ? color.new(color.aqua, 80) : color.red)'), [80, 90]],
    ['a background, written', V4('bgcolor(close > open ? color.new(color.aqua, 80) : color.red, transp = 40)'), [80, 40]],
    ['a background in version 1', 'study("t")\nbgcolor(close > open ? color(aqua, 80) : red)', [80, 90]],
    ['bars have no default', V4('barcolor(close > open ? color.new(color.aqua, 80) : color.red)'), [80, 0]],
    ['bars have no default in a run either', V4('var int seen = 0\nif close > open\n    seen := seen + 1\nplot(array.size(array.new_float(seen)))\nbarcolor(close > open ? color.new(color.aqua, 80) : color.red)'), [80, 0]],
    ['version 5 has none', '//@version=5\nindicator("t")\nvar float s = 0\ns := s + 1\nplot(s)\nbgcolor(close > open ? color.new(color.aqua, 80) : color.red)', [80, 0]],
  ])('%s', (_, src, want) => {
    const p = open(src)
    const paint = p.def.paints[0]
    if (p.def.compute.kind === 'runtime') expect(pair(column(p, paint.colorMode))).toEqual(want)
    else expect([paint.colorUp, paint.colorDown].map((c) => (c.length > 7 ? Math.round(100 - (parseInt(c.slice(7), 16) / 255) * 100) : 0))).toEqual(want)
  })
  it.each([['by default', '', [50, 90]], ['written', ', transp = 70', [50, 70]]])('a band, %s', (_, more, want) => {
    const p = open(V4(`a = plot(close)\nb = plot(open)\nfill(a, b, color = close > open ? color.new(color.red, 50) : color.green${more})`))
    const band = p.def.plots.find((x) => x.fill).fill
    expect(pair(column(p, band.colorMode))).toEqual(want)
  })
  it('a line whose transparency is a setting: the member\'s own number, and the colour\'s own where it has one', () => {
    const src = V4('t = input(66)\nplot(close, color = close > open ? color.new(color.red, 20) : color.lime, transp = t)')
    const of = (inputs) => { const p = open(src, { inputs }); return pair(column(p, p.def.plots[0].colorMode)) }
    expect(of(undefined)).toEqual([20, 66])
    expect(of((def) => ({ [def.inputs.find((i) => i.default === 66).key]: 30 }))).toEqual([20, 30])
  })
  it('a chart theme colour takes it, and one with its own keeps it', () => {
    const fade = COLOUR_FNS[COLOUR_STYLE_FADE].fn
    expect(fade([packedThemeColour('chart.fg_color'), 40])).toBe(packedThemeColour('chart.fg_color@40'))
    expect(fade([packedThemeColour('chart.fg_color@10'), 40])).toBe(packedThemeColour('chart.fg_color@10'))
    expect(fade([hexToPacked('#FF0000'), 40])).not.toBe(hexToPacked('#FF0000'))
  })
})

describe('a line whose colour the page cannot read is drawn by the run', () => {
  const V5 = (body) => `//@version=5\nindicator("t")\n${body}`
  const GRADIENTS = V5('b = ta.rsi(close, 14)\nc = b >= 50 ? color.from_gradient(b, 50, 100, #0AFF00, #FF2900) : color.from_gradient(b, 0, 49, #0000FF, #0AFF00)\nplot(b, "B", c)')
  it('a choice between two gradients', () => {
    const p = open(GRADIENTS)
    expect(p.def.compute.kind).toBe('runtime')
    expect(p.def.plots[0].colorMode).toMatch(/^column:/)
    const seen = column(p, p.def.plots[0].colorMode)
    expect(new Set(seen.filter((v) => !Number.isNaN(v))).size).toBeGreaterThan(250)
  })
  it('CONTROL: one gradient is the page\'s own, and stays there', () => {
    expect(open(V5('b = ta.rsi(close, 14)\nplot(b, "B", color.from_gradient(b, 0, 100, #0000FF, #0AFF00))')).def.compute.kind).toBe('ast')
  })
  it('⛔ where the run would draw another picture, the page keeps the script and says the colour is not read', () => {
    const p = open(`${GRADIENTS}\nplotcandle(open, high, low, close, "K", c, c, bordercolor = c)`)   // (candles the run draws as lines)
    expect(p.def.compute.kind).toBe('ast')
    expect(p.built.rows[0].colorWithheld.code).toBe('pine:colour-unread')
  })
})
