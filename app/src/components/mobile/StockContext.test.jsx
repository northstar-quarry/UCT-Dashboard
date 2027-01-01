// "Your context" on the stock page (ROUND-2 #9, Lane CTX): only parts with data render, money is marked for privacy
// mode, an alert row opens ITS editor, and the section never shifts the page (top when known, else last).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'

vi.mock('../chart/pane/ChartPane', () => ({ default: () => <div data-testid="pane" /> }))
vi.mock('./haptics', () => ({ default: { tap() {}, success() {}, warn() {} } }))
vi.mock('../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: true }) }))
vi.mock('../../pages/charts/widgets/DockEarnings', () => ({ default: () => <div>earnings table</div> }))
vi.mock('../../pages/charts/widgets/DockNews', () => ({ default: () => <div data-testid="news">news list</div> }))
const sheet = vi.hoisted(() => ({ last: null }))
vi.mock('../../pages/charts/mobile/MobileAlertSheet', () => ({
  default: (props) => { sheet.last = props; return <div data-testid="alert-sheet" data-edit={props.editId} /> },
}))

import StockContext, { contextKey, contextParts, symAlerts } from './StockContext'
import { StockSections } from './StockPage'
import { SHEET_ALERTS_KEY } from '../../pages/charts/mobile/alertSheetModel'

const CTX = {
  sym: 'NVDA',
  lists: [{ id: 'w2', name: 'Flagged', flagged: true }, { id: 'w1', name: 'Swing ideas', flagged: false }],
  position: { side: 'Long', shares: 40, avg_cost: 115, opened: '2026-11-20', lots: 2 },
  trades: [{ side: 'Long', shares: 10, exit_date: '2026-12-10', pnl: -20, pnl_pct: -2, result: 'Loss' }],
  uct: { uct20: true, wire: { date: '2026-12-23', mentions: 2 }, scanner: { setups: [{ key: 'remount', label: 'Remount' }] },
    earnings: { date: '2027-02-25', timing: 'amc' }, rs: 97 },
  failed: [],
}
const ALERTS = [
  { id: 'a1', sym: 'NVDA', target_price: 190, direction: 'above', is_active: 1 },
  { id: 'a2', sym: 'NVDA', alert_type: 'pct_move', target_price: 5, direction: 'below', is_active: 1, repeat: 1 },
  { id: 'a3', sym: 'AMD', target_price: 100, direction: 'above', is_active: 1 },
  { id: 'a4', sym: 'NVDA', target_price: 150, direction: 'below', is_active: 0, triggered_at: '2026-12-01T15:00:00Z' },
]
const EMPTY = { sym: 'NVDA', lists: [], position: null, trades: [], uct: null, failed: [] }

let answers
beforeEach(() => {
  sheet.last = null
  answers = { ctx: CTX, alerts: ALERTS }
  globalThis.fetch = vi.fn(async (url) => {
    const u = String(url)
    const body = u.startsWith('/api/me/ticker-context/') ? answers.ctx
      : u.startsWith('/api/watchlist-alerts') ? answers.alerts
        : u.includes('fundamentals-full') ? { about: 'Designs GPUs.' } : { market_cap: '$4.41T' }
    return { ok: true, status: 200, json: async () => body }
  })
})

const wrap = (ui, seed = []) => render(
  <SWRConfig value={{ provider: () => new Map(seed), dedupingInterval: 0 }}>{ui}</SWRConfig>)

describe('the model', () => {
  it('only armed alerts on this symbol', () => {
    expect(symAlerts(ALERTS, 'nvda').map((a) => a.id)).toEqual(['a1', 'a2'])
  })
  it('only the parts with data, in page order; nothing = no section', () => {
    expect(contextParts(CTX, [1])).toEqual(['alerts', 'position', 'trades', 'lists', 'uct'])
    expect(contextParts(EMPTY, [])).toEqual([])
    expect(contextParts({ ...EMPTY, uct: { uct20: false, wire: null, scanner: null, earnings: null, rs: null } }, [])).toEqual([])
    expect(contextParts({ ...EMPTY, uct: { rs: 0 } }, [])).toEqual(['uct'])
  })
})

describe('StockContext', () => {
  it('draws each part with data, in the member\'s words', async () => {
    wrap(<StockContext sym="NVDA" />)
    const sec = await screen.findByTestId('stock-context')
    await waitFor(() => expect(sec.querySelector('[data-part="alerts"]')).not.toBeNull())
    expect(sec.textContent).toContain('Above $190.00')
    expect(sec.textContent).toContain('\u22125% on the day')
    expect(sec.textContent).toContain('Long 40 shares')
    expect(sec.textContent).toContain('avg $115.00')
    expect(sec.textContent).toContain('since Nov 20')
    expect(sec.textContent).toContain('Sold Dec 10')
    expect(sec.textContent).toContain('\u2212$20.00 (\u22122.00%)')
    expect(sec.textContent).toContain('Flagged')
    expect(sec.textContent).toContain('On the UCT 20')
    expect(sec.textContent).toContain("In today's Morning Wire")
    expect(sec.textContent).toContain('Scanner: Remount')
    expect(sec.textContent).toMatch(/Earnings Feb 25(, 2027)?, after the close/)     // (the year: only while it is not this one)
    expect(sec.textContent).toContain('RS 97')
    expect(sec.textContent).not.toContain('$100.00')          // AMD's alert
    expect(sec.textContent).not.toContain('$150.00')          // a fired one
  })

  it('every money figure and share count is marked for privacy mode', async () => {
    wrap(<StockContext sym="NVDA" />)
    const sec = await screen.findByTestId('stock-context')
    const priv = [...sec.querySelectorAll('[data-private]')].map((n) => n.textContent)
    expect(priv).toEqual(expect.arrayContaining(['40', '$115.00', '\u2212$20.00 (\u22122.00%)']))
  })

  it('a tap on an alert opens THAT alert\'s editor in the alert sheet', async () => {
    wrap(<StockContext sym="NVDA" />)
    const row = await screen.findByRole('button', { name: 'Edit alert: Above $190.00' })
    fireEvent.click(row)
    expect((await screen.findByTestId('alert-sheet')).dataset.edit).toBe('a1')
    expect(sheet.last.sym).toBe('NVDA')
    sheet.last.onClose()
    await waitFor(() => expect(screen.queryByTestId('alert-sheet')).toBeNull())
  })

  it('nothing to show = no section at all', async () => {
    answers = { ctx: EMPTY, alerts: [] }
    wrap(<StockContext sym="NVDA" />)
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByTestId('stock-context')).toBeNull()
  })

  it('a free member (uct null) sees their own parts and no UCT row', async () => {
    answers = { ctx: { ...CTX, uct: null }, alerts: [] }
    wrap(<StockContext sym="NVDA" />)
    const sec = await screen.findByTestId('stock-context')
    expect(sec.querySelector('[data-part="uct"]')).toBeNull()
    expect(sec.querySelector('[data-part="position"]')).not.toBeNull()
  })
})

