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

const META = { filters: [
  { key: 'sector', label: 'Sector', presets: [{ label: 'Any' }, { label: 'Technology', op: 'eq', value: 'Technology' }] },
  { key: 'rs_rank', label: 'RS Rank', type: 'range', allow_custom: true, presets: [{ label: 'Any' }, { label: 'Over 80', op: 'gte', min: 80 }] },
], views: [{ key: 'overview', label: 'Overview', columns: ['ticker', 'price'] }], picker_hidden: [] }
let saved, scans, calls, scanAnswer
const reply = (body, status = 200) => Promise.resolve({ ok: status < 400, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) })
beforeEach(() => {
  window.localStorage.clear()
  saved = [{ id: 12, name: 'Semis', updated_at: 1, spec: { terminal_table: true, filters: [{ key: 'rs_rank', op: 'gte', min: 80 }], sort: { key: 'rs_rank', dir: 'desc' }, columns: ['ticker', 'price'] } }]
  scans = []; calls = []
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
})
