import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { drillLine, drillLines, onlySymbol } from './drillLine'

const drillBuilt = vi.fn()
vi.mock('../../../../lib/builtWidgets', async (real) => ({ ...(await real()), drillBuilt: (...a) => drillBuilt(...a) }))
import DrillPanel from './DrillPanel'

const ASOF = '2026-12-28T15:00:00Z'
const TRADE = { id: 't-1', symbol: 'NVDA', side: 'Long', day: '2026-12-24', net: 50, r: 1.2, setup: 'VCP' }

describe('one row behind a figure, in the columns every kind shares', () => {
  it('a trade, a day, a position, a strategy, a note and a routine day', () => {
    expect(drillLine('closed_trades', TRADE, ASOF)).toMatchObject({ name: 'NVDA', tag: 'Long', part: 'Dec 24', why: 'VCP', net: 50, last: '+1.2R', href: '/journal-2-0/trade/t-1', sym: 'NVDA' })
    expect(drillLine('trading_days', { day: '2025-12-24', net: -9, trades: 1 }, ASOF)).toMatchObject({ name: 'Dec 24, 2025', part: '1 trade', net: -9, href: '/journal-2-0/calendar/2025-12-24' })
    expect(drillLine('open_positions', { symbol: 'AMD', side: 'Short', setup: 'VCP', daysOpen: 1, riskDollars: 780, hasStop: true }, ASOF)).toMatchObject({ name: 'AMD', tag: 'Short', part: '1 day', last: '$780.00 at risk', net: null, href: '/journal-2-0/position/AMD' })
    expect(drillLine('open_positions', { symbol: 'AMD', hasStop: false }, ASOF).last).toBe('No stop')
    expect(drillLine('options_strategies', { strategyId: 'o1', label: 'SPY', label2: 'Call debit spread', day: '2026-12-18', net: 4, r: 1 }, ASOF)).toMatchObject({ name: 'SPY', tag: 'Call debit spread', href: '/journal?j2tab=journal&openTrade=o1' })
    expect(drillLine('options_strategies', { strategyId: 'o1', label: 'SPY', open: true }, ASOF)).toMatchObject({ why: 'Open', net: null, href: null })
    expect(drillLine('notes', { noteId: 'n1', label: '', day: '2026-12-18' }, ASOF)).toMatchObject({ name: 'Untitled note', last: 'Dec 18', href: '/journal/notebook?note=n1' })
    expect(drillLine('routine_history', { day: '2026-12-18', label: 'Morning', stateLabel: 'Done' }, ASOF)).toMatchObject({ name: 'Dec 18', part: 'Done', why: 'Morning' })
  })
  it('an option trade among closed trades: what it was in place of its side, and its own window', () => {
    const O = { id: null, strategyId: 't-1', strategy: 'Call debit spread', symbol: 'NVDA', side: 'Long', day: '2026-12-24', net: -20, r: -0.5, setup: 'VCP' }
    expect(drillLine('closed_trades', O, ASOF)).toMatchObject({ name: 'NVDA', tag: 'Call debit spread', part: 'Dec 24', why: 'VCP', net: -20, last: '-0.5R', sym: 'NVDA' })
    expect(drillLine('closed_trades', { ...O, strategy: undefined }, ASOF).tag).toBe('Option trade')
    // the two tables number their rows apart: the share trade t-1 is another trade
    expect(drillLines('closed_trades', [O, TRADE], ASOF).map(l => l.href)).toEqual(['/journal?j2tab=journal&openTrade=t-1', '/journal-2-0/trade/t-1'])
  })
  it('a row with nothing in it still has its columns, and no way to a page that is not there', () => {
    for (const source of ['closed_trades', 'trading_days', 'open_positions', 'options_strategies', 'notes', 'routine_history', 'tracker_history']) {
      const line = drillLine(source, {}, ASOF)
      expect(line.href ?? null, source).toBeNull()
      expect(line.sym ?? null, source).toBeNull()
    }
    expect(drillLine('open_positions', { symbol: 'a <b>' }, ASOF).href).toBeNull()
  })
  it('says what sets a row apart only where the rows differ in it, and always that a trade is flagged', () => {
    expect(drillLines('closed_trades', [TRADE, { ...TRADE, symbol: 'AMD' }], ASOF).map(l => l.why)).toEqual(['', ''])
    expect(drillLines('closed_trades', [TRADE, { ...TRADE, setup: 'Flag' }], ASOF).map(l => l.why)).toEqual(['VCP', 'Flag'])
    expect(drillLines('closed_trades', [{ ...TRADE, flagged: true }], ASOF).map(l => l.why)).toEqual(['Flagged'])
    expect(drillLines('closed_trades', null, ASOF)).toEqual([])
  })
  it('knows when every row is one symbol', () => {
    expect(onlySymbol(drillLines('closed_trades', [TRADE, TRADE], ASOF))).toBe('NVDA')
    expect(onlySymbol(drillLines('closed_trades', [TRADE, { ...TRADE, symbol: 'AMD' }], ASOF))).toBeNull()
    expect(onlySymbol([])).toBeNull()
  })
})

