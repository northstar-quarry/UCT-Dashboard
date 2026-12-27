// A band shaded by a gradient whose prices or colours change bar by bar. `hist-check-964` and `-965` (NYSE:RDDT, 1D) were read by eye on
// TradingView, a dozen bars wide: the space leading up to a bar is painted by that bar's own prices and colours; it is empty where a price is
// missing, where the two prices are the same, or where neither colour is there; one missing colour is clear black. (2026-12-27)
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'
import { bandColoursFor } from '../../binder.js'
import { bindingKey } from '../../pool.js'
import { fillRuns, gradientSlice, slicePaint } from '../../fillPrimitive.js'

beforeAll(openDoor)
afterAll(closeDoor)
const at = (...p) => path.join(process.cwd(), '..', ...p)
const cap = JSON.parse(fs.readFileSync(at('tests', 'fixtures', 'vendor', 'harness', 'hist-check-964-rddt-1d-2026-12-27.json'), 'utf8'))
const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const N = bars.length
const open = (src) => {
  const p = paste(src, { bars, symbol: { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT', securityType: 'Stock' }, exchangeOf: () => 'NYSE' })
  expect(p.ok, p.reason).toBe(true)
  expect(p.errors).toEqual({})
  return p
}
const source = (n) => fs.readFileSync(at('tools', 'visual_conformance', 'probes', `hist-check-${n}.pine`), 'utf8')
/** each band of a script, in the order written: what it paints on the bars where `bar_index % 4` is 0, 1, 2 and 3 */
const bandsOf = (p, cols = p.cols) => {
  const columns = new Map(Object.entries(cols).map(([k, v]) => [bindingKey('i', k), v]))
  return p.def.plots.filter((x) => x.fill).map((x) => {
    const c = bandColoursFor(x, 'i', columns, N)
    return c === null ? { still: x.fill.gradient || x.fillColor } : [692, 693, 690, 691].map((i) => c[i])
  })
}
const g = (...v) => `gradient|${v.join('|')}`
const [RED, LIME, BLUE, YELLOW, GREEN, CLEAR] = ['#F23645', '#00E676', '#2962FF', '#FDD835', '#4CAF50', 'rgba(0, 0, 0, 0)']

describe('as TradingView painted it', () => {
  it('hist-check-964', () => {
    const bands = bandsOf(open(source(964)))
    expect(bands).toHaveLength(5)
    expect(bands[0]).toEqual([g(10, 0, RED, BLUE), g(6, 4, LIME, YELLOW), g(10, 0, RED, BLUE), g(6, 4, LIME, YELLOW)])
    expect(bands[1]).toEqual([g(25, 15, RED, BLUE), null, g(25, 15, RED, BLUE), g(25, 15, CLEAR, BLUE)])
    expect(bands[2]).toEqual([40, 46, 42, 48].map((top) => g(top, 30, GREEN, `${GREEN}00`)))
    expect(bands[3]).toEqual([null, null, g(55, 65, RED, BLUE), g(55, 65, RED, BLUE)])
    expect(bands[4]).toEqual([RED, LIME, BLUE, YELLOW])
  })
  it('hist-check-965: the gradients', () => {
    const bands = bandsOf(open(source(965)))
    expect(bands).toHaveLength(7)
    expect(bands[3]).toEqual([GREEN, GREEN, RED, GREEN].map((c) => g(55, 45, c, BLUE)))
    expect(bands[4]).toEqual([g(70, 60, RED, BLUE), null, g(70, 60, RED, BLUE), g(70, 60, RED, CLEAR)])
    // (a band between two levels rides behind the bands of the plots)
    expect(bands[6]).toEqual([RED, GREEN, GREEN, GREEN].map((c) => g(85, 75, c, BLUE)))
    expect(bands[5]).toEqual({ still: { topValue: 110, bottomValue: 80, topColor: RED, bottomColor: BLUE } })
  })
  it('hist-check-965: the space after a bar with no colour is filled up to the next coloured bar', () => {
    const p = open(source(965))
    const [a, , c] = p.def.plots.filter((x) => x.fill)
    const columns = new Map(Object.entries(p.cols).map(([k, v]) => [bindingKey('i', k), v]))
    const spans = (x) => fillRuns(p.cols[x.key], p.cols[x.fill.with], bandColoursFor(x, 'i', columns, N), 688, 693).map((r) => [r.from, r.to])
    // red on 690, blue on 692 (and 688, where the window starts): each from the bar before it
    expect(spans(a)).toEqual([[688, 688], [689, 690], [691, 692]])
    // an edge with no value on 689 and 693: nothing leads up to 690
    expect(spans(c)).toEqual([[688, 688], [690, 690], [690, 691], [691, 692]])
  })
})

describe('which scripts it is', () => {
  const V5RED = '#FF5252'
  const V5 = (fill) => `//@version=5\nindicator("t")\nr = ta.rsi(close, 14)\np = plot(r, "r")\nm = plot(50, "m")\n${fill}\n`
  it('prices that move, written in either order of names', () => {
    const p = open(V5('fill(p, m, bottom_value = 50, top_value = math.max(r, 60), bottom_color = color.new(color.red, 100), top_color = color.red)'))
    const top = Math.max(60, p.cols[p.def.plots.find((x) => !x.hidden).key][692])
    expect(bandsOf(p)[0][0]).toBe(g(top, 50, V5RED, `${V5RED}00`))
  })
  it('prices below zero, written and read', () => {
    expect(bandsOf(open(V5('fill(p, m, -r, -5, color.red, color.blue)')))[0][0]).toMatch(/^gradient\|-\d+\.\d+\|-5\|/)
  })
  it('one written once for every bar stays on the page, with no column of its own', () => {
    const p = open(V5('fill(p, m, 100, 50, color.red, color.new(color.red, 100))'))
    expect(p.def.compute.kind).toBe('ast')
    expect(bandsOf(p)).toEqual([{ still: { topValue: 100, bottomValue: 50, topColor: V5RED, bottomColor: `${V5RED}00` } }])
  })
  it('a gradient hidden by its author is nothing, and one with an argument nobody reads here is named', () => {
    expect(bandsOf(open(V5('fill(p, m, r, 50, color.red, color.blue, display = display.none)')))).toEqual([])
    const p = open(V5('fill(p, m, r, 50, color.red, color.blue, fillgaps = true)\nvar int k = 0\nif close > open\n    k := k + 1\nplot(k)'))
    expect(bandsOf(p)).toEqual([])
    expect(p.built.notes.map((x) => x.note).join(' ')).toMatch(/`fill` \(line 6\) is not drawn: it writes `fillgaps`/)
  })
  it('a solid band whose colour the page cannot read is read by the run', () => {
    const [band] = bandsOf(open(V5('fill(p, m, color.from_gradient(r, 0, 100, color.red, close > open ? color.lime : color.aqua))')))
    expect(new Set(band).size).toBe(4)
    expect(band.every((c) => /^#[0-9A-F]{6}/.test(c))).toBe(true)
  })
})

describe('one bar\'s paint', () => {
  it('nothing where a price is missing, the prices are the same, or neither colour is there', () => {
    expect(gradientSlice(NaN, 1, RED, BLUE)).toBe(null)
    expect(gradientSlice(2, NaN, RED, BLUE)).toBe(null)
    expect(gradientSlice(2, 2, RED, BLUE)).toBe(null)
    expect(gradientSlice(2, 1, null, null)).toBe(null)
    expect(gradientSlice(2, 1, null, BLUE)).toBe(g(2, 1, CLEAR, BLUE))
  })
  it('on the canvas: a vertical gradient between the two prices; a plain colour as it is; nothing where a price has no pixel', () => {
    const made = []
    const ctx = { createLinearGradient: (...a) => { const s = []; made.push([a, s]); return { addColorStop: (...x) => s.push(x) } } }
    const y = (v) => 100 - v
    expect(slicePaint(ctx, RED, y)).toBe(RED)
    slicePaint(ctx, g(-2.5, 10, RED, CLEAR), y)
    expect(made).toEqual([[[0, 102.5, 0, 90], [[0, RED], [1, CLEAR]]]])
    expect(slicePaint(ctx, g(2, 1, RED, BLUE), () => null)).toBe(null)
  })
})

describe('a line that is switched off', () => {
  it('keeps no script on the page: it draws nothing there or in the run', () => {
    const p = open(`//@version=5
indicator("t")
on = false
r = ta.rsi(close, 14)
p = plot(r, "r")
m = plot(50, "m")
fill(p, m, r, 50, color.red, color.blue)
plot(on ? ta.sma(r, 9) : na, "a")
`)
    // (the page hides it, and the run draws a line with no value on any bar)
    expect(p.built.translation.outputs.find((o) => o.title === 'a').hidden).toBe(true)
    expect(p.def.compute.kind).toBe('runtime')
    expect(bandsOf(p)[0][0]).toMatch(/^gradient\|/)
  })
})
