// app/src/components/chart/engine/asDrawn.test.js
//
// The no-choice option of a style row names what the output's author declared, and only that.
import { describe, it, expect } from 'vitest'
import { SCRIPT_SIGNAL_SIZE, asDrawnLabel, declaredDotSizeWord, dotSizeOptions, declaredShapeWord, declaredPositionWord,
  declaredLineStyleWord, declaredLineWidthWord, declaredOpacityWord } from './asDrawn'
import { DOT_SIZE_OPTIONS, dotPlotsOf } from './instanceControls'
import { MARKER_SHAPES, MARKER_POSITIONS } from './defSchema'
import { MARKER_SIZE, definitionFromScript } from '../builder/authoring/jsScriptAnswer'
import { markerShapeWord, markerPositionWord } from './asDrawn'

const script = (outputs) => definitionFromScript({ source: 'indicator({})' }, { name: 'T', pane: 'price', inputs: {}, outputs }, { id: 'u_asdrawn01' })
const sizeOf = (def) => declaredDotSizeWord(def, dotPlotsOf(def))

describe('the size a marker is declared at, in words', () => {
  it('the house size for a script signal is the one the script lane hands in', () => {
    expect(SCRIPT_SIGNAL_SIZE).toBe(MARKER_SIZE)
  })

  it('a script marker made small reads Small, and the other two options become steps away from it', () => {
    const def = script({ buy: { type: 'marker', label: 'Buy', position: 'below', shape: 'triangleUp', size: 0.8 } })
    expect(sizeOf(def)).toBe('Small')
    expect(dotSizeOptions(DOT_SIZE_OPTIONS, def, dotPlotsOf(def))).toEqual([['small', 'Smaller'], ['medium', 'As drawn: Small'], ['large', 'Larger']])
  })

  it.each([[0.5, 'Tiny'], [1, 'Normal'], [2, 'Huge'], [0.65, '0.65×'], [3, '3×']])('size %s reads %s', (size, word) => {
    expect(sizeOf(script({ a: { type: 'marker', size } }))).toBe(word)
  })

  it('CONTROL: a script marker that names no size keeps the plain three words', () => {
    const def = script({ buy: { type: 'marker', label: 'Buy', position: 'below', shape: 'triangleUp' } })
    expect(dotPlotsOf(def)[0].marker.size).toBe(MARKER_SIZE)
    expect(sizeOf(def)).toBe('')
    expect(dotSizeOptions(DOT_SIZE_OPTIONS, def, dotPlotsOf(def))).toBe(DOT_SIZE_OPTIONS)
  })

  it('CONTROL: outputs at different sizes, a marker with no size, and no markers at all name nothing', () => {
    expect(sizeOf(script({ a: { type: 'marker', size: 0.8 }, b: { type: 'marker', size: 2 } }))).toBe('')
    expect(sizeOf(script({ a: { type: 'marker', size: 0.8 }, b: { type: 'marker', text: 'Hi' } }))).toBe('')
    expect(sizeOf(script({ a: { type: 'line' } }))).toBe('')
    expect(declaredDotSizeWord({ plots: [] }, [{ key: 'd', style: 'markers', width: 3 }])).toBe('')
  })

  it('two markers at one named size share it', () => {
    expect(sizeOf(script({ a: { type: 'marker', size: 0.8 }, b: { type: 'marker', size: 0.8 } }))).toBe('Small')
  })

  it('outside the script lane 1.5 is a size its author chose, so it is named', () => {
    const dots = [{ key: 'm', style: 'markers', marker: { shape: 'circle', size: 1.5 } }]
    expect(declaredDotSizeWord({ compute: { kind: 'ast' } }, dots)).toBe('Large')
    expect(declaredDotSizeWord({ compute: { kind: 'script' } }, dots)).toBe('')
  })
})

describe('a marker\'s shape and place, a line\'s stroke, width and opacity', () => {
  it('every glyph and place the chart draws has a word', () => {
    for (const s of MARKER_SHAPES) expect(markerShapeWord(s), s).not.toBe('')
    for (const p of MARKER_POSITIONS) expect(markerPositionWord(p), p).not.toBe('')
    expect(markerShapeWord('star')).toBe('')
    expect(markerShapeWord('constructor')).toBe('')
  })

  it('reads the declared glyph and place of a script marker', () => {
    const def = script({ buy: { type: 'marker', position: 'below', shape: 'triangleUp' }, sell: { type: 'marker', position: 'above', shape: 'diamond' } })
    const [buy, sell] = dotPlotsOf(def)
    expect([declaredShapeWord(buy), declaredPositionWord(buy)]).toEqual(['Triangle up', 'Below bar'])
    expect([declaredShapeWord(sell), declaredPositionWord(sell)]).toEqual(['Diamond', 'Above bar'])
  })

  it('CONTROL: a marker at a price or at the pane edge names no place', () => {
    const def = script({ a: { type: 'marker', position: 'value', shape: 'circle' }, b: { type: 'marker', position: 'top', shape: 'circle' } })
    const [a, b] = dotPlotsOf(def)
    expect(declaredPositionWord(a)).toBe('')
    expect(declaredPositionWord(b)).toBe('')
    expect(declaredShapeWord(a)).toBe('Circle')
  })

  it('reads a line\'s declared stroke and width, and nothing for what it does not declare', () => {
    const def = script({ ma: { type: 'line', width: 3, lineStyle: 'dashed' }, plain: { type: 'line' }, hist: { type: 'histogram' } })
    const by = Object.fromEntries(def.plots.map((p) => [p.key, p]))
    expect([declaredLineStyleWord(by.ma), declaredLineWidthWord(by.ma)]).toEqual(['Dashed', '3px'])
    expect(declaredLineStyleWord(by.plain)).toBe('')
    expect(declaredLineWidthWord(by.plain)).toBe(`${by.plain.width}px`)
    expect(declaredLineWidthWord(by.hist)).toBe('')
    expect(declaredLineWidthWord({ key: 'x', style: 'line', width: '$w' })).toBe('')
    expect(declaredLineStyleWord({ key: 'x', style: 'line', lineStyle: '$s' })).toBe('')
  })

  it('reads a declared opacity as a percentage, and nothing out of range', () => {
    expect(declaredOpacityWord({ opacity: 0.5 })).toBe('50%')
    expect(declaredOpacityWord({})).toBe('')
    expect(declaredOpacityWord({ opacity: 4 })).toBe('')
    expect(declaredOpacityWord(null)).toBe('')
  })

  it('the bare words stand where no value is known', () => {
    expect(asDrawnLabel('')).toBe('As drawn')
    expect(asDrawnLabel('Dashed')).toBe('As drawn: Dashed')
  })
})