describe('the stock page places it without shifting anything', () => {
  const order = () => {
    const sec = screen.getByTestId('stock-sections')
    return [...sec.children].map((n) => n.dataset.testid === 'stock-context' ? 'context'
      : n.querySelector?.('[data-testid="stock-key-stats"]') ? 'stats'
        : n.querySelector?.('[data-testid="news"]') ? 'news' : null).filter(Boolean)
  }
  it('not known when the page mounts: it lands LAST, under News', async () => {
    wrap(<StockSections sym="NVDA" row={null} />)
    await screen.findByTestId('stock-context')
    expect(screen.getByTestId('stock-context').dataset.placement).toBe('bottom')
    expect(order()).toEqual(['stats', 'news', 'context'])
  })
  it('already known (opened before): it paints WITH the page, above the key stats', async () => {
    wrap(<StockSections sym="NVDA" row={null} />, [[contextKey('NVDA'), { data: CTX }], [SHEET_ALERTS_KEY, { data: ALERTS }]])
    const sec = screen.getByTestId('stock-context')                 // first render, no wait
    expect(sec.dataset.placement).toBe('top')
    expect(order()).toEqual(['context', 'stats', 'news'])
  })
})

describe('desktop parity: the research page Overview draws the same section, last', () => {
  it('OverviewTab mounts StockContext as its last card', async () => {
    const { default: OverviewTab } = await import('../../pages/research/tabs/OverviewTab')
    wrap(<OverviewTab sym="NVDA" stats={{}} analyst={{}} ai={{}} row={null} reportState="ready" error={false} mutate={() => {}} />)
    const sec = await screen.findByTestId('stock-context')
    expect(sec.textContent).toContain('On the UCT 20')
    expect(sec.parentElement.lastElementChild).toBe(sec)
  })
})
