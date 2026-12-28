// The phone stock page's top (UX audit 2026-12-27, finding 5): a price line, range chips and Chart · Alert · Watchlist.
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { vi, afterEach, beforeEach, test, expect } from 'vitest'
import ResearchPhoneBar, { rangeCloses, SPARK_RANGES } from './ResearchPhoneBar'

vi.mock('../../components/TickerActions', () => ({
  default: ({ menu }) => <div data-testid="ticker-menu" data-section={menu.section || ''}>{menu.sym}</div>,
  useTickerActions: () => {
    const [menu, setMenu] = require('react').useState(null)
    return { menu, openMenu: (e, sym, o = {}) => setMenu({ sym, ...o }), closeMenu: () => setMenu(null) }
  },
}))

const realMM = window.matchMedia
const phone = (on) => {
  window.matchMedia = (q) => ({ matches: on && /max-width:\s*640px/.test(q) && !/min-width/.test(q), media: q,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} })
}
const closes = Array.from({ length: 300 }, (_, i) => 100 + i)
beforeEach(() => {
  globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ bars: closes.map((c) => ({ c })) }), { status: 200 }))
})
afterEach(() => { cleanup(); window.matchMedia = realMM; delete globalThis.fetch })

function Where() { const l = useLocation(); return <div data-testid="where">{l.pathname + l.search}</div> }
const ui = () => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <MemoryRouter initialEntries={['/research/NVDA']}>
      <Routes><Route path="*" element={<><ResearchPhoneBar sym="NVDA" /><Where /></>} /></Routes>
    </MemoryRouter>
  </SWRConfig>,
)

test('on a phone: the price line (one daily-bars read), range chips, and the three actions', async () => {
  phone(true)
  ui()
  await waitFor(() => expect(screen.getByTestId('research-sparkline').querySelector('svg')).toBeTruthy())
  expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  expect(String(globalThis.fetch.mock.calls[0][0])).toBe('/api/bars/NVDA?tf=D&bars=252')
  for (const name of ['Chart', 'Alert', 'Watchlist']) expect(screen.getByRole('button', { name })).toBeTruthy()
  expect(screen.getByRole('button', { name: '3M' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: '1Y' }))
  expect(screen.getByRole('button', { name: '1Y' }).getAttribute('aria-pressed')).toBe('true')
})

test('Chart opens the chart on this symbol; Alert opens the hub\'s own alert form over the page', () => {
  phone(true)
  ui()
  fireEvent.click(screen.getByRole('button', { name: 'Alert' }))
  expect(screen.getByTestId('where').textContent).toBe('/research/NVDA?hub=NVDA&alert=auto')
  fireEvent.click(screen.getByRole('button', { name: 'Chart' }))
  expect(screen.getByTestId('where').textContent).toMatch(/^\/charts\?sym=NVDA$/)
})

test('Watchlist opens the shared ticker menu on its list picker', () => {
  phone(true)
  ui()
  fireEvent.click(screen.getByRole('button', { name: 'Watchlist' }))
  expect(screen.getByTestId('ticker-menu').getAttribute('data-section')).toBe('list')
})

test('above the phone tier nothing is fetched, and the CSS hides the bar (desktop and tablet unchanged)', async () => {
  phone(false)
  ui()
  await new Promise((r) => setTimeout(r, 20))
  expect(globalThis.fetch).not.toHaveBeenCalled()
  const css = readFileSync(join(process.cwd(), 'src/pages/research/ResearchPage.module.css'), 'utf8')
  expect(css).toMatch(/\.phoneBar \{ display: none; \}\n@media \(max-width: 640px\) \{\n  \.phoneBar \{ display: block;/)
})

test('rangeCloses keeps the last n closes; the ranges are a month, a quarter and a year of sessions', () => {
  expect(rangeCloses([1, 2, 3, 4], 2)).toEqual([3, 4])
  expect(rangeCloses([1, 2], 5)).toEqual([1, 2])
  expect(rangeCloses(undefined, 3)).toEqual([])
  expect(SPARK_RANGES.map(([k]) => k)).toEqual(['1M', '3M', '1Y'])
})
