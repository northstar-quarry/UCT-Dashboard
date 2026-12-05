import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

// 2026-12-04: the QQQ hourly with extended hours hidden (?ext=0) headed $647.61 - an AFTER-HOURS
// bar - over a chart whose last visible bar read 654.56. With ?ext=0 the header price and change
// come from the last REGULAR-session bar.
vi.mock('../components/StockChart', () => ({
  default: () => <canvas data-testid="stock-chart" width={8} height={8} />,
}))
const { default: ChartRender } = await import('./ChartRender')

const U = (h, m) => Date.UTC(2026, 11, 4, h, m) / 1000 // ET = UTC-5 in December
const BARS = [
  { t: U(19, 30), c: 650.0 },  // 14:30 ET regular
  { t: U(20, 30), c: 654.56 }, // 15:30 ET regular (last RTH bar)
  { t: U(21, 0), c: 650.1 },   // 16:00 ET post
  { t: U(23, 0), c: 647.61 },  // 18:00 ET post
]
function stub() {
  vi.stubGlobal('fetch', vi.fn((input) => {
    const url = String(typeof input === 'string' ? input : (input?.url || ''))
    if (url.includes('/api/ticker-meta/')) return Promise.resolve({ ok: true, json: async () => ({ name: '' }) })
    if (url.includes('/api/bars/')) return Promise.resolve({ ok: true, json: async () => ({ bars: BARS }) })
    return Promise.resolve({ ok: false })
  }))
}
const mount = (q) => render(<MemoryRouter initialEntries={[`/r/chart?${q}`]}><ChartRender /></MemoryRouter>)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('ChartRender header with extended hours hidden', () => {
  it('?ext=0 reads price and change off the last regular-session bar', async () => {
    stub()
    mount('sym=QQQ&tf=60&ext=0')
    await waitFor(() => expect(screen.getByText('$654.56')).toBeTruthy())
    expect(screen.getByText(/\+0\.70%/)).toBeTruthy() // (654.56-650)/650 = 0.70%
    expect(screen.queryByText('$647.61')).toBeNull()
  })
  it('without ?ext=0 the header is unchanged (last bar)', async () => {
    stub()
    mount('sym=QQQ&tf=60')
    await waitFor(() => expect(screen.getByText('$647.61')).toBeTruthy())
  })
})
