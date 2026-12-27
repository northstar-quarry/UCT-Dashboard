// TABLE: the rows are the Screener's scan; a table is saved as a screen; a failed read is never an empty table.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'

// The virtual grid needs a measured box, which jsdom has not; it has its own tests. Here: what it is handed.
vi.mock('../../screener/shell/VirtualResults', () => ({
  default: (p) => (
    <div data-testid="grid" data-cols={p.columns.join(',')} data-more={String(!!p.hasMore)} data-syms={p.rows.map((r) => r.ticker).join(',')}>
      <button type="button" onClick={() => p.onSort(() => ({ key: 'price', dir: 'asc' }))}>sort by price</button>
    </div>
  ),
}))
import { expectNoAxeViolations } from '../../journal-2-0/a11y/axeHarness'
import BuildTablePanel from './BuildTablePanel'
import { handTable, takeTable } from '../../../agent/tableSlot'
import { encodeSpec } from '../../screener/shell/specUrl'

const META = { filters: [
  { key: 'sector', label: 'Sector', presets: [{ label: 'Any' }, { label: 'Technology', op: 'eq', value: 'Technology' }] },
  { key: 'rs_rank', label: 'RS Rank', type: 'range', allow_custom: true, presets: [{ label: 'Any' }, { label: 'Over 80', op: 'gte', min: 80 }] },
], views: [{ key: 'overview', label: 'Overview', columns: ['ticker', 'price'] }], picker_hidden: [] }
const LOGIC = { op: 'and', rules: [{ key: 'rs_rank', op: 'gte', min: 90 }] }
let saved, scans, calls, scanAnswer, alerts, alertsDown
const reply = (body, status = 200) => Promise.resolve({ ok: status < 400, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) })
beforeEach(() => {
  window.localStorage.clear()
  saved = [{ id: 12, name: 'Semis', updated_at: 1, spec: { terminal_table: true, filters: [{ key: 'rs_rank', op: 'gte', min: 80 }], sort: { key: 'rs_rank', dir: 'desc' }, columns: ['ticker', 'price'] } }]
  scans = []; calls = []; alerts = []; alertsDown = false
  scanAnswer = () => reply({ total: 2, rows: [{ ticker: 'NVDA', price: 1 }, { ticker: 'AMD', price: 2 }], snapshot_date: '2026-12-22', page: 1 })
  vi.stubGlobal('fetch', vi.fn((url, opts = {}) => {
    const u = String(url), body = opts.body ? JSON.parse(opts.body) : null
    if (u === '/api/screener/meta') return reply(META)
    if (u === '/api/screener/scan') { scans.push(body); return scanAnswer(body) }
    if (u.startsWith('/api/screener/saved-screens')) {
      if (!opts.method || opts.method === 'GET') return reply({ saved, starters: [] })
      calls.push([opts.method, u, body])
      if (opts.method === 'POST') { const rec = { id: 31, name: body.name, updated_at: 5, spec: body.spec }; saved = [...saved, rec]; return reply(rec) }
      if (opts.method === 'PUT') { saved = saved.map((s) => (u.endsWith(`/${s.id}`) ? { ...s, ...body, updated_at: 9 } : s)); return reply(saved[0]) }
      saved = saved.filter((s) => !u.endsWith(`/${s.id}`)); return reply({ deleted: true })
    }
    if (u.startsWith('/api/screener/spec-alerts')) {
      if (alertsDown) return reply({}, 500)
      if (!opts.method || opts.method === 'GET') return reply({ alerts })
      calls.push([opts.method, u, body])
      const m = /(\d+)\/(suspend|resume)$/.exec(u)
      if (m) alerts = alerts.map((a) => (a.id === Number(m[1]) ? { ...a, suspended: m[2] === 'suspend' } : a))
      else alerts = [...alerts, { id: 70 + alerts.length, suspended: false, ...body }]
      return reply({})
    }
    if (u === '/api/screener/to-watchlist') { if (opts.method === 'POST') { calls.push(['POST', u, body]); return reply({ added: 2, matched: 2, truncated: false }) } return reply({ max: 500 }) }
    if (u === '/api/screener/grammar' || (u === '/api/screener/compile' && !opts.method)) return reply({})
    if (u === '/api/screener/compile') return reply({ criteria: 'rs_rank >= 90', logic: LOGIC, explanation: [{ depth: 0, text: 'RS rank 90 or more' }], assumptions: ['near highs means within 5%'] })
    return reply({})
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const show = (props = {}) => render(
  <MemoryRouter><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}><BuildTablePanel {...props} /></SWRConfig></MemoryRouter>)
const pick = (id, value) => fireEvent.change(screen.getByTestId(id), { target: { value } })

describe('TABLE', () => {
  it('a new table reads the UCT universe, and picking stocks, a filter and a sort each change the one scan', async () => {
    const { container } = show()
    await screen.findByTestId('grid')
    expect(scans[0]).toMatchObject({ filters: [{ key: 'universe', op: 'eq', value: 'uct' }], sort: { key: 'rs_rank', dir: 'desc' } })
    expect(screen.getByTestId('terminal-table-count').textContent).toBe('2 stocks.')
    await waitFor(() => expect(screen.getByRole('option', { name: 'Technology' })).toBeTruthy())
    pick('terminal-table-stocks', 'sector:0')
    pick('terminal-table-add-filter', 'rs_rank')
    fireEvent.change(screen.getByLabelText('RS Rank'), { target: { value: 'Over 80' } })
    fireEvent.click(screen.getByRole('button', { name: 'sort by price' }))
    await waitFor(() => expect(scans.at(-1)).toMatchObject({
      filters: [{ key: 'sector', op: 'eq', value: 'Technology' }, { key: 'rs_rank', op: 'gte', min: 80 }], sort: { key: 'price', dir: 'asc' } }))
    await expectNoAxeViolations(container)
  })

  it('typed tickers: a name the Screener does not hold is named', async () => {
    show()
    await screen.findByTestId('grid')
    pick('terminal-table-stocks', 'typed')
    fireEvent.change(screen.getByTestId('terminal-table-tickers'), { target: { value: 'nvda amd zzzz' } })
    fireEvent.click(screen.getByRole('button', { name: 'Use these' }))
    expect((await screen.findByTestId('terminal-table-missing')).textContent).toContain('ZZZZ')
  })

  it('saves a new table as a screen, and it then reads as saved', async () => {
    show()
    await screen.findByTestId('grid')
    fireEvent.click(screen.getByTestId('terminal-table-save-as'))
    fireEvent.change(screen.getByTestId('terminal-table-name'), { target: { value: 'Mine' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.getByTestId('terminal-table').dataset.table).toBe('31'))
    expect(calls[0]).toMatchObject(['POST', '/api/screener/saved-screens', { name: 'Mine', spec: { terminal_table: true } }])
    expect(screen.queryByTestId('terminal-table-save')).toBeNull()
  })

  it('opens a saved table, keeps an edit through a reload, saves it, and deletes only after a second press', async () => {
    const first = show({ tableId: 12 })
    await screen.findByTestId('grid')
    expect(screen.getByTestId('grid').dataset.cols).toBe('ticker,price')
    fireEvent.click(screen.getByRole('button', { name: 'sort by price' }))
    expect(screen.getByTestId('terminal-table-save')).toBeTruthy()
    first.unmount()
    show({ tableId: 12 })
    fireEvent.click(await screen.findByTestId('terminal-table-save'))
    await waitFor(() => expect(screen.queryByTestId('terminal-table-save')).toBeNull())
    expect(calls[0]).toMatchObject(['PUT', '/api/screener/saved-screens/12', { spec: { sort: { key: 'price', dir: 'asc' } } }])
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(calls).toHaveLength(1)
    fireEvent.click(screen.getByTestId('terminal-table-delete'))
    await waitFor(() => expect(screen.getByTestId('terminal-table').dataset.table).toBe('new'))
    expect(calls[1].slice(0, 2)).toEqual(['DELETE', '/api/screener/saved-screens/12'])
  })

  it('a table that is gone says so, and starts no scan', async () => {
    show({ tableId: 99 })
    expect((await screen.findByTestId('terminal-table-gone')).textContent).toContain('no saved table 99')
    expect(scans).toHaveLength(0)
  })

  it('a failed read is an error with Retry, no match is an empty table: never confused', async () => {
    scanAnswer = () => Promise.resolve({ ok: false, status: 500, headers: { get: () => null }, json: async () => ({ detail: 'boom' }), text: async () => '' })
    show()
    expect((await screen.findByTestId('terminal-table-error')).textContent).toContain('not the same as no stocks matching')
    scanAnswer = () => reply({ total: 0, rows: [], snapshot_date: '2026-12-22', page: 1 })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect((await screen.findByTestId('terminal-table-empty')).textContent).toContain('No stock passes')
  })

  it('alert: on for the saved table, off again, and an edited table says the alert still watches the earlier one', async () => {
    show({ tableId: 12 })
    const btn = await screen.findByTestId('terminal-table-alert')
    expect(btn.textContent).toBe('Alert me')
    fireEvent.click(btn)
    await waitFor(() => expect(screen.getByTestId('terminal-table-alert').getAttribute('aria-pressed')).toBe('true'))
    expect(calls[0]).toEqual(['POST', '/api/screener/spec-alerts', { name: 'Semis', mode: 'both', saved_screen_id: 12, spec: { filters: [{ key: 'rs_rank', op: 'gte', min: 80 }] } }])
    // another version is saved: the alert is not moved silently
    pick('terminal-table-stocks', 'all')
    pick('terminal-table-stocks', 'uct')
    expect(screen.getByTestId('terminal-table-alert').disabled).toBe(true)
    fireEvent.click(screen.getByTestId('terminal-table-save'))
    fireEvent.click(await screen.findByTestId('terminal-table-alert-update'))
    await waitFor(() => expect(screen.queryByTestId('terminal-table-alert-update')).toBeNull())
    expect(alerts.map((a) => a.suspended)).toEqual([true, false])
    fireEvent.click(screen.getByTestId('terminal-table-alert'))
    await waitFor(() => expect(screen.getByTestId('terminal-table-alert').textContent).toBe('Alert me'))
    expect(alerts.every((a) => a.suspended)).toBe(true)
  })

  it('alert: none for an unsaved table or a fixed list, and a failed read is not "no alert"', async () => {
    const first = show()
    await screen.findByTestId('grid')
    expect(screen.queryByTestId('terminal-table-alert')).toBeNull()
    first.unmount()
    alertsDown = true
    show({ tableId: 12 })
    expect(await screen.findByText(/Alerts could not be read/)).toBeTruthy()
    expect(screen.queryByTestId('terminal-table-alert')).toBeNull()
  })

  it('makes a watchlist of the stocks, and a plain-English description becomes the rules of the scan', async () => {
    const both = scanAnswer
    scanAnswer = (q) => (q.logic ? reply({ total: 1, rows: [{ ticker: 'NVDA', price: 1 }], snapshot_date: '2026-12-22', page: 1 }) : both())
    const { container } = show({ tableId: 12 })
    fireEvent.click(await screen.findByTestId('terminal-table-watchlist'))
    await screen.findByText('New watchlist "Semis" with 2 stocks.')
    expect(calls[0][2]).toMatchObject({ name: 'Semis', spec: { filters: [{ key: 'rs_rank', op: 'gte', min: 80 }] } })
    fireEvent.click(await screen.findByTestId('terminal-table-describe'))
    fireEvent.change(await screen.findByLabelText('Describe it'), { target: { value: 'strong stocks near highs' } })
    fireEvent.click(screen.getByRole('button', { name: 'Write criteria' }))
    expect(await screen.findByText(/near highs means within 5%/)).toBeTruthy()
    await waitFor(() => expect(scans.at(-1).logic).toEqual(LOGIC))
    await waitFor(() => expect(screen.getByTestId('grid').dataset.syms).toBe('NVDA'))
    await expectNoAxeViolations(container)
    fireEvent.click(screen.getByTestId('terminal-table-drop-rules'))
    // the scan hook keeps this table's earlier answer, so the proof is the rows, not another request
    await waitFor(() => expect(screen.getByTestId('grid').dataset.syms).toBe('NVDA,AMD'))
    expect(screen.queryByTestId('terminal-table-drop-rules')).toBeNull()
  })

  it('"Test it" takes the place of the rows and gives them back', async () => {
    show(); await screen.findByTestId('grid')
    fireEvent.click(screen.getByTestId('terminal-table-test-it'))
    expect(screen.queryByTestId('grid')).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: 'Back to the table' }))
    expect(await screen.findByTestId('grid')).toBeTruthy()
  })
})

describe('a screen handed over by UCT Agent', () => {
  const show = (props) => render(<MemoryRouter><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><BuildTablePanel {...props} /></SWRConfig></MemoryRouter>)
  const spec = (min) => encodeSpec({ filters: { rs_rank: { op: 'gte', min }, sector: { op: 'eq', value: 'Technology' } }, sort: { key: 'price', dir: 'asc' }, logic: { any: [{ key: 'price', op: 'gt', min: 5 }] } })
  afterEach(() => { takeTable() })
  it('opens with exactly its stocks and order, and says where it came from', async () => {
    handTable(spec(90))
    show()
    await screen.findByTestId('terminal-table-handed')
    await waitFor(() => expect(scans.at(-1)).toMatchObject({ sort: { key: 'price', dir: 'asc' }, logic: { any: [{ key: 'price', op: 'gt', min: 5 }] } }))
    expect(scans.at(-1).filters).toEqual(expect.arrayContaining([{ op: 'gte', min: 90, key: 'rs_rank' }, { op: 'eq', value: 'Technology', key: 'sector' }]))
    expect(scans.at(-1).filters).toHaveLength(2)                     // the usual "UCT universe" is not slipped in: it would show fewer stocks
    expect(screen.queryByTestId('terminal-table-put-back')).toBeNull()
  })
  it('sets the table being made aside, through a second screen too, and brings it back', async () => {
    window.localStorage.setItem('uct.terminal.table.draft.new', JSON.stringify({ filters: [{ key: 'rs_rank', op: 'gte', min: 11 }], columns: ['ticker'], terminal_table: true }))
    show()
    await waitFor(() => expect(scans.at(-1)?.filters).toEqual([{ key: 'rs_rank', op: 'gte', min: 11 }]))
    for (const min of [90, 95]) {
      handTable(spec(min))
      await waitFor(() => expect(scans.at(-1).filters.find((f) => f.key === 'rs_rank').min).toBe(min))
    }
    fireEvent.click(await screen.findByTestId('terminal-table-put-back'))
    await waitFor(() => expect(scans.at(-1).filters).toEqual([{ key: 'rs_rank', op: 'gte', min: 11 }]))
    expect(screen.queryByTestId('terminal-table-handed')).toBeNull()
  })
  it('never replaces a saved table on screen', async () => {
    show({ tableId: '12' })
    await screen.findByTestId('grid')
    const n = scans.length
    handTable(spec(90))
    await new Promise((r) => setTimeout(r, 50))
    expect(scans).toHaveLength(n)
  })
})
