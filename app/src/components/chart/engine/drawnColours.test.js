// Every colour an indicator draws, changed on one chart (`drawnColours.js`).
import { describe, it, expect } from 'vitest'
import { guidesStyled, coloursOfPlot, coloursSaid, computedColours, drawnSig, familiesIn, nameOfColour, paintsOf, withDrawnColours, withObjectsStyled, withPaintColours } from './drawnColours'
import { setInstanceDrawn, setInstanceDrawnColor } from './instanceControls'
import { columnColorsForPlot, packedPointColour } from './pool'

const G = '#089981'
const R = '#F23645'
const inst = (presentation) => ({ instanceId: 'i1', presentation })
const cs = (presentation) => ({ indicatorInstances: [{ instanceId: 'i1', defId: 'u_1', inputs: {}, ...(presentation ? { presentation } : {}) }] })
const pres = (x) => x.indicatorInstances[0].presentation

describe('the name of a colour', () => {
  it('is the colour without its transparency; none has no name', () => {
    expect(nameOfColour('#08998140')).toEqual({ name: G, alpha: '40' })
    expect(nameOfColour('rgba(8, 153, 129, 0.5)').name).toBe(G)
    expect([nameOfColour('transparent'), nameOfColour('#08998100'), nameOfColour(null), nameOfColour('$color')]).toEqual([null, null, null, null])
  })
})

describe('what the panel lists', () => {
  it('⭐ a rule\'s colours, a palette\'s, a blend\'s ends, a cloud\'s, a level line\'s: every one no setting declares', () => {
    expect(coloursOfPlot({ key: 'a', colorMode: 'column:x', colorUp: G, colorDown: R, color: '#111111' }).map((c) => [c.from, c.label])).toEqual([[G, 'Color when true'], [R, 'Color otherwise']])
    expect(coloursOfPlot({ key: 'a', colorMode: 'column:x', colorPalette: [G, '#787B86'] }).map((c) => c.label)).toEqual(['Color 1', 'Color 2'])
    expect(coloursOfPlot({ key: 'a', colorMode: 'column:x', colorGradient: { from: '#BBDEFB', to: '#0D47A1' } }).map((c) => c.label)).toEqual(['Color at the low end', 'Color at the high end'])
    expect(coloursOfPlot({ key: 'a', $refs: { color: 'c' }, color: '#111111', fill: { with: 'b', colorMode: 'column:x', colorUp: G, colorDown: R } }).map((c) => c.label)).toEqual(['Fill when true', 'Fill otherwise'])
    expect(coloursOfPlot({ key: 'l', style: 'hlines', color: '#787B86' })).toEqual([{ from: '#787B86', colour: '#787B86', label: 'Color' }])
  })
  it('a fill declared on an output that draws no line: the fill\'s colours, not the line\'s', () => {
    const p = { key: 'g', hidden: true, color: '#111111', fillColor: `${G}55`, fill: { with: 'h' } }
    expect(coloursOfPlot(p).map((c) => [c.from, c.label])).toEqual([[G, 'Fill']])
    expect(coloursOfPlot({ ...p, fillColor: undefined, fill: { with: 'h', colorMode: 'column:c', colorPacked: {} } }, [G]).map((c) => c.from)).toEqual([G])
  })
  it('⛔ never one a setting already declares', () => {
    expect(coloursOfPlot({ key: 'a', color: G, $refs: { color: 'c' } })).toEqual([])
    expect(coloursOfPlot({ key: 'a', colorMode: 'column:x', colorUp: G, colorDown: R, $refs: { colorUp: 'u', colorDown: 'd' } })).toEqual([])
  })
  it('backgrounds and bar colours by their own titles; a script\'s drawn objects by family, a blend cut at a few', () => {
    expect(paintsOf({ paints: [{ kind: 'bgcolor', title: 'Signal background', colorMode: 'column:x', colorUp: R, colorDown: 'transparent' }, { kind: 'barcolor', color: G }] }))
      .toEqual([{ id: 'paint:0', kind: 'bgcolor', name: 'Signal background', colours: [{ from: R, colour: R, label: 'Color when true' }] },
        { id: 'paint:1', kind: 'barcolor', name: 'Bar colors', colours: [{ from: G, colour: G, label: 'Color' }] }])
    const many = Array.from({ length: 30 }, (_, i) => ({ color: `#0000${(i + 16).toString(16)}` }))
    expect(familiesIn({ labels: [{ color: G, textcolor: '#FFFFFF' }, { color: G }], fills: many })).toEqual({ label: { colours: [G, '#FFFFFF'], more: 0 },
      linefill: { colours: many.slice(0, 8).map((r) => r.color.toUpperCase()), more: 22 } })
  })
})

