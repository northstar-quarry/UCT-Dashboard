// The Journal board's look (the 2026-12-09 polish pass): what a board asks of the shared widget views, and that a
// note's embedded widget (no `board`) is drawn as before. Asserted by the DOM drawn, never by component state.
import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import CompareView from '../components/notebook/widgets/builtViews/CompareView'
import { ColumnsView } from './DayViews'
import NumberView from '../components/notebook/widgets/builtViews/NumberView'
import TableView from '../components/notebook/widgets/builtViews/TableView'
import ListView from '../components/notebook/widgets/builtViews/ListView'
import BarView from '../components/notebook/widgets/builtViews/BarView'
import LineView, { H_MIN_BOARD } from '../components/notebook/widgets/builtViews/LineView'
import TableAlt from '../components/notebook/widgets/builtViews/TableAlt'
import { signedValue, periodText, spansYears, dayLabel, boardModel, sayOnce, tableModelOf } from '../components/notebook/widgets/builtViews/builtModel'
import EngineWidget, { lineRoom } from './EngineWidget'
import { WIDGET_LIST, rowNameOf } from './widgetRegistry'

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
    const dim = screen.getByLabelText('no data').parentElement.className    // drawn as a dash, read as "no data"
    expect(screen.getByLabelText('no data').textContent).toBe('—')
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
  it('of two figures only the one the title already names goes unnamed; the other keeps its name', () => {
    render(<NumberView params={NUM} title="Trades" board />)
    expect(screen.getByText('Trades').className).toMatch(/altCaption/)
    expect(screen.getByText('Net P&L').className).toMatch(/metricLabel/)
  })
})

describe('charts on a board', () => {
  const bar = { ...BASE, view: 'bar', measures: [M('Net P&L', 'money')], value: {}, rows: ROWS }
  const labelX = (c) => Number(c.querySelector('text[text-anchor="end"]').getAttribute('x'))
  // where the bars begin: the left end of the one that reaches furthest left (a loss runs left of zero)
  const plotX = (c) => Math.min(...[...c.querySelectorAll('rect[data-measure]')].map(b => Number(b.getAttribute('x'))))
  it('the bar label column is as wide as its longest label, so the bars get the room', () => {
    const board = plotX(render(<BarView params={bar} width={600} board />).container)
    const note = labelX(render(<BarView params={bar} width={600} />).container)
    expect(note).toBe(180)                         // 30% of the width, as a note's embed has always drawn it
    expect(board).toBeLessThan(80)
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
    const areas = [...render(<LineView params={line} width={600} board />).container.querySelectorAll('[data-area]')]
    expect(areas.map(a => a.getAttribute('data-area'))).toEqual(['up', 'down'])   // the same run, cut at zero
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
    expect(lineRoom(318, [190], 190)).toBe(302)                    // the chart alone: all of the room (the body's own 4 and 12 px of padding)
    expect(lineRoom(318, [214, 40, 18], 190)).toBe(302 - 24 - 40 - 18 - 16)   // a legend in its block, two notes, two gaps
    expect(lineRoom(120, [190, 400], 190)).toBe(0)                 // no room: the chart keeps its standing height
  })
})

