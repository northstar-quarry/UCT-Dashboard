import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { columnsOf, weeksOf, weekdayOf, stepOf, inOrder } from './dayMath'
import { ColumnsView, MonthHeatView, LOOKS } from './DayViews'
import EngineWidget from './EngineWidget'
import { WIDGET_LIST } from './widgetRegistry'

const row = (label, v) => ({ label, label2: null, v1: v, n1: 1, s1: '', n: 1, flagged: false })
const payload = (rows) => ({
  view: 'bar', sourceKey: 'closed_trades', measures: [{ label: 'Net P&L', unit: 'trades', kind: 'sum', fmt: 'money' }],
  def: { v: 1, source: 'closed_trades', measures: [{ key: 'net_pnl' }], split: { by: 'day' }, view: { type: 'bar' } },
  rows, count: rows.length, value: { v1: 0, n1: rows.length, n: rows.length },
})
// Mon 2 Nov 2026 .. Fri 13 Nov 2026, out of order on purpose.
const ROWS = [row('2026-11-13', 300), row('2026-11-02', 100), row('2026-11-04', -200), row('2026-11-10', -50)]
const model = (rows) => rows.map((r, i) => ({ key: `k${i}`, label: r.label, values: [{ value: r.v1 }] }))

describe('the day views\' arithmetic', () => {
  it('reads a weekday in UTC, Monday first', () => {
    expect(weekdayOf('2026-11-02')).toBe(0)
    expect(weekdayOf('2026-11-08')).toBe(6)
  })
  it('puts columns oldest first and scales each to the whole span around zero', () => {
    const { zero, columns } = columnsOf(model(ROWS))
    expect(columns.map(c => c.row.label)).toEqual(['2026-11-02', '2026-11-04', '2026-11-10', '2026-11-13'])
    expect(zero).toBeCloseTo(300 / 500)
    expect(columns.map(c => c.share)).toEqual([100 / 500, 200 / 500, 50 / 500, 300 / 500])
    expect(columnsOf(model([row('a', 50), row('b', 100)])).zero).toBe(1)        // nothing below zero
  })
  it('lays days into Monday-first weeks from the first day\'s week to the last, weekdays only until a weekend trades', () => {
    const got = weeksOf(model(ROWS))
    expect(got.weeks).toHaveLength(2)
    expect(got.weeks[0].map(c => c.day)[0]).toBe('2026-11-02')
    expect(got.weeks[1][4].row.label).toBe('2026-11-13')
    expect(got.weeks[0][1].row).toBeNull()
    expect([got.rowsShown, got.max]).toEqual([5, 300])
    expect(weeksOf(model([...ROWS, row('2026-11-07', 10)])).rowsShown).toBe(7)
    expect(weeksOf(model([row('2026-11', 5)])).weeks).toEqual([])
  })
  it('steps colour from 1 to 4 and keeps 0 for no value', () => {
    expect([stepOf(null, 300), stepOf(1, 300), stepOf(-150, 300), stepOf(300, 300), stepOf(5, 0)]).toEqual([0, 1, 2, 4, 0])
    expect(inOrder(model(ROWS))[0].label).toBe('2026-11-02')
  })
})