describe('a colour a script\'s own setting stands for', () => {
  it('is not listed twice: by the value the setting holds now, without its transparency', () => {
    const def = { inputs: [{ key: 'script_up', type: 'color', default: G, fromSource: true }, { key: 'c', type: 'color', default: R }] }
    expect([...coloursSaid(def, {})]).toEqual([G])
    expect([...coloursSaid(def, { script_up: '#0000FF80' })]).toEqual(['#0000FF'])
    expect([...coloursSaid(null, {})]).toEqual([])
  })
})

describe('how it is drawn', () => {
  const mine = inst({ colors: { a: { [G]: '#0000FF' }, 'paint:1': { [R]: '#FFFF0080' }, label: { [G]: '#0000FF' } }, drawn: { box: { hidden: true }, line: { width: 3 } } })
  it('⭐ the chosen colour replaces the author\'s everywhere in that thing, each keeping its own transparency', () => {
    const p = withDrawnColours({ key: 'a', colorMode: 'column:x', colorPalette: [G, `${G}40`, R], fill: { colorUp: G } }, mine)
    expect(p.colorPalette).toEqual(['#0000FF', '#0000FF40', R])
    expect(p.fill.colorUp).toBe('#0000FF')
    expect(withPaintColours({ colorUp: `${R}40` }, mine, 1).colorUp).toBe('#FFFF0080')   // a pick that states its own transparency
    expect(withPaintColours({ colorUp: R }, mine, 0)).toEqual({ colorUp: R })
  })
  it('⛔ with no choice every object is the very same one', () => {
    const plot = { key: 'a', colorUp: G }
    const state = { labels: [{ color: G }] }
    expect(withDrawnColours(plot, inst(undefined))).toBe(plot)
    expect(withObjectsStyled(state, inst({ dotSize: 'large' }))).toBe(state)
    expect(drawnSig(inst({ dotSize: 'large' }))).toBe('')
  })
  it('drawn objects: recoloured, hidden, widened; a hidden line still holds up the fill between two of them', () => {
    const state = { lines: [{ id: 1, color: G, width: 1 }], boxes: [{ bgcolor: G }], labels: [{ color: `${G}CC`, textcolor: R }], fills: [{ a: 1, b: 2, color: G }], tables: [] }
    const out = withObjectsStyled(state, mine)
    expect(out).toEqual({ ...state, lines: [{ id: 1, color: G, width: 3 }], boxes: [], labels: [{ color: '#0000FFCC', textcolor: R }] })
    expect(withObjectsStyled(state, inst({ drawn: { line: { hidden: true } } })).lines).toEqual([{ id: 1, color: 'transparent', width: 1 }])
    expect(drawnSig(mine)).not.toBe('')
  })
  it('a colour the script computes bar by bar is recorded when it is drawn, and recoloured there', async () => {
    const p = withDrawnColours({ key: 'a', colorPacked: {} }, mine)
    expect([p.colorPacked.recolour(`${G}80`), p.colorPacked.recolour(R)]).toEqual(['#0000FF80', R])
    expect(computedColours('i1').a).toEqual([G, R])
    expect(coloursOfPlot({ key: 'a', colorPacked: {}, $refs: { color: 'c' } }, computedColours('i1').a).map((c) => c.from)).toEqual([G, R])
  })
})

