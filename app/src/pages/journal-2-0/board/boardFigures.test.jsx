// What a board says and draws that a note does not: figures said once, whole dollars, one scale, one side of a result.
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import NumberView, { boardFigures } from '../components/notebook/widgets/builtViews/NumberView'
import BarView, { boardBar, zeroLine } from '../components/notebook/widgets/builtViews/BarView'
import LineView, { boardDomain } from '../components/notebook/widgets/builtViews/LineView'
import { sharedRow, ROW_LEAST } from '../components/notebook/widgets/builtViews/ListView'
import { wholeDollars, fmtValue, compactValue, boardTable } from '../components/notebook/widgets/builtViews/builtModel'
import { niceTicks, axisText, axisNames } from '../components/notebook/widgets/builtViews/svg'
import { dateWord } from '../../../lib/journal-2-0'
import { keepSide } from './keepSide'
import catalogue from './catalogue.json'

const M = (label, fmt, kind = 'sum', unit = 'trades') => ({ label, fmt, kind, unit })
const BASE = { sourceKey: 'closed_trades', scope: {}, coverage: [] }

describe('figures say each thing once', () => {
  const net = M('Net P&L', 'money'); const trades = M('Trades', 'count', 'count')
  const value = { v1: 48055.77, n1: 63, s1: '', v2: 63, n2: 63, s2: '', n: 63 }
  it('a count that only repeats what the named figure was made from is not a second figure', () => {
    const { figures, foot } = boardFigures({ ...BASE, value }, [net, trades], value, 'Net P&L')
    expect(figures.map(f => f.label)).toEqual(['Net P&L'])
    expect(figures[0].sub).toBe('63 trades')
    expect(foot).toEqual([])
  })
  it('a count that differs stays a figure of its own', () => {
    const v = { ...value, v2: 61 }
    expect(boardFigures({ ...BASE, value: v }, [net, trades], v, 'Net P&L').figures).toHaveLength(2)
  })
  it('a count true of every figure is said once under them; two that differ each stand under their own figure', () => {
    const ms = [M('Best trade', 'money'), M('Worst trade', 'money')]
    expect(boardFigures({ ...BASE, value }, ms, value, 'Best and worst trade').foot).toEqual([{ key: 'all', text: '63 trades' }])
    const v = { ...value, n2: 58 }
    const two = boardFigures({ ...BASE, value: v }, ms, v, 'Best and worst trade')
    expect([two.figures.map(f => f.under), two.foot]).toEqual([['63 trades', '58 trades'], []])
  })
  it('CONTROL: a count too long to stand under its figure is said in the foot, with the figure it is about', () => {
    const v = { ...value, n2: 58 }
    const ms = [M('Win rate', 'pct', 'rate'), M('Average R', 'r', 'average')]
    const p = { ...BASE, value: { ...v, n1: 61 }, coverage: [null, { have: 58, total: 63 }] }
    const out = boardFigures(p, ms, p.value, 'Edge')
    expect(out.figures.map(f => f.under)).toEqual(['', ''])
    expect(out.foot.map(f => f.text)).toEqual(['Win rate: 61 trades', 'Average R: 58 of 63 trades, 5 have no R'])
  })
  it('with the counts switched off nothing is said about them', () => {
    const out = boardFigures({ ...BASE, value }, [net], value, 'Net P&L', false)
    expect([out.figures[0].sub, out.foot, out.hint]).toEqual(['', [], null])
  })
  it('the figure stands over what it is, on every tile alike', () => {
    render(<NumberView params={{ ...BASE, measures: [net], value }} title="Something else" board />)
    const figure = screen.getByText('+$48,055.77'); const label = screen.getByText('Net P&L')
    expect(figure.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe('whole dollars', () => {
  const p = rows => ({ measures: [M('Net', 'money'), M('Average loss', 'money_plain'), M('Win rate', 'pct')], rows })
  it('from $1,000 on any amount, every dollar amount of the widget drops its cents and a rate does not', () => {
    const out = wholeDollars(p([{ v1: 48055.77, v2: 846.23, v3: 0.476 }, { v1: -12.4, v2: 1, v3: 0.5 }]))
    expect(out.measures.map(m => m.fmt)).toEqual(['money_whole', 'money_plain_whole', 'pct'])
    expect([fmtValue(48055.77, 'money_whole'), fmtValue(-12.4, 'money_whole'), fmtValue(0.3, 'money_whole'), fmtValue(846.23, 'money_plain_whole')])
      .toEqual(['+$48,056', '-$12', '$0', '$846'])
    expect(compactValue(48055.77, 'money_whole')).toBe(compactValue(48055.77, 'money'))
  })
  it('CONTROL: under $1,000 the cents stay, and the payload handed in is never changed', () => {
    const small = p([{ v1: 999.99, v2: 3 }])
    expect(wholeDollars(small)).toBe(small)
    const big = p([{ v1: 5000 }]); wholeDollars(big)
    expect(big.measures[0].fmt).toBe('money')
  })
})

describe('bars', () => {
  it('a side nothing is on takes no room; with both, zero stands where the sizes put it', () => {
    expect(zeroLine(0, 1, 300)).toEqual({ zero: 0, reach: 300 })
    expect(zeroLine(1, 0, 300)).toEqual({ zero: 0, reach: 300 })
    expect(zeroLine(0.5, 1, 300)).toEqual({ zero: 100, reach: 200 })
  })
  it('all losses start at the left edge, longest first to last by size', () => {
    const rows = [['Revenge trade', -3630], ['No plan', -1815]].map(([label, v1]) => ({ label, label2: null, v1, n1: 4, s1: '', n: 4 }))
    const { container } = render(<BarView params={{ ...BASE, view: 'bar', measures: [M('Net P&L', 'money')], value: {}, rows }} width={600} board />)
    const [a, b] = [...container.querySelectorAll('rect[data-measure]')]
    expect(a.getAttribute('x')).toBe(b.getAttribute('x'))
    expect(Number(a.getAttribute('width'))).toBeCloseTo(Number(b.getAttribute('width')) * 2, 0)
  })
  it('a row with too few trades says so on one line over its empty plot, and never narrows the others', () => {
    const rows = [['VCP', 997.96, ''], ['CVP', null, 'hide']].map(([label, v1, s1]) => ({ label, label2: null, v1, n1: 5, s1, n: 5 }))
    const draw = list => render(<BarView params={{ ...BASE, view: 'bar', measures: [M('Average risk', 'money_plain', 'average')], value: {}, rows: list }} width={236} board />)
    const both = draw(rows)
    const texts = [...both.container.querySelectorAll('[data-value-line]')].map(t => t.textContent)
    const w = both.container.querySelector('rect[data-measure]').getAttribute('width')
    both.unmount()
    expect(texts).toEqual(['$997.96', 'Too few (5)'])
    expect(draw(rows.slice(0, 1)).container.querySelector('rect[data-measure]').getAttribute('width')).toBe(w)
  })
  it('the number of trades stands beside the money it belongs to; a card too narrow for it says it on pointing, and to a screen reader', () => {
    const rows = [['Breakout', 2196, 8], ['VCP', -585, 1]].map(([label, v1, v2]) => ({ label, label2: null, v1, n1: v2, s1: '', v2, n2: v2, s2: '', n: v2 }))
    const draw = width => render(<BarView params={{ ...BASE, view: 'bar', measures: [M('Net P&L', 'money_whole'), M('Trades', 'count', 'count')], value: {}, rows }} width={width} board />)
    const names = c => [...c.querySelectorAll('g[aria-label]')].map(g => g.getAttribute('aria-label'))
    const beside = c => [...c.querySelectorAll('[data-aside]')].map(t => t.textContent)
    const wide = draw(420)
    expect(beside(wide.container)).toEqual(['8 trades', '1 trade'])
    expect(wide.container.querySelectorAll('rect[data-measure]'), 'a count is no second bar').toHaveLength(2)
    wide.unmount()
    const narrow = draw(236)
    expect(beside(narrow.container)).toEqual([])
    expect(names(narrow.container)).toEqual([expect.stringMatching(/^Breakout: .*2,196.*, 8 trades$/), expect.stringMatching(/^VCP: .*585.*, 1 trade$/)])
  })
  it('a bar keeps its proportion to its row, inside sensible ends', () => {
    expect([boardBar('regular', 24), boardBar('regular', 50), boardBar('regular', 90)]).toEqual([12, 17, 20])
    expect(boardBar('thin', 50)).toBeLessThan(boardBar('thick', 50))
  })
})

describe('the scale of a line', () => {
  it('round values inside the range, a step apart', () => {
    expect(niceTicks(-6000, 51000, 5)).toEqual([0, 20000, 40000])
    expect(niceTicks(0.35, 0.61, 3)).toEqual([0.4, 0.5, 0.6])
    expect(niceTicks(5, 5)).toEqual([5])
  })
  it('written short, in the measure\'s own unit; a hidden amount writes nothing', () => {
    expect([axisText(40000, 'money', 20000), axisText(-2500, 'money', 2500), axisText(0, 'money', 500), axisText(0.5, 'pct', 0.1), axisText(20, 'r', 10), axisText(5, 'private')])
      .toEqual(['$40K', '-$2.5K', '$0', '50%', '+20R', ''])
    expect(axisText(2500000, 'money', 500000)).toBe('$2.5M')
    expect([axisText(-1250000, 'money', 50000), axisText(12000, 'money', 1000), axisText(-500, 'money', 250)]).toEqual(['-$1.25M', '$12K', '-$500'])
  })
  it('days at one even step back from the last, and no two names touch', () => {
    const days = n => Array.from({ length: n }, () => 'Jun 30, 2026')
    // 66 px is what "Jun 30, 2026" takes at 11 px. The plot of Daily P&L on a third of a board is 389 px wide: its last two dates touched.
    for (const [n, wide] of [[120, 389], [35, 600], [9, 260], [3, 200], [250, 1200], [2, 150]]) {
      const xs = days(n).map((_, i) => ((i + 0.5) * wide) / n)
      const names = axisNames(days(n), xs, 0, wide)
      const boxes = names.map(p => (p.side === 'end' ? [p.x - 66, p.x] : p.side === 'start' ? [p.x, p.x + 66] : [p.x - 33, p.x + 33]))
      expect([n, names.at(-1).i]).toEqual([n, n - 1])
      expect([n, new Set(names.slice(1).map((v, i) => v.i - names[i].i)).size <= 1]).toEqual([n, true])
      expect([n, boxes.every(([a, b], i) => a >= 0 && b <= wide && (!i || a - boxes[i - 1][1] >= 8))]).toEqual([n, true])
      if (wide >= 389) expect(names.length).toBeGreaterThanOrEqual(3)
    }
    expect(axisNames([], [], 0, 600)).toEqual([])
    expect(axisNames(['Jun 30, 2026'], [300], 300, 300)).toMatchObject([{ i: 0, x: 300, side: null }])   // one day: under its point
    expect(axisNames(days(5), [10, 20, 30, 40, 50], 0, 60)).toHaveLength(1)                               // no room for two: the last
  })
  it('a running total keeps its zero in view; another line only what it reaches', () => {
    expect(boardDomain(200, 1000, true)[0]).toBe(0)
    expect(boardDomain(200, 1000, false)[0]).toBeGreaterThan(100)
  })
  it('hidden amounts leave no figure on the scale, and the end tag is gone with them', () => {
    const line = fmt => ({ ...BASE, view: 'line', measures: [M('Net P&L', fmt)], value: {}, series: [120, -40, 900].map((v1, i) => ({ label: `2026-10-0${i + 1}`, v1, n1: 1, s1: '', n: 1 })) })
    const shown = render(<LineView params={line('money')} width={600} board />)
    expect(shown.container.querySelector('[data-now]')).toBeTruthy(); shown.unmount()
    const { container } = render(<LineView params={line('private')} width={600} board />)
    expect(container.querySelector('[data-now]')).toBeNull()
    expect([...container.querySelectorAll('[data-tick]')].map(t => t.textContent).join('')).toBe('')
  })
})

describe('rows share a card', () => {
  it('up to a comfortable height, and close up a little before the card has to scroll', () => {
    expect(sharedRow(400, 5, 40)).toBe(40)
    expect(sharedRow(150, 5, 40)).toBe(30)
    expect(sharedRow(ROW_LEAST * 5, 5, 40)).toBe(ROW_LEAST)
    expect([sharedRow(100, 5, 40), sharedRow(undefined, 5, 40), sharedRow(100, 0, 40)]).toEqual([null, null, null])
  })
  it('the one count of a table without its own stands beside the name', () => {
    const cols = [{ key: 'label', label: 'Setup' }, { key: 'v1', label: 'Low' }, { key: 'n1', label: 'Low (n)' }, { key: 'v2', label: 'High' }, { key: 'n2', label: 'High (n)' }]
    const rows = [{ values: [{ n: 8 }, { n: 8 }], cells: ['VCP', '-$1', '8 trades', '+$9', '8 trades'].map(text => ({ text })) }]
    const out = boardTable({ columns: cols, rows }, { measures: [M('Low', 'money', 'avg'), M('High', 'money', 'avg')] })
    expect(out.columns.map(c => c.label)).toEqual(['Setup', 'Trades', 'Low', 'High'])
    expect(out.rows[0].cells.map(c => c.text)).toEqual(['VCP', '8', '-$1', '+$9'])
  })
  it('that count is the row\'s trades, not only its losses: a weekday with a worst trade never says 0 trades', () => {
    const cols = [{ key: 'label', label: 'Weekday' }, { key: 'v1', label: 'Worst trade' }, { key: 'v2', label: 'Average loss' }, { key: 'n2', label: 'Average loss (n)' }]
    const rows = [
      { values: [{ n: 6 }, { n: 4 }], cells: ['Monday', '-$1,108', '$900', '4 trades'].map(text => ({ text })) },
      { values: [{ n: 1 }, { n: 0 }], cells: [{ text: 'Friday' }, { text: '+$11,280' }, { text: '—' }, { text: '0 trades' }] },
    ]
    const out = boardTable({ columns: cols, rows }, { measures: [M('Worst trade', 'money', 'extreme'), M('Average loss', 'money', 'average')] })
    expect(out.columns.map(c => c.label)).toEqual(['Weekday', 'Trades', 'Worst trade', 'Average loss'])
    expect(out.rows.map(r => r.cells[1].text)).toEqual(['6', '1'])
    expect(out.rows[0].cells[3].full).toMatch(/4 trades/)      // the figure's own count stays in its tooltip
  })
})

describe('a widget named for one side holds that side', () => {
  const rows = [-900, -20, 0, 300].map(v1 => ({ v1 }))
  it('losses keep losses, gains keep gains, and any other widget keeps everything', () => {
    expect(keepSide({ rows }, 'losses').rows.map(r => r.v1)).toEqual([-900, -20])
    expect(keepSide({ rows }, 'gains').rows.map(r => r.v1)).toEqual([300])
    const p = { rows }
    expect(keepSide(p, null)).toBe(p)
  })
  it('the catalogue asks for it by name, and ranks what a mistake cost worst first', () => {
    const by = id => catalogue.widgets.find(w => w.id === id)
    expect([by('symbol-losers').keep, by('worst-trades').keep, by('best-trades').keep]).toEqual(['losses', 'losses', 'gains'])
    expect(by('mistake-cost').plan.sort).toMatchObject({ measure: 0, dir: 'asc' })
  })
  // "Wednesday -$983" from one trade reads as a rule about Wednesdays.
  it.each(['setup-net', 'weekday-net', 'hour-net', 'hold-net', 'mistake-cost'])('%s says how many trades its money comes from', (id) => {
    expect(catalogue.widgets.find(w => w.id === id).plan.measures.map(m => m.key)).toEqual(['net_pnl', 'trades'])
  })
})

it('a day in words, its year only when it is another one', () => {
  expect([dateWord('2026-12-08', 2026), dateWord('2025-12-08', 2026), dateWord(null)]).toEqual(['Dec 8', 'Dec 8, 2025', '—'])
})
