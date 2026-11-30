// H15: a saved indicator as a screener column. G11's cells (`toScanColumns`) drawn AFTER the server's columns on the
// desktop grid and on the phone cards, never a sort key (the screener sorts server-side, and its query refuses a
// column it does not declare), a refusal shown by its short word with the server's sentence as the tooltip; and the
// member's choice kept in this browser, only well-formed keys, at most the server's cap.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import VirtualResults from './VirtualResults'
import ResultCards from './ResultCards'
import { readIndicatorColumns, writeIndicatorColumns, MAX_INDICATOR_COLUMNS, STORAGE_KEY } from './IndicatorColumnsPicker'
import { toScanColumns } from '../../watchlist/indicatorColumns'

vi.mock('../../../components/TickerPopup', () => ({ default: ({ children }) => <span>{children}</span> }))
vi.mock('../../../components/PatternFeedbackChip', () => ({ default: () => null }))
vi.mock('../../../components/TickerActions', () => ({
  default: () => null,
  useTickerActions: () => ({ longPressProps: () => ({}), menu: null, closeMenu: () => {} }),
}))

const VIRTUAL_OPTS = {
  initialRect: { width: 1200, height: 800 },
  observeElementRect: (_instance, cb) => { cb({ width: 1200, height: 800 }); return () => {} },
}
const KEY = 'ind:u_0123456789ab.value'
const rows = [{ ticker: 'AAA', company: 'A Co', price: 10, chg_pct_1d: 1 }, { ticker: 'BBB', company: 'B Co', price: 20, chg_pct_1d: -1 }]
const server = {
  [KEY]: {
    label: 'Breakout',
    cells: {
      AAA: { state: 'signal', fired: true, t: '2026-11-27' },
      BBB: { state: 'refused', reason: 'data-late', word: 'Late', why: 'the newest daily bar on this server is 2026-11-24' },
    },
  },
}
const extra = toScanColumns(server, [KEY], ['AAA', 'BBB'])

describe('H15 indicator columns in the screener', () => {
  it('the desktop grid draws the column after the server columns, unsortable, with each cell and its reason', () => {
    const onSort = vi.fn()
    const { container } = render(<VirtualResults rows={rows} columns={['ticker', 'price']} sort={{ key: 'price', dir: 'desc' }}
      onSort={onSort} livePrices={{}} hasMore={false} onLoadMore={vi.fn()} isLoading={false} virtualOpts={VIRTUAL_OPTS}
      extraColumns={extra} />)
    const heads = screen.getAllByRole('columnheader')
    expect(heads.map((h) => h.textContent.trim()).at(-1)).toBe('Breakout')
    const head = container.querySelector(`[data-indicator-column="${KEY}"]`)
    expect(head.querySelector('button')).toBeNull()
    fireEvent.click(head)
    expect(onSort).not.toHaveBeenCalled()
    const cells = [...container.querySelectorAll(`[data-indicator-cell="${KEY}"]`)]
    expect(cells.map((c) => c.textContent)).toEqual(['Yes', 'Late'])
    expect(cells[1].getAttribute('title')).toBe('the newest daily bar on this server is 2026-11-24')
    expect(container.querySelector('[role="table"]').style.getPropertyValue('--grid-cols').split(' ')).toHaveLength(3)
  })

  it('no extra columns changes nothing', () => {
    const { container } = render(<VirtualResults rows={rows} columns={['ticker', 'price']} sort={null} onSort={vi.fn()}
      livePrices={{}} hasMore={false} onLoadMore={vi.fn()} isLoading={false} virtualOpts={VIRTUAL_OPTS} />)
    expect(container.querySelector('[data-indicator-cell]')).toBeNull()
    expect(screen.getAllByRole('columnheader')).toHaveLength(2)
  })

  it('the phone cards give the indicator one of the three stat slots, so the line still fits', () => {
    const { container } = render(<ResultCards rows={rows} columns={['ticker', 'company', 'price', 'chg_pct_1d', 'rs_rank', 'adr_pct', 'pole_pct']}
      livePrices={{}} hasMore={false} onLoadMore={vi.fn()} isLoading={false} virtualOpts={VIRTUAL_OPTS} extraColumns={extra} />)
    const first = container.querySelector('[data-indicator-cell]').closest('div')
    expect(first.children).toHaveLength(3)
    expect(container.querySelector(`[data-indicator-cell="${KEY}"]`).textContent).toBe('BreakoutYes')
  })

  it('the choice is kept in this browser: well-formed keys only, at most the cap', () => {
    const store = new Map()
    const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
    expect(readIndicatorColumns(storage)).toEqual([])
    writeIndicatorColumns([KEY, 'price', 'ind:h:rsi', KEY], storage)
    expect(readIndicatorColumns(storage)).toEqual([KEY, 'ind:h:rsi'])
    store.set(STORAGE_KEY, JSON.stringify(Array.from({ length: 12 }, (_, i) => `ind:h:k${i}`)))
    expect(readIndicatorColumns(storage)).toHaveLength(MAX_INDICATOR_COLUMNS)
    store.set(STORAGE_KEY, 'not json')
    expect(readIndicatorColumns(storage)).toEqual([])
  })
})
