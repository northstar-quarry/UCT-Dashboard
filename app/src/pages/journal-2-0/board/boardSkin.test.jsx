// The Journal board's look (the 2026-12-09 polish pass): what a board asks of the shared widget views, and that a
// note's embedded widget (no `board`) is drawn as before. Asserted by the DOM drawn, never by component state.
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import NumberView from '../components/notebook/widgets/builtViews/NumberView'
import TableView from '../components/notebook/widgets/builtViews/TableView'
import ListView from '../components/notebook/widgets/builtViews/ListView'
import BarView from '../components/notebook/widgets/builtViews/BarView'
import LineView from '../components/notebook/widgets/builtViews/LineView'
import { signedValue } from '../components/notebook/widgets/builtViews/builtModel'
import EngineWidget, { lineRoom } from './EngineWidget'

const M = (label, fmt, unit = 'trades', kind = 'sum') => ({ label, unit, kind, fmt })
const BASE = { sourceKey: 'closed_trades', title: 'w', share: false, rangeLabel: 'Last 90 days', count: 28 }
const NUM = { ...BASE, view: 'number', measures: [M('Trades', 'count'), M('Net P&L', 'money')], value: { v1: 28, n1: 28, s1: '', v2: 120, n2: 28, s2: '', n: 28 } }
const ROWS = [
  { label: 'VCP', label2: null, v1: 1500, n1: 20, s1: '', v2: 20, n2: 20, s2: '', n: 20 },
  { label: 'Flag', label2: null, v1: -200, n1: 4, s1: '', v2: 4, n2: 4, s2: '', n: 4 },
]
const TWO = [M('Net P&L', 'money'), M('Trades', 'count')]
const valueOf = (text) => screen.getByText(text)

describe('colour is on signed numbers only (a board)', () => {
  it('signedValue: a figure written with its sign is toned, a plain one is not', () => {
    expect(signedValue({ text: '+$120.00', value: 120 })).toBe(120)
    expect(signedValue({ text: '-0.4R', value: -0.4 })).toBe(-0.4)
    expect(signedValue({ text: '28', value: 28 })).toBeNull()
    expect(signedValue({ text: '50.0%', value: 0.5 })).toBeNull()
    expect(signedValue({ text: 'no data', value: null })).toBeNull()
  })

  it('a count takes no colour on a board; a signed amount does', () => {
    const { unmount } = render(<NumberView params={NUM} board />)
    const count = valueOf('28').className
    const money = valueOf('+$120.00').className
    expect(money).not.toBe(count)                  // the amount carries the up tone, the count does not
    unmount()
    render(<NumberView params={NUM} />)
    expect(valueOf('28').className).toBe(money)    // a note's embed colours both, as it always has
  })

  it('a table on a board leaves its count column plain', () => {
    render(<TableView params={{ ...BASE, view: 'table', measures: TWO, value: {}, rows: ROWS }} board />)
    expect(valueOf('20').className).toBe('')
    expect(valueOf('+$1,500.00').className).not.toBe('')
  })

  it('a list on a board writes a missing value dim, not bright', () => {
    const rows = [{ label: 'SHOP', label2: null, v1: 130, n1: 1, s1: '', v2: null, n2: 0, s2: '', n: 1 }]
    const p = { ...BASE, view: 'list', measures: [M('Net P&L', 'money'), M('R', 'r')], value: {}, rows }
    const { unmount } = render(<ListView params={p} board />)
    const dim = valueOf('no data').className
    unmount()
    render(<ListView params={p} />)
    expect(valueOf('no data').className).not.toBe(dim)
  })
})

describe('a lone figure does not repeat its frame title', () => {
  const one = { ...BASE, view: 'number', measures: [M('Win rate', 'pct', 'decisive', 'rate')], value: { v1: 0.5, n1: 28, s1: '', n: 28 } }
  it('the label that equals the title is kept for a screen reader, not drawn as a second heading', () => {
    const { unmount } = render(<NumberView params={one} title="Win rate" board />)
    const hidden = screen.getByText('Win rate').className
    unmount()
    render(<NumberView params={one} title="Something else" board />)
    expect(screen.getByText('Win rate').className).not.toBe(hidden)
  })
  it('two figures keep both labels even when one equals the title', () => {
    render(<NumberView params={NUM} title="Trades" board />)
    expect(screen.getByText('Trades').className).toBe(screen.getByText('Net P&L').className)
  })
})

describe('charts on a board', () => {
  const bar = { ...BASE, view: 'bar', measures: [M('Net P&L', 'money')], value: {}, rows: ROWS }
  const labelX = (c) => Number(c.querySelector('text[text-anchor="end"]').getAttribute('x'))
  it('the bar label column is as wide as its longest label, so the bars get the room', () => {
    const board = labelX(render(<BarView params={bar} width={600} board />).container)
    const note = labelX(render(<BarView params={bar} width={600} />).container)
    expect(note).toBe(180)                         // 30% of the width, as a note's embed has always drawn it
    expect(board).toBeLessThan(60)
    expect(board).toBeGreaterThanOrEqual(40)
  })

  const line = { ...BASE, view: 'line', measures: [M('Net P&L', 'money')], value: {}, series: ROWS.map((r, i) => ({ ...r, label: `2026-10-0${i + 1}` })) }
  const svg = (c) => c.querySelector('[data-testid="built-line-view"]')
  it('a line chart is as tall as its host asks, never shorter than its standing height', () => {
    expect(svg(render(<LineView params={line} width={600} height={320} />).container).getAttribute('height')).toBe('320')
    expect(svg(render(<LineView params={line} width={600} height={90} />).container).getAttribute('height')).toBe('190')
    expect(svg(render(<LineView params={line} width={600} />).container).getAttribute('height')).toBe('190')
  })
  it('a single series carries its fill on a board only', () => {
    expect(render(<LineView params={line} width={600} board />).container.querySelectorAll('[data-area]').length).toBe(1)
    expect(render(<LineView params={line} width={600} />).container.querySelectorAll('[data-area]').length).toBe(0)
  })
})

describe('EngineWidget draws its views as a board', () => {
  it('passes the board look and the frame title down', () => {
    render(<EngineWidget card={{ payload: { ...NUM, measures: [M('Trades', 'count')], value: { v1: 28, n1: 28, s1: '', n: 28 } } }} title="Trades" />)
    const { className } = valueOf('28')
    render(<NumberView params={{ ...NUM, measures: [M('Trades', 'count')], value: { v1: 28, n1: 28, s1: '', n: 28 } }} />)
    expect(screen.getAllByText('28')[1].className).not.toBe(className)   // the plain view tones it; the board does not
    expect(screen.getAllByText('Trades')[0].className).not.toBe(screen.getAllByText('Trades')[1].className)
  })
})

describe('how tall a board draws a line chart', () => {
  it('the frame body less its padding and less what else the widget draws', () => {
    expect(lineRoom(318, [190], 190)).toBe(300)                    // the chart alone: all of the room
    expect(lineRoom(318, [214, 40, 18], 190)).toBe(300 - 24 - 40 - 18 - 16)   // a legend in its block, two notes, two gaps
    expect(lineRoom(120, [190, 400], 190)).toBe(0)                 // no room: the chart keeps its standing height
  })
})