describe('a period reads as a person writes it (a board)', () => {
  it('periodText: a day, a month, and what it leaves alone', () => {
    expect(periodText('2026-10-23')).toBe('Oct 23')
    expect(periodText('2026-10-03', true)).toBe('Oct 3, 2026')
    expect(periodText('2026-10')).toBe('Oct 2026')
    expect(periodText('2024-02-29')).toBe('Feb 29')            // a real leap day
    for (const odd of ['2026-13-01', '2026-02-30', '2026-00-10', '2026-W41', 'VCP', '', '2026-10-23T10:00']) expect(periodText(odd)).toBe(odd)
    expect(periodText(null)).toBeNull()
    expect(spansYears(['2026-12-30', '2027-01-02'])).toBe(true)
    expect(spansYears(['2026-01-02', '2026-12-30', 'VCP'])).toBe(false)
  })

  it('a day in a list says its year only when it is not the year the answer was made in', () => {
    expect(dayLabel('2027-01-05', '2027-01-06T15:00:00Z')).toBe('Jan 5')
    expect(dayLabel('2026-12-30', '2027-01-06T15:00:00Z')).toBe('Dec 30, 2026')
    expect(dayLabel('2026-12-30')).toBe('Dec 30')                 // an answer that does not say when it was made
    expect(dayLabel('VCP', '2027-01-06T15:00:00Z')).toBe('VCP')
    const rows = ['2027-01-05', '2026-12-30', '2026-12-28'].map((label2, i) => ({ ...ROWS[0], label: `S${i}`, label2 }))
    const list = { ...BASE, view: 'table', measures: [M('Net P&L', 'money')], value: {}, rows }
    const said = asOf => boardModel(tableModelOf({ ...list, asOf }), { ...list, asOf }).rows.map(r => r.label2)
    expect(said('2027-01-06T15:00:00Z')).toEqual(['Jan 5', 'Dec 30, 2026', 'Dec 28, 2026'])
    expect(said('2028-01-06T15:00:00Z')).toEqual(['Jan 5, 2027', 'Dec 30, 2026', 'Dec 28, 2026'])
    expect(said(undefined)).toEqual(['Jan 5, 2027', 'Dec 30, 2026', 'Dec 28, 2026'])
  })

  it('a board\'s line writes its dates short, with the year only when the line spans two; a note\'s does not', () => {
    const line = (labels) => ({ ...BASE, view: 'line', measures: [M('Net P&L', 'money')], value: {}, series: labels.map((label, i) => ({ ...ROWS[0], label, v1: i * 10 })) })
    const a = render(<LineView params={line(['2026-10-01', '2026-10-02', '2026-10-03'])} width={400} board />)
    expect(screen.getByText('Oct 1')).toBeTruthy()
    expect(screen.getByText('Oct 3')).toBeTruthy()
    a.unmount()
    const b = render(<LineView params={line(['2026-12-30', '2026-12-31', '2027-01-02'])} width={400} board />)
    expect(screen.getByText('Dec 30, 2026')).toBeTruthy()
    expect(screen.getByText('Jan 2, 2027')).toBeTruthy()
    b.unmount()
    render(<LineView params={line(['2026-10-01', '2026-10-02', '2026-10-03'])} width={400} />)
    expect(screen.getByText('2026-10-01')).toBeTruthy()
    expect(screen.queryByText('Oct 1')).toBeNull()
  })
})

describe('the remaining views on a board', () => {
  it('compare: a count is plain on a board and a signed amount keeps its tone', () => {
    const cmp = { ...NUM, view: 'compare', compare: { v1: 20, n1: 20, s1: '', v2: 80, n2: 20, s2: '', n: 20 }, compareLabel: 'the period before' }
    const { unmount, container } = render(<CompareView params={cmp} board />)
    const count = valueOf('28').className
    expect(valueOf('+$120.00').className).not.toBe(count)
    const bars = c => [...c.querySelectorAll('svg > rect:first-child')].map(b => b.getAttribute('class'))
    const now = [...container.querySelectorAll('i:not([data-then])')].map(b => b.getAttribute('data-dir'))
    expect(now).toEqual(expect.arrayContaining([null, 'up']))   // the count's bar is plain, the amount's is toned
    expect(container.querySelector('[data-change]').className).toBe('')   // eight more trades is not good news or bad
    unmount()
    const note = render(<CompareView params={cmp} />)
    expect(new Set(bars(note.container)).size).toBe(1)
    expect(valueOf('28').className).not.toBe(count)             // a note's embed tones it, as it always has
  })

  it('a goal widget says its "set a goal" hint once, and any other widget still shows its notice', () => {
    const hint = 'Set a monthly goal in your account settings to see progress.'
    const goal = { ...BASE, view: 'progress', measures: [M('Net P&L', 'money')], value: { v1: 11, n1: 2, s1: '', n: 2 }, targetLabel: 'Monthly goal', notice: hint }
    const a = render(<EngineWidget card={{ payload: goal }} />)
    expect(screen.getAllByText(hint)).toHaveLength(1)
    a.unmount()
    render(<EngineWidget card={{ payload: { ...NUM, notice: hint } }} />)
    expect(screen.getAllByText(hint)).toHaveLength(1)
  })
  it('a goal widget with no goal set is the figure and the hint: no line names a goal that is not there', () => {
    const goal = { ...BASE, view: 'progress', measures: [M('Net P&L', 'money')], value: { v1: 11, n1: 22, s1: '', n: 22 }, targetLabel: 'Monthly goal', target: null, notice: 'Set a monthly goal to see progress.' }
    render(<EngineWidget card={{ payload: goal }} />)
    const drawn = screen.getByTestId('built-progress-view')
    expect(drawn.textContent).not.toContain('Monthly goal')
    expect(drawn.textContent).toMatch(/22 trades$/)
    expect(drawn.textContent).not.toContain('from 22')
  })

  it('columns: dates read short, and the column under the pointer or the keyboard is written out', () => {
    const days = { ...BASE, view: 'bar', measures: [M('Net P&L', 'money')], value: {}, rows: ROWS.map((r, i) => ({ ...r, label: `2026-10-0${i + 1}` })) }
    const { container } = render(<ColumnsView params={days} />)
    expect(screen.getByText('Oct 1')).toBeTruthy()
    expect(screen.getByText('Oct 2')).toBeTruthy()
    expect(screen.queryByTestId('columns-readout')).toBeNull()
    const cols = container.querySelectorAll('[data-testid="columns-view"] [role="group"] > div')
    fireEvent.pointerEnter(cols[1])
    expect(screen.getByTestId('columns-readout').textContent).toBe('Oct 2 -$200.00')
    expect(screen.getByTestId('columns-readout').querySelector('b').getAttribute('data-dir')).toBe('down')
    fireEvent.pointerLeave(cols[1])
    expect(screen.queryByTestId('columns-readout')).toBeNull()
    fireEvent.focus(cols[0])
    expect(screen.getByTestId('columns-readout').textContent).toBe('Oct 1 +$1,500.00')
    fireEvent.blur(cols[0])
    expect(screen.queryByTestId('columns-readout')).toBeNull()
  })
})