describe('the day views, drawn', () => {
  it('columns point up for a gain and down for a loss, and a click opens that day', () => {
    const onDrill = vi.fn()
    const rows = ROWS.map(r => ({ ...r, drill: { split: r.label } }))
    render(<ColumnsView params={payload(rows)} onDrill={onDrill} />)
    const marks = screen.getAllByRole('button')
    expect(marks).toHaveLength(4)
    expect(marks.map(b => b.querySelector('[data-dir]').dataset.dir)).toEqual(['up', 'down', 'down', 'up'])
    expect(marks[1].getAttribute('aria-label')).toMatch(/^Nov 4: /)
    fireEvent.click(marks[1])
    expect(onDrill.mock.calls[0].slice(0, 2)).toEqual([{ label: '2026-11-04' }, 'Nov 4'])      // the day asked for, and its name in words
  })
  it('the heat map has one door per traded day, hatches a loss by direction, and Enter opens it', () => {
    const onDrill = vi.fn()
    const rows = ROWS.map(r => ({ ...r, drill: { split: r.label } }))
    render(<MonthHeatView params={payload(rows)} onDrill={onDrill} />)
    const marks = screen.getAllByRole('button')
    expect(marks.map(b => [b.dataset.dir, b.dataset.step])).toEqual([['up', '2'], ['down', '1'], ['down', '3'], ['up', '4']])   // down the weekday rows: Mon, Tue, Wed, Fri
    expect(marks[3].getAttribute('aria-label')).toMatch(/^Fri, Nov 13: /)
    fireEvent.keyDown(marks[3], { key: 'Enter' })
    expect(onDrill.mock.calls[0].slice(0, 2)).toEqual([{ label: '2026-11-13' }, 'Fri, Nov 13'])
    expect(screen.getByTestId('month-heat-view').textContent).toContain('Nov')
  })
  it('the heat map shows the key to its shades at rest, and writes out the day under the pointer or the keyboard', () => {
    const rows = ROWS.map(r => ({ ...r, drill: { split: r.label } }))
    render(<MonthHeatView params={payload(rows)} onDrill={() => {}} />)
    expect(screen.getByTestId('heat-key').textContent).toBe('LossGain')
    expect(screen.getByTestId('heat-key').querySelectorAll('i')).toHaveLength(8)
    expect(screen.queryByTestId('heat-readout')).toBeNull()
    const marks = screen.getAllByRole('button')                    // Mon 2, Tue 10, Wed 4, Fri 13
    fireEvent.pointerEnter(marks[2])
    expect(screen.getByTestId('heat-readout').textContent).toBe('Wed, Nov 4 -$200.00')
    expect(screen.getByTestId('heat-readout').querySelector('b').dataset.dir).toBe('down')
    expect(marks[2].hasAttribute('data-at')).toBe(true)
    expect(screen.queryByTestId('heat-key')).toBeNull()
    fireEvent.pointerLeave(marks[2])
    expect(screen.getByTestId('heat-key')).toBeTruthy()
    fireEvent.focus(marks[3])
    expect(screen.getByTestId('heat-readout').textContent).toBe('Fri, Nov 13 +$300.00')
    fireEvent.blur(marks[3])
    expect(screen.queryByTestId('heat-readout')).toBeNull()
    // leaving a day the pointer is no longer on does not clear the one it moved to
    fireEvent.pointerEnter(marks[0]); fireEvent.pointerEnter(marks[1]); fireEvent.pointerLeave(marks[0])
    expect(screen.getByTestId('heat-readout').textContent).toBe('Tue, Nov 10 -$50.00')
  })
  it('without a drill the marks are plain labelled images', () => {
    render(<ColumnsView params={payload(ROWS)} />)
    expect(screen.queryAllByRole('button')).toHaveLength(0)
    expect(screen.getAllByRole('img')).toHaveLength(4)
  })
  it('a board widget with a look draws it, "show as table" still wins, and every look in the catalogue exists', () => {
    const card = { payload: payload(ROWS) }
    const { unmount } = render(<EngineWidget card={card} look="columns" />)
    expect(screen.getByTestId('columns-view')).toBeTruthy()
    unmount()
    render(<EngineWidget card={card} look="columns" asTable />)
    expect(screen.queryByTestId('columns-view')).toBeNull()
    const looks = WIDGET_LIST.filter(w => w.look)
    expect(looks.length).toBeGreaterThanOrEqual(5)
    for (const w of looks) {
      expect(Object.keys(LOOKS), w.id).toContain(w.look)
      expect(w.plan.view.type, w.id).toBe('bar')
    }
  })
})
