import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import LearningSet from './LearningSet'

const item = (id, over = {}) => ({
  id: `learn:${id}`, learning_id: id, source: 'learning', message: `ask ${id}`, expected: 'build',
  chart: { sym: 'AAPL', tf: 'D' }, kind: 'refusal', gate: null, lane: 'door', followup: false, judgeable: true,
  built: null, count: 1, distinct_members: 1, first_seen: '2026-12-01', last_seen: '2026-12-01', status: 'new', ...over,
})

// The server ranks by members; the page must show newest first.
const SET = {
  contract: 'uct.learning-set/1', status: 'new', count: 3,
  items: [
    item(1, { message: 'plot MSFT over this', kind: 'not_what_i_meant', count: 5, distinct_members: 4,
      first_seen: '2026-11-20', last_seen: '2026-12-02' }),
    item(2, { message: 'a fast cross', count: 2, distinct_members: 2, first_seen: '2026-12-03', last_seen: '2026-12-08' }),
    item(3, { message: 'old ask', first_seen: '2026-10-01', last_seen: '2026-10-02' }),
  ],
}

const ok = (body) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) })

function stub({ list = SET, post = () => ok({ ok: true }) } = {}) {
  const fetchMock = vi.fn((url, opts) => (opts?.method === 'POST' ? post(url, opts) : ok(list)))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('LearningSet admin section', () => {
  it('lists the items newest first with ask, kind, counts, status and dates', async () => {
    const fetchMock = stub()
    render(<LearningSet />)
    await waitFor(() => expect(screen.getAllByTestId('learning-row')).toHaveLength(3))
    const rows = screen.getAllByTestId('learning-row')
    expect(rows.map((r) => r.cells[0].textContent)).toEqual(['a fast cross', 'plot MSFT over this', 'old ask'])
    const cells = [...rows[1].cells].map((c) => c.textContent)
    expect(cells.slice(0, 6)).toEqual(['plot MSFT over this', 'not_what_i_meant', '5', '4', '2026-11-20', '2026-12-02'])
    expect(within(rows[1]).getByRole('button', { name: 'New' }).getAttribute('aria-pressed')).toBe('true')
    expect(fetchMock.mock.calls[0][0]).toBe('/api/admin/indicator-demand/learning-set?status=new&limit=500')
    expect(screen.queryByTestId('learning-empty')).toBeNull()
  })

  it('refetches with the chosen status filter', async () => {
    const fetchMock = stub()
    render(<LearningSet />)
    await waitFor(() => expect(screen.getAllByTestId('learning-row')).toHaveLength(3))
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'fixed' } })
    await waitFor(() => expect(fetchMock.mock.calls.at(-1)[0])
      .toBe('/api/admin/indicator-demand/learning-set?status=fixed&limit=500'))
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'all' } })
    await waitFor(() => expect(fetchMock.mock.calls.at(-1)[0])
      .toBe('/api/admin/indicator-demand/learning-set?status=all&limit=500'))
  })

  it('marks an item fixed optimistically and posts the status', async () => {
    let resolvePost
    const fetchMock = stub({ post: () => new Promise((r) => { resolvePost = r }) })
    render(<LearningSet />)
    await waitFor(() => expect(screen.getAllByTestId('learning-row')).toHaveLength(3))
    const row = screen.getAllByTestId('learning-row')[0]
    fireEvent.click(within(row).getByRole('button', { name: 'Fixed' }))
    // optimistic: flipped before the server answers
    expect(screen.getAllByTestId('learning-row')[0].dataset.status).toBe('fixed')
    expect(within(row).getByRole('button', { name: 'Fixed' }).getAttribute('aria-pressed')).toBe('true')
    const [url, opts] = fetchMock.mock.calls.at(-1)
    expect(url).toBe('/api/admin/indicator-demand/learning-set/2/status')
    expect(opts.method).toBe('POST')
    expect(JSON.parse(opts.body)).toEqual({ status: 'fixed' })
    resolvePost({ ok: true, status: 200, json: () => Promise.resolve({ ok: true }) })
    await waitFor(() => expect(within(row).getByRole('button', { name: 'New' }).disabled).toBe(false))
    expect(screen.getAllByTestId('learning-row')[0].dataset.status).toBe('fixed')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('rolls back and says so when the status change fails', async () => {
    stub({ post: () => Promise.resolve({ ok: false, status: 404 }) })
    render(<LearningSet />)
    await waitFor(() => expect(screen.getAllByTestId('learning-row')).toHaveLength(3))
    const row = screen.getAllByTestId('learning-row')[0]
    fireEvent.click(within(row).getByRole('button', { name: "Won't fix" }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/item 2.*HTTP 404/))
    expect(screen.getAllByTestId('learning-row')[0].dataset.status).toBe('new')
    expect(within(row).getByRole('button', { name: 'New' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('CONTROL: an empty list shows a plain empty message, no table', async () => {
    stub({ list: { contract: 'uct.learning-set/1', status: 'new', count: 0, items: [] } })
    render(<LearningSet />)
    await waitFor(() => expect(screen.getByTestId('learning-empty').textContent).toBe('No learning items for this filter.'))
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryAllByTestId('learning-row')).toHaveLength(0)
  })
})
