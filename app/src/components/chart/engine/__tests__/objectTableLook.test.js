// (2026-12-12, lane V) A table of UCT's own lanes sits on a panel when it names none, and a Pine script's never does.
import { describe, it, expect } from 'vitest'
import { textSizePx } from '../objectCanvas.js'
import { toRenderState } from '../objectRenderState.js'
import { contrastRatio } from '../oklab.js'
import { backdrop, READABLE } from '../objectTextContrast.js'
import { tablePanelOn, drawsHouseTable } from '../objectTableLook.js'
import { setInstanceTablePanel } from '../instanceControls'

const DARK = { fg: '#706b5e', bg: '#17181a' }
const LIGHT = { fg: '#555555', bg: '#ffffff' }
const bars = [1, 2].map((i) => ({ t: 86400 * i, o: 1, h: 2, l: 0.5, c: 1, v: 1 }))
const draw = (cells, { theme = DARK, panel = true, props = {}, pineVersion } = {}) => toRenderState(
  [{ id: 1, family: 'table', createdBar: 0, props, cells }], { bars, tf: 'D', theme, pineVersion, tablePanel: panel }).tables[0]
const cell = (row, props, col = 0) => ({ row, col, props: { text: 'x', ...props } })
const js = { id: 'j', compute: { kind: 'script', source: '' } }
const formula = { id: 'f', compute: { kind: 'ast' }, meta: {} }
const pine = { id: 'p', compute: { kind: 'ast' }, meta: { recurrenceOrigin: 'pine' } }

describe('a table that names no background', () => {
  for (const [name, theme] of [['dark', DARK], ['light', LIGHT]]) {
    it(`sits on the chart's own colour and reads there (${name})`, () => {
      const t = draw([cell(0, {}), cell(1, { text_color: 'chart.fg_color' })], { theme })
      expect(t.bgcolor).toBe(`${theme.bg.toUpperCase()}EB`)
      for (const c of t.cells) expect(contrastRatio(c.text_color, backdrop([t.bgcolor], theme))).toBeGreaterThanOrEqual(READABLE)
    })
  }
  it('a colour, a background and a size it names are drawn as named', () => {
    const t = draw([cell(0, { text_color: '#26A69A', bgcolor: '#FFEB3B', text_size: 'large' })], { props: { bgcolor: '#1E222D' } })
    expect([t.bgcolor, t.cells[0].text_color, t.cells[0].bgcolor, t.cells[0].text_size]).toEqual(['#1E222D', '#26A69A', '#FFEB3B', 'large'])
  })
  it('names sit left and numbers right, unless the table says where', () => {
    const t = draw([cell(0, {}, 0), cell(0, {}, 1), cell(1, { text_halign: 'center' }, 1)])
    expect(t.cells.map((c) => c.text_halign)).toEqual(['left', 'right', 'center'])
  })
  it('a long table writes a step smaller (12 px), a very long one small (10 px), a short one as it is', () => {
    const rows = (n) => Array.from({ length: n }, (_, i) => cell(i, i === 0 ? { text_size: 'normal' } : {}))
    expect(draw(rows(9)).cells.map((c) => c.text_size).slice(0, 2)).toEqual(['normal', 'auto'])
    expect(draw(rows(15)).cells[1].text_size).toBe('auto')
    expect(draw(rows(16)).cells.map((c) => c.text_size).slice(0, 2)).toEqual(['normal', 'small'])
    expect(textSizePx('auto', 'boxTable')).toBe(12)                            // the size word the step writes in
    expect(draw(rows(4)).cells[1].text_size).toBeUndefined()
  })
  it('turned off, it is drawn exactly as before', () => {
    const t = draw([cell(0, {})], { panel: false })
    expect([t.bgcolor, t.cells[0].text_color]).toEqual(['transparent', '#363A45'])
  })
})

describe('whose table', () => {
  it("a formula's and a JavaScript indicator's, never a Pine script's", () => {
    expect([js, formula, pine].map(drawsHouseTable)).toEqual([true, true, false])
    expect(tablePanelOn(pine, {})).toBe(false)
  })
  it('the member turns it off and on again, and only the off is stored', () => {
    const cs = { indicatorInstances: [{ instanceId: 'a', defId: 'j' }] }
    const off = setInstanceTablePanel(cs, 'a', false)
    expect(off.indicatorInstances[0].presentation).toEqual({ tablePanel: false })
    expect(tablePanelOn(js, off.indicatorInstances[0])).toBe(false)
    expect(setInstanceTablePanel(off, 'a', true)).toEqual(cs)
    expect(tablePanelOn(js, cs.indicatorInstances[0])).toBe(true)
  })
})