describe('one figure alone takes the room (a board)', () => {
  it('marks a lone figure on a board only, never two figures and never a note\'s embed', () => {
    const one = { ...NUM, measures: [M('Trades', 'count')], value: { v1: 28, n1: 28, s1: '', n: 28 } }
    const lone = () => screen.getByTestId('built-number-view').hasAttribute('data-lone')
    const a = render(<NumberView params={one} board />); expect(lone()).toBe(true); a.unmount()
    const b = render(<NumberView params={NUM} board />); expect(lone()).toBe(false); b.unmount()
    render(<NumberView params={one} />); expect(lone()).toBe(false)
  })
})

describe('found by the all-widgets sweep (2026-12-10)', () => {
  const MONTHS = { ...BASE, view: 'bar', measures: [M('Net P&L', 'money'), M('Win rate', 'pct', 'decisive', 'rate')], value: {},
    rows: [{ label: '2026-09', label2: null, v1: -155.5, n1: 5, s1: '', v2: 0.6, n2: 5, s2: '', n: 5, drill: { split: '2026-09' } },
      { label: '2026-10', label2: null, v1: 200, n1: 11, s1: '', v2: 0.4, n2: 11, s2: '', n: 11, drill: { split: '2026-10' } }] }

  it('boardModel: a period row reads short in its label and first cell, keeps its drill, and other rows are untouched', () => {
    const raw = tableModelOf(MONTHS)
    const m = boardModel(raw)
    expect(m.rows.map(r => r.label)).toEqual(['Sep 2026', 'Oct 2026'])
    expect(m.rows[0].cells[0].text).toBe('Sep 2026')
    expect(m.rows[0].cells[1].text).toBe(raw.rows[0].cells[1].text)
    expect(m.rows[0].drill).toBe(raw.rows[0].drill)
    const setups = tableModelOf({ ...MONTHS, rows: ROWS })
    expect(boardModel(setups).rows[0]).toBe(setups.rows[0])
  })
  it('boardModel: a row named for a tag reads as words, and is still found by the tag', () => {
    const p = { ...MONTHS, def: { split: { by: 'emotion' } }, rows: ['calm', 'fomo', 'over_confident', 'No feeling tagged'].map(label => ({ ...ROWS[0], label })) }
    const m = boardModel(tableModelOf(p), p)
    expect(m.rows.map(r => r.label)).toEqual(['Calm', 'FOMO', 'Over confident', 'No feeling tagged'])
    expect(m.rows.map(r => r.cells[0].text)).toEqual(['Calm', 'FOMO', 'Over confident', 'No feeling tagged'])
    expect(m.rows[1].drill).toEqual({ label: 'fomo' })
    // a setup is the member's own word: it stays as they wrote it
    const own = { ...p, def: { split: { by: 'setup' } } }
    expect(boardModel(tableModelOf(own), own).rows[0].label).toBe('calm')
  })
  it('boardModel: under "Trading plan" a row does not say the heading again, and is still found by its whole name', () => {
    const names = ['Linked to a trading plan', 'No trading plan linked']
    const p = { ...MONTHS, def: { split: { by: 'plan_linked' } }, rows: names.map(label => ({ ...ROWS[0], label })) }
    const m = boardModel(tableModelOf(p), p)
    expect(m.rows.map(r => r.label)).toEqual(['Linked', 'None linked'])
    expect(m.rows.map(r => r.cells[0].text)).toEqual(['Linked', 'None linked'])
    expect(m.rows.map(r => r.drill)).toEqual(names.map(label => ({ label })))
    // the same words in a column of the member's own stay as they wrote them
    const own = { ...p, def: { split: { by: 'setup' } } }
    expect(boardModel(tableModelOf(own), own).rows[0].label).toBe(names[0])
  })

  it('a board\'s table, bars and list name a month "Sep 2026"; a note\'s embed keeps the label as captured', () => {
    const a = render(<TableView params={MONTHS} board />); expect(screen.getByText('Sep 2026')).toBeTruthy(); a.unmount()
    const b = render(<BarView params={MONTHS} width={500} board />); expect(screen.getAllByText('Oct 2026').length).toBeGreaterThan(0); b.unmount()
    const c = render(<ListView params={{ ...MONTHS, view: 'list' }} board />); expect(screen.getByText('Sep 2026')).toBeTruthy(); c.unmount()
    render(<TableView params={MONTHS} />); expect(screen.getByText('2026-09')).toBeTruthy(); expect(screen.queryByText('Sep 2026')).toBeNull()
  })

  it('a board\'s table heads a counted column by what it counts, the number alone under it; a note\'s embed keeps "(n)"', () => {
    const heads = c => [...c.querySelectorAll('th')].map(t => t.textContent)
    const a = render(<TableView params={MONTHS} board />)
    expect(heads(a.container)).toContain('Trades'); expect(heads(a.container).some(h => h.endsWith('(n)'))).toBe(false)
    const at = heads(a.container).indexOf('Trades')
    for (const tr of a.container.querySelectorAll('tbody tr')) expect(tr.children[at].textContent).toMatch(/^\d+$/)
    a.unmount()
    const b = render(<TableAlt params={MONTHS} board />)
    expect(heads(b.container)).toContain('Trades'); b.unmount()
    const c = render(<TableView params={MONTHS} />)
    expect(heads(c.container).some(h => h.endsWith('(n)'))).toBe(true); expect(heads(c.container)).not.toContain('Trades')
  })

  it('a board\'s table has one count column: a figure made from fewer trades says so in its tooltip', () => {
    const heads = c => [...c.querySelectorAll('th')].map(t => t.textContent)
    const ms = [M('Trades', 'count', 'trades', 'count'), M('Win rate', 'pct', 'decisive', 'rate'), M('Average', 'money', 'trades', 'average')]
    const row = (label, n, d) => ({ label, label2: null, v1: n, n1: n, s1: '', v2: 0.5, n2: d, s2: '', v3: 10, n3: n, s3: '', n })
    const T = rows => ({ ...BASE, view: 'table', measures: ms, value: {}, rows })
    const a = render(<TableView params={T([row('EP', 5, 5), row('VCP', 8, 8)])} board />)
    expect(heads(a.container)).toEqual(['Group', 'Trades', 'Win rate', 'Average']); expect(a.container.querySelectorAll('tbody tr')[0].children).toHaveLength(4); a.unmount()
    const b = render(<TableView params={T([row('EP', 5, 4), row('VCP', 8, 8)])} board />)
    expect(heads(b.container)).toEqual(['Group', 'Trades', 'Win rate', 'Average']); expect(b.container.innerHTML).toMatch(/from 4 decisive trades/); b.unmount()
    const c = render(<TableView params={T([row('EP', 5, 5)])} />); expect(c.container.querySelectorAll('th')).toHaveLength(6)
  })

  it('a board\'s bars never draw a count beside money: the count is said next to the figure, and a lone count is one plain colour', () => {
    const two = { ...BASE, view: 'bar', value: {}, measures: [M('Net P&L', 'money'), M('Trades', 'count', 'trades', 'count')],
      rows: [{ label: 'Chased', label2: null, v1: -2655.59, n1: 3, s1: '', v2: 3, n2: 3, s2: '', n: 3 }, { label: 'Late', label2: null, v1: 120, n1: 1, s1: '', v2: 1, n2: 1, s2: '', n: 1 }] }
    const bars = c => c.container.querySelectorAll('[data-testid="built-bar-view"] rect[class*="bar"], [data-testid="built-bar-view"] path[class*="bar"]')
    const a = render(<BarView params={two} width={600} board />)
    expect(a.container.textContent).toContain('3 trades'); expect(a.container.textContent).toContain('1 trade')
    const onBoard = bars(a).length; a.unmount()
    const b = render(<BarView params={two} width={600} />); expect(bars(b).length).toBeGreaterThan(onBoard); b.unmount()
    const count = { ...two, measures: [two.measures[1]], rows: two.rows.map(r => ({ ...r, v1: r.v2, n1: r.n2 })) }
    const c = render(<BarView params={count} width={600} board />)
    expect(c.container.querySelectorAll('[class*="barPos"]')).toHaveLength(0)
    expect(c.container.querySelectorAll('[class*="barPlain"]').length).toBeGreaterThan(0)
  })

  it('a figure that is words ("no data") is quiet on a board, like a hidden one', () => {
    const none = { ...NUM, measures: [M('Trades', 'count'), M('Chance', 'pct')], value: { v1: 28, n1: 28, s1: '', v2: null, n2: 28, s2: '', n: 28 } }
    const a = render(<NumberView params={none} board />)
    const quiet = valueOf('no data').className
    expect(quiet).not.toBe(valueOf('28').className)
    a.unmount()
    render(<NumberView params={none} />)
    expect(valueOf('no data').className).not.toBe(quiet)
  })

  it('a short frame gets a shorter line chart on a board (never below the floor); a note\'s embed keeps its height', () => {
    const line = { ...BASE, view: 'line', measures: [M('Net P&L', 'money')], value: {}, series: ROWS.map((r, i) => ({ ...r, label: `2026-10-0${i + 1}` })) }
    const h = c => Number(c.querySelector('[data-testid="built-line-view"]').getAttribute('height'))
    const a = render(<LineView params={line} width={400} board height={150} />); expect(h(a.container)).toBe(150); a.unmount()
    const b = render(<LineView params={line} width={400} board height={40} />); expect(h(b.container)).toBe(H_MIN_BOARD); b.unmount()
    const c = render(<LineView params={line} width={400} board />); const natural = h(c.container); c.unmount()
    expect(natural).toBeGreaterThan(150)
    render(<LineView params={line} width={400} height={150} />); expect(h(document.body)).toBe(natural)
  })

  it('a line\'s notes name a period the way its axis does', () => {
    const line = { ...BASE, view: 'line', measures: [M('Win rate', 'pct', 'decisive trades', 'rate')], value: {},
      series: [{ label: '2026-09', v1: 0.6, n1: 12, s1: '', n: 12 }, { label: '2026-10', v1: null, n1: 2, s1: 'hide', n: 2 }, { label: '2026-11', v1: 0.4, n1: 12, s1: '', n: 12 }] }
    const { container } = render(<LineView params={line} width={400} board />)
    const notes = [...container.querySelectorAll('p')].map(p => p.textContent).join(' | ')
    expect(notes).toContain('Oct 2026: too few rows')
    expect(notes).not.toMatch(/2026-\d\d/)
  })
})