describe('a bar whose colour the script computed, as the chart paints it', () => {
  const green40 = 0x66819908   // the script's own packed colour, 0xTTBBGGRR: the green at 40 percent transparency
  const plan = (i) => columnColorsForPlot(withDrawnColours({ key: 'a', colorMode: 'column:c', colorPacked: {} }, i)).packed
  it('⭐ in the chosen colour with the bar\'s own transparency, and the plan\'s signature says it changed', () => {
    const own = plan(inst({ colors: { b: { [G]: '#0000FF' } } }))
    const picked = plan(inst({ colors: { a: { [G]: '#0000FF' } } }))
    expect(packedPointColour(own, green40)).toBe(`${G}99`)
    expect(packedPointColour(picked, green40)).toBe('#0000FF99')
    expect(picked.sig).not.toBe(own.sig)
  })
})

describe('the lines across a pane', () => {
  it('switched off, widened, dashed and recoloured on one chart; none chosen, as drawn', () => {
    const g = { key: 'lv', style: 'hlines', levels: [70, 30], color: '#787B86', width: 1, lineStyle: 'dashed' }
    expect(guidesStyled([g], inst({ drawn: { lv: { hidden: true } } }))).toEqual([])
    expect(guidesStyled([g], inst({ drawn: { lv: { width: 3, style: 'dotted' } }, colors: { lv: { '#787B86': '#0000FF' } } })))
      .toEqual([{ ...g, width: 3, lineStyle: 'dotted', color: '#0000FF' }])
    expect(guidesStyled([g], inst(undefined))).toEqual([g])
  })
})

describe('the writers', () => {
  it('one colour of one thing on one chart; the author\'s colour back leaves nothing stored', () => {
    const a = setInstanceDrawnColor(cs(), 'i1', 'paint:0', R, '#0000ff')
    expect(pres(a)).toEqual({ colors: { 'paint:0': { [R]: '#0000FF' } } })
    const b = setInstanceDrawnColor(a, 'i1', 'a', G, '#00FF00')
    expect(pres(setInstanceDrawnColor(b, 'i1', 'paint:0', R, R))).toEqual({ colors: { a: { [G]: '#00FF00' } } })
    expect(pres(setInstanceDrawnColor(a, 'i1', 'paint:0', R, null))).toBeUndefined()
    for (const bad of [['gone', 'a', G, '#00FF00'], ['i1', '', G, '#00FF00'], ['i1', 'a', 'green', '#00FF00'], ['i1', 'a', G, 'blue']]) expect(setInstanceDrawnColor(a, ...bad)).toBe(a)
  })
  it('a Look\'s one colour for the line gives way to the newer pick', () => {
    expect(pres(setInstanceDrawnColor(cs({ plots: { a: { color: '#111111', opacity: 0.5 } } }), 'i1', 'a', G, '#0000FF')))
      .toEqual({ plots: { a: { opacity: 0.5 } }, colors: { a: { [G]: '#0000FF' } } })
  })
  it('hidden and width, and back', () => {
    const a = setInstanceDrawn(setInstanceDrawn(cs(), 'i1', 'line', 'hidden', true), 'i1', 'line', 'width', 2)
    expect(pres(a)).toEqual({ drawn: { line: { hidden: true, width: 2 } } })
    expect(pres(setInstanceDrawn(setInstanceDrawn(a, 'i1', 'line', 'hidden', null), 'i1', 'line', 'width', null))).toBeUndefined()
    expect(setInstanceDrawn(a, 'i1', 'line', 'width', 9)).not.toBe(a)
    expect(setInstanceDrawn(a, 'i1', 'line', 'colour', 1)).toBe(a)
  })
})
