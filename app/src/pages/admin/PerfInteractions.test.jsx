import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import PerfInteractions from './PerfInteractions'

const stats = (o) => ({ samples: 20, p50: 16, p95: 250, p100: 1200, le_40: 10, le_40_pct: 50, n: [10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 10], ...o })
const BODY = {
  interactions: {
    days: 7, serving_build: 'AbC12_-9', detail_pct: 25, cells_total: 2,
    by_type: [{ measure: 'input', type: 'flip-key', ...stats() }],
    by_type_members: [{ measure: 'input', type: 'flip-key', ...stats({ samples: 7, p100: 80 }) }],
    buffer: [
      { client: 'browser', type: 'flip-key', rig: false, decisions: 10, flips: 9, full: 1, hit_pct: 90, reasons: { stale: 1 } },
      { client: 'browser', type: 'flip-key', rig: true, decisions: 234, flips: 133, full: 101, hit_pct: 56.8, reasons: { 'shadow-other-row': 37, 'no-front': 24 } },
    ],
    cells: [
      { measure: 'input', type: 'flip-key', client: 'browser', build: 'AbC12_-9', reports: 3, cohort: ['device-store'],
        board: { charts: 2, widgets: ['chart', 'news'], groups: 1, max_per_group: 2, tf: 'intraday-other' },
        device: { memory: '>=8', cores: '<=8', dpr: '2x', viewport: '<=1920' }, ...stats() },
      { measure: 'content', type: 'typed', client: 'desktop', build: 'Old00000', reports: 1, cohort: ['rig'],
        board: { charts: 0, widgets: [], groups: 0, max_per_group: 0, tf: 'none' },
        device: { memory: 'unknown', cores: '<=4', dpr: '1x', viewport: '<=1440' }, ...stats({ samples: 4, le_40_pct: 100 }) },
    ],
    loaf: [{ build: 'AbC12_-9', chunk: 'StockChart', fn: 'Ur.setData', pos: 12345, count: 6, total_ms: 600, max_ms: 140, forced_ms: 40, reports: 2, source: 'src/components/StockChart.jsx:42' }],
    counters: [{ day: '2026-12-01', 'fast-inferred': 2 }],
    legend: { input: 'IN', content: 'CO', percentiles: 'PC', board: 'BO', loaf: 'LO', buffer: 'BU', rig: 'RI' },
  },
}

afterEach(() => vi.unstubAllGlobals())

describe('PerfInteractions', () => {
  it('shows each type, each board x device x build row, and the long-frame scripts with their source line', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => BODY }))
    vi.stubGlobal('fetch', fetchMock)
    render(<PerfInteractions />)
    expect(await screen.findAllByTestId('rum-cell-row')).toHaveLength(2)
    expect(fetchMock.mock.calls[0][0]).toBe('/api/admin/perf?interaction_days=7')
    const [type] = screen.getAllByTestId('rum-type-row')
    expect(type.textContent).toContain('flip-key')
    expect(type.textContent).toContain('1,200 ms')
    expect(type.textContent).toContain('50.0%')
    const [loaf] = screen.getAllByTestId('rum-loaf-row')
    expect(loaf.textContent).toContain('src/components/StockChart.jsx:42')
    expect(screen.getByText(/AbC12_-9 \(serving\)/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Build'), { target: { value: 'Old00000' } })
    const rows = screen.getAllByTestId('rum-cell-row')
    expect(rows).toHaveLength(1)
    expect(within(rows[0]).getByText('typed')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '30 days' }))
    expect(fetchMock.mock.calls.at(-1)[0]).toBe('/api/admin/perf?interaction_days=30')
  })

  it('shows the double buffer hit rate and its reasons, the rig apart from the members, and reads every table with or without the rig', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => BODY })))
    render(<PerfInteractions />)
    const rows = await screen.findAllByTestId('rum-buffer-row')
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toContain('members')
    expect(rows[0].textContent).toContain('90.0%')
    expect(rows[0].textContent).toContain('stale 1')
    expect(rows[1].textContent).toContain('rig')
    expect(rows[1].textContent).toContain('56.8%')
    expect(rows[1].textContent).toContain('shadow-other-row 37 · no-front 24')
    expect(screen.getAllByTestId('rum-type-row')[0].textContent).toContain('1,200 ms')     // everyone
    fireEvent.change(screen.getByLabelText('Who'), { target: { value: 'members' } })
    expect(screen.getAllByTestId('rum-buffer-row')).toHaveLength(1)
    expect(screen.getByTestId('rum-buffer-row').textContent).toContain('90.0%')
    expect(screen.getAllByTestId('rum-cell-row')).toHaveLength(1)
    expect(screen.getByTestId('rum-cell-row').textContent).toContain('device-store')
    expect(screen.getAllByTestId('rum-type-row')[0].textContent).toContain('80 ms')        // the rollup without the rig
    fireEvent.change(screen.getByLabelText('Who'), { target: { value: 'rig' } })
    expect(screen.getByTestId('rum-buffer-row').textContent).toContain('56.8%')
    expect(screen.getByTestId('rum-cell-row').textContent).toContain('typed')
    expect(screen.queryAllByTestId('rum-type-row')).toHaveLength(0)
  })

  it('a read from a server before the buffer counts still renders', async () => {
    const old = { interactions: { ...BODY.interactions } }
    delete old.interactions.buffer
    delete old.interactions.by_type_members
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => old })))
    render(<PerfInteractions />)
    expect(await screen.findAllByTestId('rum-cell-row')).toHaveLength(2)
    expect(screen.queryAllByTestId('rum-buffer-row')).toHaveLength(0)
    expect(screen.getByText('No decision reported in this window yet.')).toBeTruthy()
  })

  it('says so when the read fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 403, json: async () => ({}) })))
    render(<PerfInteractions />)
    expect((await screen.findByRole('alert')).textContent).toContain('403')
  })

  it('a board and a device read as words', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => BODY })))
    render(<PerfInteractions />)
    const [first, second] = await screen.findAllByTestId('rum-cell-row')
    expect(first.textContent).toContain('2 charts · 2 widget types · 1 linked · max 2/group · intraday-other')
    expect(first.textContent).toContain('>=8 GB · <=8 cores · 2x · <=1920 px')
    expect(second.textContent).toContain('no board')
  })
})
