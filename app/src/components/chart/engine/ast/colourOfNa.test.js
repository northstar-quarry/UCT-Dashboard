// app/src/components/chart/engine/ast/colourOfNa.test.js
//
// The rule is `hist-check-102` to `-105`'s (`runtime/__tests__/colourReadings.test.js` compares them bar by bar); here: which parameters and
// names of a script hold a written `na`, and what each lane does with them.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { writtenNaColours } from './colourOfNa.js'
import { lexPine } from './pine.js'
import { paste, walk, openDoor, closeDoor } from '../runtime/__tests__/memberDoorRun.js'
import { objectReaderFor } from '../objectColumns.js'
import { evaluateObjects } from '../objectRuntime.js'

const BARS = walk(5, 30)
const of = (...lines) => { const { at, held, typed } = writtenNaColours(lexPine(lines.join('\n')).tokens); return { ...(typed ? { typed } : {}), at: Object.fromEntries([...at].map(([k, v]) => [k, [...v]])), held: [...held] } }

beforeAll(openDoor)
afterAll(closeDoor)

describe('which parameters reach `color.new`, and which names hold a written `na`', () => {
  it.each([
    ['a parameter without a type', ['f(c, t) => color.new(c, t)', 'x = f(color(na), 50)'], { at: { f: [0] }, held: ['c'] }],
    ['`na` given by name', ['f(t, c) => color.new(c, t)', 'x = f(50, c = na)'], { at: { f: [1] }, held: ['c'] }],
    ['the parameter\'s own default', ['f(t, c = na) => color.new(c, t)', 'x = f(50)'], { at: { f: [1] }, held: ['c'] }],
    ['a second name for it', ['f(c) =>', '    d = c', '    color.new(d, 50)', 'x = f(color(na))'], { at: { f: [0] }, held: ['c', 'd'] }],
    ['through a second function', ['f(c) => color.new(c, 50)', 'g(a, b) =>', '    f(b)', 'x = g(1, color(na))'], { at: { f: [0], g: [1] }, held: ['b'] }],
    ['a parameter with a type', ['f(color c) => color.new(c, 50)', 'x = f(na)'], { typed: true, at: {}, held: [] }],
    ['… and its default', ['f(color c = na) => color.new(c, 50)', 'x = f()'], { typed: true, at: {}, held: [] }],
    ['a colour that is no written `na`', ['f(c) => color.new(c, 50)', 'x = f(color.red)', 'y = na(close)'], { at: { f: [0] }, held: [] }],
    ['the line after the function is not its body', ['f(c) => c', 'c = color.new(color.red, 50)', 'x = f(color(na))'], { at: {}, held: [] }],
    ['a name without a type', ['x = color(na)', 'y = color.new(x, 50)'], { at: {}, held: ['x'] }],
    ['a name with one, or one given a colour later', ['color x = na', 'z = color(na)', 'z := color.red', 'y = color.new(x, 50)'], { at: {}, held: [] }],
  ])('%s', (_n, lines, want) => { expect(of(...lines)).toEqual(want) })
})

describe('the same rule in the lane that draws the objects', () => {
  const box = (v, colour, ...head) => {
    const r = paste([`//@version=${v}`, 'indicator("t", overlay = true)', ...head, `var box b = box.new(bar_index, high, bar_index + 1, low, border_color = #112233, bgcolor = ${colour})`, 'plot(close)'].join('\n'), { bars: BARS })
    expect(r.ok, r.reason).toBe(true)
    const reader = r.objects ? null : objectReaderFor(r.def, BARS, { tf: 'D', newestBarIsForming: false, historyFromListing: true })
    const live = r.objects ? r.objects.live : reader ? [...evaluateObjects(reader.program, { barCount: BARS.length, readNode: reader.readNode, readTime: (i) => BARS[i].t, readUnknown: reader.readUnknown }).live] : []
    return live.map((o) => o.props.bgcolor)
  }
  const NOTHING = ['#00000000']
  const BLACK = ['#00000080']
  it.each([
    [6, 'color.new(na, 50)', NOTHING], [6, 'color.new(color(na), 50)', NOTHING], [6, 'color.new(color.new(na, 50), 20)', NOTHING],
    [5, 'color.new(na, 50)', BLACK], [5, 'color.new(color(na), 50)', BLACK],
    [6, 'color.new(never, 50)', BLACK, 'color never = na'], [5, 'color.new(never, 50)', BLACK, 'color never = na'],
  ])('v%i %s', (v, colour, want, ...head) => { expect(box(v, colour, ...head)).toEqual(want) })
  it('a box whose colour is a name that holds a written `na` is not drawn', () => {
    expect(box(6, 'color.new(x, 50)', 'x = color(na)')).toEqual([])
    expect(box(5, 'color.new(x, 50)', 'x = color(na)')).toEqual(BLACK)
    // (`f(na)` where the parameter is `color c` is black, `hist-check-105` a4: this lane puts the argument in the parameter's place, so the run draws it)
    expect(box(6, 'f(na)', 'f(color c) => color.new(c, 50)')).toEqual(BLACK)
  })
})

describe('the same rule in the lane that draws the plots', () => {
  const plot = (v, colour, ...head) => { const r = paste([`//@version=${v}`, 'indicator("t")', ...head, `plot(close, color = ${colour})`].join('\n'), { bars: BARS }); expect(r.ok, r.reason).toBe(true); const [p] = r.def.plots; return p.colorPalette || [p.color, p.opacity] }
  it('an arm that is `na` is black at the transparency, and nothing without one', () => {
    for (const v of [5, 6]) {
      expect(plot(v, 'color.new(cut, 50)', 'cut = close > open ? #112233 : na')).toEqual(['#112233', '#000000'])
      expect(plot(v, 'cut', 'cut = close > open ? #112233 : na')).toEqual(['#112233', 'rgba(0, 0, 0, 0)'])
      expect(plot(v, 'color.new(never, 50)', 'color never = na')).toEqual(['#00000080', undefined])
    }
  })
})