describe('a table on a board', () => {
  const cell = (text, more) => ({ text, value: 1, ...more })
  const columns = [{ key: 'label', label: 'Group' }, { key: 'v1', label: 'Win rate' }, { key: 'n1', label: 'Win rate (n)' }, { key: 'v2', label: 'Average' }]
  it('says "too few" once a row, and leaves which figures are small as they are (each is faded)', () => {
    const model = { columns, rows: [
      { cells: [cell('Mon'), cell('36%', { small: true }), cell('11 days'), cell('+$244', { small: true })] },
      { cells: [cell('Tue'), cell('Not enough days yet (3)', { hidden: true }), cell('3 days'), cell('Not enough days yet (3)', { hidden: true })] },
      { cells: [cell('Wed'), cell('57%'), cell('70 days'), cell('+$90')] }] }
    const out = sayOnce(model)
    expect(out.rows.map(r => r.cells.map(c => Boolean(c.small)))).toEqual([[false, true, false, true], [false, false, false, false], [false, false, false, false]])
    expect(out.rows[1].cells.map(c => c.text)).toEqual(['Tue', 'Not enough days yet (3)', '3 days', '—'])
    expect(out.rows[2]).toBe(model.rows[2])
    expect(model.rows[0].cells[1].small).toBe(true)         // the payload itself is never changed
  })
  it('heads its first column with what a row is, for every table in the list', () => {
    const tables = WIDGET_LIST.filter(w => w.plan?.view?.type === 'table' && w.plan.split)
    expect(tables.length).toBeGreaterThan(12)
    expect(tables.filter(w => !rowNameOf(w)).map(w => w.id)).toEqual([])
    expect(rowNameOf({})).toBeNull()
  })
})
