// @vitest-environment jsdom
// (2026-12-28) A saved JavaScript indicator's table as DOM outside a chart (`indicatorTableDom.js`): the chart's own
// table element, placed in the flow.
import { describe, it, expect } from 'vitest'
import { tableElements, themeAt } from './indicatorTableDom'

const cell = (row, col, text, more = {}) => ({ row, col, props: { text, ...more } })
const RECORDS = [{ id: 'stats', kind: 'table', born: 0, at: 29, props: { position: 'top_right', bgcolor: '#102030' },
  cells: [cell(0, 0, 'Close'), cell(0, 1, '129.00'), cell(1, 0, 'Ticker'), cell(1, 1, 'AAPL', { text_color: '#00FF00' })] }]
const DARK = { fg: '#D1D4DC', bg: '#101014', reason: null }

describe('the table elements', () => {
  it('the run’s cells are drawn by the chart’s table builder, in row order', () => {
    const [el] = tableElements(RECORDS, 30, DARK, document)
    expect(el.tagName).toBe('TABLE')
    expect(el.getAttribute('data-uct-object-table')).toBe('js:stats')
    expect([...el.querySelectorAll('tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent)))
      .toEqual([['Close', '129.00'], ['Ticker', 'AAPL']])
    // what the program named is drawn as named
    expect(el.style.background).toMatch(/rgb\(16, 32, 48\)|#102030/i)
    expect(el.querySelectorAll('td')[3].style.color).toMatch(/rgb\(0, 255, 0\)|#00ff00/i)
  })

  it('⛔ it sits in the flow and its text can be selected: the chart’s corner pin and pointer pass-through are gone', () => {
    const [el] = tableElements(RECORDS, 30, DARK, document)
    expect(el.style.position).toBe('static')
    for (const k of ['left', 'right', 'top', 'bottom', 'transform']) expect(el.style[k]).toBe('')
    expect(el.style.pointerEvents).toBe('auto')
  })

  it('text that named no colour reads on the surface it sits on, light or dark', () => {
    const plain = [{ id: 't', kind: 'table', born: 0, at: 0, props: {}, cells: [cell(0, 0, 'a'), cell(0, 1, 'b')] }]
    const inkOn = (theme) => tableElements(plain, 1, theme, document)[0].querySelector('td').style.color
    const onDark = inkOn(DARK)
    const onLight = inkOn({ fg: '#1A1A1A', bg: '#FFFFFF', reason: null })
    expect(onDark).not.toBe(onLight)
    expect(onLight).toMatch(/rgb\(26, 26, 26\)|#1a1a1a/i)
  })

  it('several tables of one program are each drawn; a table with nothing in it is not', () => {
    const two = [...RECORDS, { id: 'more', kind: 'table', born: 0, at: 0, props: {}, cells: [cell(0, 0, 'x')] },
      { id: 'blank', kind: 'table', born: 0, at: 0, props: {}, cells: [cell(0, 0, '')] }]
    expect(tableElements(two, 30, DARK, document).map((el) => el.getAttribute('data-uct-object-table'))).toEqual(['js:stats', 'js:more'])
  })

  it('⛔ nothing a table: no records, records of another kind', () => {
    expect(tableElements([], 30, DARK, document)).toEqual([])
    expect(tableElements(null, 30, DARK, document)).toEqual([])
    expect(tableElements([{ id: 'l', kind: 'label', born: 0, at: 0, props: { x: 1, y: 2, text: 'hi' } }], 30, DARK, document)).toEqual([])
  })
})

describe('the colours it is drawn against', () => {
  it('the nearest painted background behind the element, and its text colour', () => {
    const outer = document.createElement('div')
    outer.style.backgroundColor = 'rgb(16, 16, 20)'
    const inner = document.createElement('div')
    inner.style.color = 'rgb(209, 212, 220)'
    outer.appendChild(inner)
    document.body.appendChild(outer)
    expect(themeAt(inner)).toEqual({ fg: '#D1D4DC', bg: '#101014', reason: null })
    outer.remove()
  })

  it('⛔ where the page paints none it says none, never a guess', () => {
    const lone = document.createElement('div')
    document.body.appendChild(lone)
    expect(themeAt(lone).bg).toBe(null)
    expect(themeAt(null)).toEqual({ fg: null, bg: null, reason: null })
    lone.remove()
  })
})
