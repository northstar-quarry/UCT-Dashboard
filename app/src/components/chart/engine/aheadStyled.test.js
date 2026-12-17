// (2026-12-16) The part of a line drawn past the newest bar is the line: a member's colour, width, stroke and hide for an
// output reach its continuation ('js:ahead:<output>'), a fill's recoloured shades reach its own ('js:ahead:<fill>:<n>'),
// and neither is listed or styled as one of the script's drawn shapes.
import { describe, it, expect } from 'vitest'
import { aheadKeyOf, aheadSig, familiesIn, withAheadStyled, withObjectsStyled } from './drawnColours'

const line = { id: 'js:ahead:spanA', closed: false, line_color: '#26a69a', line_width: 2, points: [] }
const fill = { id: 'js:ahead:cloud:0', closed: true, line_color: '#00000000', fill_color: '#26a69a33', points: [] }
const own = { id: 'js:path', closed: false, line_color: '#f23645', line_width: 1, points: [] }
const state = () => ({ polylines: [line, fill, own], lines: [] })

describe('aheadKeyOf', () => {
  it('names the output a continuation belongs to, and null for a drawing of the script\'s own', () => {
    expect(aheadKeyOf('js:ahead:spanA')).toBe('spanA')
    expect(aheadKeyOf('js:ahead:cloud:3')).toBe('cloud')
    expect(aheadKeyOf('js:path')).toBeNull()
    expect(aheadKeyOf('ahead:spanA')).toBeNull()
    expect(aheadKeyOf(undefined)).toBeNull()
  })
})

describe('withAheadStyled', () => {
  it('⛔ CONTROL: nothing chosen, nothing changes, and it is the same object', () => {
    const s = state()
    expect(withAheadStyled(s, {}, () => ({ hidden: false, color: null, width: null, style: null }))).toBe(s)
    const none = { polylines: [own] }
    expect(withAheadStyled(none, {}, () => ({ hidden: true }))).toBe(none)
  })
  it('⭐ the member\'s colour, width and stroke for the line are its continuation\'s', () => {
    const out = withAheadStyled(state(), {}, (k) => (k === 'spanA' ? { color: '#ff9800', width: 4, style: 'dashed' } : null))
    expect(out.polylines[0]).toMatchObject({ line_color: '#ff9800', line_width: 4, line_style: 'dashed' })
    expect(out.polylines[1]).toBe(fill)
    expect(out.polylines[2]).toBe(own)
  })
  it('a hidden output\'s continuation is gone; the fill\'s own stays until the fill is hidden', () => {
    const out = withAheadStyled(state(), {}, (k) => ({ hidden: k === 'spanA' }))
    expect(out.polylines.map((p) => p.id)).toEqual(['js:ahead:cloud:0', 'js:path'])
    expect(withAheadStyled(state(), {}, (k) => ({ hidden: k === 'cloud' })).polylines.map((p) => p.id)).toEqual(['js:ahead:spanA', 'js:path'])
  })
  it('a colour changed by name recolours the fill\'s continuation and keeps its transparency', () => {
    const inst = { presentation: { colors: { cloud: { '#26A69A': '#2962FF' }, spanA: { '#26A69A': '#E91E63' } } } }
    const out = withAheadStyled(state(), inst, () => ({}))
    expect(out.polylines[1].fill_color.toLowerCase()).toBe('#2962ff33')
    expect(out.polylines[0].line_color.toLowerCase()).toBe('#e91e63')
  })
})

describe('a continuation is not one of the script\'s drawn shapes', () => {
  it('the settings panel lists only the script\'s own shape colours', () => {
    expect(familiesIn(state()).polyline.colours).toEqual(['#F23645'])
    expect(familiesIn({ polylines: [line, fill] }).polyline).toBeUndefined()
  })
  it('a choice made for drawn shapes leaves the continuation alone, and keeps it in the picture', () => {
    const inst = { presentation: { drawn: { polyline: { hidden: true } } } }
    const out = withObjectsStyled(state(), inst)
    expect(out.polylines.map((p) => p.id).sort()).toEqual(['js:ahead:cloud:0', 'js:ahead:spanA'])
    const wide = withObjectsStyled(state(), { presentation: { drawn: { polyline: { width: 4 } } } })
    expect(wide.polylines.find((p) => p.id === 'js:path').line_width).toBe(4)
    expect(wide.polylines.find((p) => p.id === 'js:ahead:spanA').line_width).toBe(2)
  })
  it('the signature moves with a per-output choice', () => {
    expect(aheadSig({})).toBe('')
    expect(aheadSig({ presentation: { plots: { spanA: { color: '#ff9800' } } } })).not.toBe(aheadSig({ presentation: { plots: { spanA: { color: '#ff9801' } } } }))
  })
})
