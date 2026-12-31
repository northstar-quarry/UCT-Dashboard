// @vitest-environment jsdom
// (2026-12-30) A table taller than its chart stands in blocks side by side (`objectTableFold.js`), and says what it cannot show.
import { describe, it, expect } from 'vitest'
import { foldPlan, foldTall, headerFirst } from '../objectTableFold'

const ROW = 20
const WIDTH = 200
/** A table of `rows`, laid out by a stand-in that gives every row 20 px and the panel 10 px around them. */
function tableOf(rows, { own = true } = {}) {
  const root = document.createElement('div')
  root.innerHTML = `<table data-uct-object-table="1" ${own ? 'data-uct-table-name="Board"' : ''}><tbody>${
    rows.map((r) => `<tr>${r.map((c) => `<td style="padding:3px 6px">${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`
  const el = root.firstChild
  Object.defineProperty(el, 'offsetHeight', { get: () => el.querySelectorAll('tr').length * ROW + 10 })
  Object.defineProperty(el, 'offsetWidth', { get: () => WIDTH })
  for (const tr of el.querySelectorAll('tr')) Object.defineProperty(tr, 'offsetHeight', { value: ROW })
  return { root, el }
}
const words = (el) => [...el.querySelectorAll('tr')].map((tr) => [...tr.children].map((td) => td.textContent))
const BOARD = [['Symbol', '5-day'], ...Array.from({ length: 10 }, (_, i) => [`S${'ABCDEFGHIJ'[i]}`, `+${i}.5%`])]

describe('a table taller than its chart', () => {
  it('TF1 ⭐ stands in two blocks with its header over each, every row once, in order down each block', () => {
    const { root, el } = tableOf(BOARD)
    foldTall(root, 160, 900)                       // 144 px of room: the header and five rows
    expect(words(el)[0]).toEqual(['Symbol', '5-day', 'Symbol', '5-day'])
    expect(words(el)[1]).toEqual(['SA', '+0.5%', 'SF', '+5.5%'])
    expect(words(el)).toHaveLength(6)
    expect(el.textContent).not.toMatch(/more rows/)
  })
  it('TF2 ⭐ on a chart too narrow for two it shows what fits and says how many it does not', () => {
    const { root, el } = tableOf(BOARD)
    foldTall(root, 160, 300)
    expect(words(el)).toHaveLength(6)              // the header, four rows and the sentence: 130 px, never past the chart
    expect(words(el).at(-1)).toEqual(['6 more rows: make the chart bigger to see them'])
  })
  it('TF3 a bigger chart puts the table back as it was built', () => {
    const { root, el } = tableOf(BOARD)
    const indents = () => [...el.querySelectorAll('td')].map((td) => td.style.paddingLeft)
    const before = indents()
    foldTall(root, 160, 900)
    foldTall(root, 160, 300)
    foldTall(root, 600, 900)
    expect(words(el)).toEqual(BOARD)
    expect(indents()).toEqual(before)
    expect(el.hasAttribute('data-uct-table-folded')).toBe(false)
  })
  it('TF4 one that fits, one pasted from Pine and one with a cell merged down are left alone', () => {
    const fits = tableOf(BOARD.slice(0, 4))
    foldTall(fits.root, 160, 900)
    expect(words(fits.el)).toEqual(BOARD.slice(0, 4))
    const pine = tableOf(BOARD, { own: false })
    foldTall(pine.root, 160, 900)
    expect(words(pine.el)).toEqual(BOARD)
    const merged = tableOf(BOARD)
    merged.el.querySelector('td').rowSpan = 2
    foldTall(merged.root, 160, 900)
    expect(words(merged.el)).toEqual(BOARD)
  })
  it('TF5 a header is a word over numbers; a table of plain rows repeats nothing', () => {
    expect(headerFirst(BOARD)).toBe(true)
    expect(headerFirst(BOARD.slice(1))).toBe(false)
    expect(headerFirst([['a', 'b'], ['c', 'd'], ['e', 'f']])).toBe(false)
    const { root, el } = tableOf(BOARD.slice(1))
    foldTall(root, 130, 900)
    expect(words(el)[0]).toEqual(['SA', '+0.5%', 'SF', '+5.5%'])
  })
  it('TF6 the plan is arithmetic: four blocks at the most, and nothing where nothing was measured', () => {
    const rowHeights = Array(41).fill(20)
    expect(foldPlan({ rowHeights, headed: true, height: 830, width: 100, roomH: 130, roomW: 5000 })).toEqual({ blocks: 4, per: 4, shown: 16 })
    expect(foldPlan({ rowHeights, headed: true, height: 830, width: 100, roomH: 830, roomW: 5000 })).toBe(null)
    expect(foldPlan({ rowHeights: rowHeights.map(() => 0), headed: true, height: 0, width: 0, roomH: 130, roomW: 5000 })).toBe(null)
  })
})