describe('the panel behind a figure', () => {
  beforeEach(() => { drillBuilt.mockReset() })
  function Where() { return <p data-testid="where">{useLocation().pathname}</p> }
  const draw = (onClose = vi.fn(), board = true) => { render(<MemoryRouter initialEntries={['/journal']}><DrillPanel params={{ sourceKey: 'closed_trades', view: 'number', asOf: ASOF, live: true }} cell={{}} what="Net P&L" opener={null} onClose={onClose} board={board} /><Where /></MemoryRouter>); return onClose }

  it('opens a trade inside the app: no page load', async () => {
    drillBuilt.mockResolvedValue({ ok: true, data: { rows: [TRADE, { ...TRADE, id: 't-2', symbol: 'AMD' }], more: 1 } })
    const onClose = draw()
    fireEvent.click(await screen.findByRole('link', { name: 'AMDLong' }))
    expect(screen.getByTestId('where').textContent).toBe('/journal-2-0/trade/t-2')
    expect(onClose).toHaveBeenCalledWith(false)
    expect(screen.getByText('3 trades')).toBeTruthy()
    expect(screen.getByText('and 1 more')).toBeTruthy()
  })
  it('a trade stands in two lines on a phone, its day under its name; a day has room in one', async () => {
    drillBuilt.mockResolvedValue({ ok: true, data: { rows: [TRADE, { ...TRADE, id: null, strategyId: 'o-1', strategy: 'Call debit spread' }, { id: 't-3', symbol: 'AMD', net: 1 }], more: 0 } })
    draw()
    const rows = within(await screen.findByTestId('built-drill-rows')).getAllByRole('listitem')
    expect(rows.map((r) => r.hasAttribute('data-two'))).toEqual([true, true, false])      // the third has neither a side nor a day to say
  })
  it('has one way to the chart in its heading when every trade is one symbol', async () => {
    drillBuilt.mockResolvedValue({ ok: true, data: { rows: [TRADE, { ...TRADE, id: 't-2' }], more: 0 } })
    draw()
    expect(await screen.findAllByRole('link', { name: 'Open NVDA on Charts' })).toHaveLength(1)
    expect(within(screen.getByTestId('built-drill-rows')).queryByRole('link', { name: 'Open NVDA on Charts' })).toBeNull()
  })
  // In a note it said that the saved snapshot is unchanged, with no way to ask again.
  it.each([['of a board', true], ['of a widget in a note', false]])('%s: asks again when it could not be read, and keeps the words of a refusal that says why', async (_, board) => {
    drillBuilt.mockResolvedValueOnce({ ok: false, code: 'failed', message: 'boom', status: 500 }).mockRejectedValueOnce(new Error('x'))
      .mockResolvedValueOnce({ ok: false, code: 'busy', message: '' }).mockResolvedValue({ ok: true, data: { rows: [TRADE], more: 0 } })
    draw(vi.fn(), board)
    for (const words of ["Couldn't load these trades.", "Couldn't load these trades.", 'Busy right now. Try again in a moment.']) {
      expect(await screen.findByText(words)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    }
    expect((await screen.findAllByRole('link', { name: /NVDA/ })).length).toBeGreaterThan(0)
    expect(drillBuilt).toHaveBeenCalledTimes(4)
  })
  it('says in its own words what asking again would not mend', async () => {
    drillBuilt.mockResolvedValue({ ok: false, code: 'too_long', message: '' })
    draw()
    expect(await screen.findByText(/Try a shorter range/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })
})
