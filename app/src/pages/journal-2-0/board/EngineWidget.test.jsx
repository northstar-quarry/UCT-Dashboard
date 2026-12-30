import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import EngineWidget from './EngineWidget'
import { FILTERED_OUT, LOADING_SENTENCE, NOTHING_YET } from './boardWords'
import Waiting from './Waiting'
import { BoardChartContext, createPickStore } from '../lib/boardChart'

const EMPTY = 'No closed share trades in this range. Widen the range, or log a trade.'
const card = (over = {}) => ({ payload: { view: 'number', sourceKey: 'closed_trades', empty: EMPTY, measures: [], rows: [], scope: {}, ...over } })

describe('a board widget with nothing to show', () => {
  it('blames the board\'s filters when they are why, and does not send the member to log a trade', () => {
    render(<EngineWidget card={card({ scope: { sides: ['Short'] } })} asked={{ sides: ['Short'] }} />)
    expect(screen.getByText(FILTERED_OUT)).toBeInTheDocument()
    expect(screen.queryByText('Log a trade')).toBeNull()
  })
  it('keeps its own sentence with no filter, with one its data has no field for, and for another source', () => {
    const { rerender } = render(<EngineWidget card={card()} />)
    expect(screen.getByText(/Widen the range/)).toBeInTheDocument()
    rerender(<EngineWidget card={card()} asked={{ sides: ['Short'] }} />)
    expect(screen.getByText(/Widen the range/)).toBeInTheDocument()
    rerender(<EngineWidget card={card({ sourceKey: 'notes', empty: 'No notes match.', scope: { symbol: 'NVDA' } })} asked={{ symbol: 'NVDA' }} />)
    expect(screen.getByText('No notes here yet.')).toBeInTheDocument()
  })
})

describe('privacy mode', () => {
  const P = { view: 'number', sourceKey: 'closed_trades', scope: {}, rows: [], measures: [{ label: 'Net P&L', fmt: 'money', kind: 'sum' }, { label: 'Win rate', fmt: 'pct', kind: 'avg' }],
    value: { v1: 4812.5, n1: 9, s1: '', v2: 0.5, n2: 9, s2: '', n: 9 } }
  const B = { ...P, view: 'bar', value: undefined, rows: [{ label: 'Flag', v1: 1500, n1: 9, s1: '', v2: 0.5, n2: 9, s2: '' }, { label: 'VCP', v1: -900, n1: 9, s1: '', v2: 0.4, n2: 9, s2: '' }] }
  afterEach(() => { delete document.documentElement.dataset.privacy })
  const words = c => c.innerHTML       // the spoken labels and tooltips too, not only what is drawn
  it('writes none of the member\'s dollars, in any view, and keeps the percents', () => {
    document.documentElement.dataset.privacy = 'on'
    for (const payload of [P, B, { ...B, view: 'table' }, { ...B, view: 'list' }]) {
      const { container, unmount } = render(<EngineWidget card={{ payload }} />)
      expect(words(container), payload.view).not.toMatch(/4,?812|1,?500|\$|\b900\b/)
      expect(words(container), payload.view).toMatch(/50\.0%/)
      expect(container.querySelector('[data-testid="engine-widget"]').hasAttribute('data-private-chart'), payload.view).toBe(payload.view === 'bar')
      unmount()
    }
  })
  it('CONTROL: with it off they are written, and nothing is masked', () => {
    const { container } = render(<EngineWidget card={{ payload: P }} />)
    expect(words(container)).toMatch(/\+\$4,813/)              // a board rounds from $1,000 (4,812.50 here)
    expect(container.querySelector('[data-masked]')).toBeNull()
  })
})

const AVG = { ...{ view: 'bar', sourceKey: 'closed_trades', scope: {}, measures: [{ label: 'Expectancy (R)', fmt: 'r', kind: 'avg', unit: 'trades' }] },
  coverage: [{ have: 58, total: 63, reason: '5 have no stop' }], value: { v1: 0.8, n1: 58, s1: '', n: 63 },
  rows: [{ label: 'VCP', v1: 1.3, n1: 9, s1: 'small', n: 9 }, { label: 'Flag', v1: null, n1: 3, s1: 'hide', n: 3 }, { label: 'Pullback', v1: 0.5, n1: 40, s1: '', n: 40 }] }

