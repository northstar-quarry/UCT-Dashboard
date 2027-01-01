// ⭐ (2026-12-15, failure map class 8: settings rows 'Fu1', 'Fl2', 'F1' a member cannot read) an output the script did not
// name is named for a member: a fill by the two edges it shades, a coded key (letters run into digits) by its kind
import { describe, it, expect } from 'vitest'
import { plotsFromScriptMeta } from './jsLane/scriptDrawings.js'

const labels = (outputs) => plotsFromScriptMeta({ outputs, inputs: {} }).plots.filter((p) => !p.hidden || p.fill).map((p) => [p.key, p.label])

describe('an unnamed output gets a name a member reads', () => {
  it('a fill is named by its edges', () => {
    const got = labels({ up: { type: 'line', label: 'Upper band' }, Fu1: { type: 'fill', between: ['up', 'close'] } })
    expect(got).toContainEqual(['Fu1', 'Upper band to close fill'])
  })
  it('a fill between two unnamed coded edges is named by their kinds', () => {
    const got = labels({ l0: { type: 'line' }, l1: { type: 'line' }, F1: { type: 'fill', between: ['l0', 'l1'] } })
    expect(got).toContainEqual(['F1', 'Shaded zone'])
    expect(got).toContainEqual(['l0', 'Line'])
  })
  it('(2026-12-20, picture-D003) a fill between two-letter mixed-case codes never shows the code', () => {
    const got = labels({ Zt: { type: 'line' }, mid: { type: 'line', label: 'Basis' }, F: { type: 'fill', between: ['Zt', 'mid'] } })
    expect(got).toContainEqual(['F', 'Shaded zone'])
    expect(got).toContainEqual(['Zt', 'Line'])
  })
  it('CONTROL: a named output keeps its name, and a short word stays a word', () => {
    const got = labels({ rsi: { type: 'line' }, obv: { type: 'line', label: 'On balance volume' }, upLine: { type: 'line' } })
    expect(got).toEqual([['rsi', 'Rsi'], ['obv', 'On balance volume'], ['upLine', 'Up line']])
  })
  it('(2026-12-20, HL1220 picture-D002 / D003) unlabelled short keys never name a fill; several zones are numbered', () => {
    const got = labels({ ui: { type: 'line' }, uo: { type: 'line' }, np: { type: 'line' }, nn: { type: 'line' },
      F1: { type: 'fill', between: ['ui', 'uo'] }, F2: { type: 'fill', between: ['np', 'nn'] } })
    expect(got).toContainEqual(['F1', 'Shaded zone 1'])
    expect(got).toContainEqual(['F2', 'Shaded zone 2'])
  })
  it('(2027-01-01, relative_strength-031, volume-014) a level at zero is the zero line; any other is its number', () => {
    const got = labels({ z: { type: 'hline', price: 0 }, ob: { type: 'hline', price: 70 } })
    expect(got.map((g) => g[1])).toEqual(['Zero line', 'Level 70'])
  })
  it('CONTROL: keys that are words still name the fill', () => {
    const got = labels({ upper: { type: 'line' }, lower: { type: 'line' }, band: { type: 'fill', between: ['upper', 'lower'] } })
    expect(got).toContainEqual(['band', 'Upper to lower fill'])
  })
})