describe('small samples on a board', () => {
  it('fades the figure and says what fading means once, in the line that carries the notes', () => {
    for (const view of ['bar', 'table']) {
      const { container, unmount } = render(<EngineWidget card={{ payload: { ...AVG, view } }} />)
      const keys = screen.getAllByTestId('small-key')
      expect(keys, view).toHaveLength(1)
      expect(keys[0].textContent).toBe('Faded: small sample')
      expect(keys[0].parentElement.contains(screen.getByTestId('built-coverage')), view).toBe(true)
      if (view === 'bar') {
        expect(container.querySelectorAll('rect[data-small]')).toHaveLength(1)
        expect(container.querySelectorAll('text[data-small]')).toHaveLength(1)
      } else {
        const faint = text => screen.getByText(text, { exact: false, selector: 'td' }).className
        expect(faint('+1.3R')).toMatch(/faint/)
        expect(faint('+0.5R')).not.toMatch(/faint/)
        expect(container.querySelector('td [class*="altCaption"]').textContent).toBe(', small sample')   // a screen reader is told
      }
      expect(container.textContent).toContain('Too few (3)')
      expect(container.textContent).not.toContain('Not enough trades yet')
      unmount()
    }
  })
  it('a table that lists how many trades each row has explains its faded figures itself, unless a figure rests on fewer', () => {
    const trades = { label: 'Trades', fmt: 'count', kind: 'count', unit: 'trades', key: 'trades' }
    const rate = { label: 'Win rate', fmt: 'pct', kind: 'rate', unit: 'trades', key: 'win_rate' }
    const table = n2 => ({ view: 'table', sourceKey: 'closed_trades', scope: {}, measures: [trades, rate], value: {},
      rows: [{ label: 'Had a stop', v1: 51, n1: 51, s1: '', v2: 0.55, n2: 51, s2: '', n: 51 }, { label: 'No stop set', v1: 9, n1: 9, s1: '', v2: 0.66, n2, s2: 'small', n: 9 }] })
    const { unmount } = render(<EngineWidget card={{ payload: table(9) }} />)
    expect(screen.getByText('66.0%', { exact: false, selector: 'td' }).title).toBe('Small sample')
    expect(screen.queryByTestId('small-key')).toBeNull()
    unmount()
    render(<EngineWidget card={{ payload: table(7) }} />)
    expect(screen.getByTestId('small-key')).toBeInTheDocument()
  })
  it('CONTROL: says nothing about fading when no figure is faded', () => {
    render(<EngineWidget card={{ payload: { ...AVG, rows: [AVG.rows[2]] } }} />)
    expect(screen.queryByTestId('small-key')).toBeNull()
  })
})

describe('several empty widgets on one board', () => {
  it('a hushed one says only that there is nothing; the reason is another widget\'s to give', () => {
    render(<EngineWidget card={card()} hush />)
    expect(screen.getByText(NOTHING_YET)).toBeInTheDocument()
    expect(screen.queryByText(/Widen the range/)).toBeNull()
    expect(screen.queryByText('Log a trade')).toBeNull()
  })
})

describe('until the figures arrive', () => {
  it('draws the shape it is about to be, and says "Loading" once, to a screen reader only', () => {
    for (const kind of ['number', 'chart', 'bar', 'table', 'list', 'part']) {
      const { container, unmount } = render(<Waiting kind={kind} />)
      expect(screen.getByRole('status')).toHaveAttribute('data-kind', kind)
      expect(container.querySelectorAll('i').length, kind).toBeGreaterThan(0)
      expect(screen.getByText(LOADING_SENTENCE)).toHaveClass('sr-only')
      unmount()
    }
  })
  it('a part that may end as one sentence waits as one line', () => {
    const { container } = render(<Waiting kind="line" />)
    expect(container.querySelectorAll('i')).toHaveLength(1)
  })
})

describe('one trade in a list of trades', () => {
  const LIST = { view: 'list', sourceKey: 'closed_trades', scope: {}, def: { measures: [{ key: 'net_pnl' }, { key: 'total_r' }] },
    measures: [{ label: 'Net P&L', fmt: 'money', kind: 'sum', unit: 'trades' }, { label: 'Total R', fmt: 'r', kind: 'sum', unit: 'trades' }],
    rows: [{ label: 'META', label2: '2026-10-21', v1: 20, n1: 1, s1: '', v2: 1, n2: 1, s2: '', n: 1 }, { label: 'META', label2: '2026-10-20', v1: 10, n1: 1, s1: '', v2: 0.5, n2: 1, s2: '', n: 1 }] }
  const asked = []
  let rows = []
  beforeEach(() => {
    asked.length = 0
    rows = [{ id: 't-9', symbol: 'META', side: 'Long', day: '2026-10-20', net: 10, r: 0.5 }]
    vi.stubGlobal('fetch', vi.fn((url, init) => { asked.push([String(url), JSON.parse(init.body)]); return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ rows, more: 0 }) }) }))
  })
  afterEach(() => { vi.unstubAllGlobals() })
  function Where() { return <p data-testid="where">{useLocation().pathname}</p> }
  const draw = (chart = null) => render(
    <MemoryRouter initialEntries={['/journal']}><BoardChartContext value={chart}><EngineWidget card={{ payload: LIST }} symbols /></BoardChartContext><Where /></MemoryRouter>,
  )
  const press = async (n) => { fireEvent.click(document.querySelectorAll('[data-built-cell]')[n]); await act(async () => {}) }

  it('opens that trade: the row says which one, never every trade in its symbol', async () => {
    draw()
    await press(1)
    expect(asked).toHaveLength(1)
    expect(asked[0][1].cell).toEqual({ label: 'META', label2: '2026-10-20' })
    expect(screen.getByTestId('where').textContent).toBe('/journal-2-0/trade/t-9')
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('goes to the board\'s chart where there is one, with the way to its page beside it', async () => {
    const store = createPickStore()
    draw({ store, follows: true })
    await press(1)
    expect(store.get().sym).toBe('META')
    expect(screen.getByTestId('where').textContent).toBe('/journal')
    expect(screen.getByRole('dialog').querySelector('a[href="/journal-2-0/trade/t-9"]')).toBeTruthy()
  })
  it('lists what fits when it cannot tell which one, and opens nothing by guess', async () => {
    rows = [{ id: 't-1', symbol: 'META', day: '2026-10-20', net: 10, r: 0.5 }, { id: 't-2', symbol: 'META', day: '2026-10-20', net: 10, r: 0.5 }]
    draw()
    await press(1)
    expect(screen.getByTestId('where').textContent).toBe('/journal')
    expect(screen.getByRole('dialog', { name: 'META · Oct 20: the trades behind it' })).toBeTruthy()
  })
})
