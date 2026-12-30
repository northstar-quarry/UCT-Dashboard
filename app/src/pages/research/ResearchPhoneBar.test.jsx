// The phone stock page's top (UX audit 2026-12-27, finding 5): a price line, range chips and Chart · Alert · Watchlist.
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation, useNavigationType } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { vi, afterEach, beforeEach, test, expect } from 'vitest'
import ResearchPhoneBar, { rangeCloses, rangeChange, SPARK_RANGES, sparksUrl } from './ResearchPhoneBar'

vi.mock('../../components/TickerActions', async () => {
  const { useState } = await import('react')
  return {
    default: ({ menu }) => <div data-testid="ticker-menu" data-section={menu.section || ''}>{menu.sym}</div>,
    useTickerActions: () => {
      const [menu, setMenu] = useState(null)
      return { menu, openMenu: (e, sym, o = {}) => setMenu({ sym, ...o }), closeMenu: () => setMenu(null) }
    },
  }
})

const realMM = window.matchMedia
const realFetch = globalThis.fetch
/** The viewport: a phone (<= 640 px) or anything wider. */
const phone = (on) => {
  window.matchMedia = (q) => ({ matches: on && /max-width:\s*640px/.test(q) && !/min-width/.test(q), media: q,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} })
}
// 63 daily closes, 100 .. 162: what GET /api/screener/sparks answers for one name
const CLOSES = Array.from({ length: 63 }, (_, i) => 100 + i)
const answer = (closes) => new Response(JSON.stringify({ sessions: 63, sparks: { NVDA: { c: closes, asof: 20261229 } } }), { status: 200 })
beforeEach(() => { globalThis.fetch = vi.fn(async () => answer(CLOSES)) })
afterEach(() => { window.matchMedia = realMM; globalThis.fetch = realFetch })

function Where() {
  const l = useLocation()
  const how = useNavigationType()
  return <div data-testid="where" data-how={how}>{l.pathname + l.search}</div>
}
const ui = (entries = ['/research/NVDA'], sym = 'NVDA') => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
      <Routes><Route path="*" element={<><ResearchPhoneBar sym={sym} /><Where /></>} /></Routes>
    </MemoryRouter>
  </SWRConfig>,
)
const line = () => screen.queryByTestId('research-sparkline')
const urls = () => globalThis.fetch.mock.calls.map((c) => String(c[0]))

test('on a phone: one read of the price-line endpoint (never a bars URL), the line, the chips and the change of the range', async () => {
  phone(true)
  ui()
  await waitFor(() => expect(line().querySelector('svg')).toBeTruthy())
  expect(urls()).toEqual(['/api/screener/sparks?tickers=NVDA'])
  expect(urls().some((u) => u.includes('/api/bars'))).toBe(false)
  expect(screen.getAllByRole('button', { pressed: true }).map((b) => b.textContent)).toEqual(['3M'])
  expect(screen.getByTestId('research-range-change').textContent).toBe('+62.0%')      // 100 -> 162
  expect(line().getAttribute('aria-label')).toBe('NVDA, 3 months: up 62.0%')
  fireEvent.click(screen.getByRole('button', { name: '1W' }))
  expect(screen.getAllByRole('button', { pressed: true }).map((b) => b.textContent)).toEqual(['1W'])
  expect(screen.getByTestId('research-range-change').textContent).toBe('+3.2%')       // 157 -> 162
  fireEvent.click(screen.getByRole('button', { name: '1M' }))
  expect(screen.getByTestId('research-range-change').textContent).toBe('+14.9%')      // 141 -> 162
  expect(line().getAttribute('aria-label')).toBe('NVDA, 1 month: up 14.9%')
  expect(urls()).toHaveLength(1)                                                     // a range is a slice, not a request
})

test('a falling range reads down, in the loss colour class', async () => {
  phone(true)
  globalThis.fetch = vi.fn(async () => answer([...CLOSES].reverse()))               // 162 .. 100
  ui()
  await waitFor(() => expect(line().querySelector('svg')).toBeTruthy())
  expect(screen.getByTestId('research-range-change').textContent).toBe('-38.3%')
  expect(line().getAttribute('aria-label')).toBe('NVDA, 3 months: down 38.3%')
})

test('the symbol is asked in capitals, whatever the route spelled', async () => {
  phone(true)
  ui(['/research/nvda'], 'nvda')
  await waitFor(() => expect(line().querySelector('svg')).toBeTruthy())
  expect(urls()).toEqual(['/api/screener/sparks?tickers=NVDA'])
})

test('Chart opens the chart on this symbol', () => {
  phone(true)
  ui()
  fireEvent.click(screen.getByRole('button', { name: 'Chart' }))
  expect(screen.getByTestId('where').textContent).toBe('/charts?sym=NVDA')
})

test('Alert asks the ticker hub for its alert form over this page: the query is kept, and the entry is replaced', () => {
  phone(true)
  ui(['/today', '/research/NVDA?section=ai'])
  fireEvent.click(screen.getByRole('button', { name: 'Alert' }))
  expect(screen.getByTestId('where').textContent).toBe('/research/NVDA?section=ai&hub=NVDA&alert=auto')
  // replaced, never pushed: the hub door strips the two params with a replace as well, so Back still leaves in one step
  expect(screen.getByTestId('where').getAttribute('data-how')).toBe('REPLACE')
})

test('Watchlist opens the shared ticker menu on its list picker', () => {
  phone(true)
  ui()
  fireEvent.click(screen.getByRole('button', { name: 'Watchlist' }))
  expect(screen.getByTestId('ticker-menu').getAttribute('data-section')).toBe('list')
  expect(screen.getByTestId('ticker-menu').textContent).toBe('NVDA')
})

test('while the closes are on the way the room of the line is held, and the three actions already work', () => {
  phone(true)
  globalThis.fetch = vi.fn(() => new Promise(() => {}))
  ui()
  expect(line()).toBeTruthy()
  expect(line().getAttribute('aria-busy')).toBe('true')
  expect(line().querySelector('svg')).toBeNull()
  for (const name of ['Chart', 'Alert', 'Watchlist']) expect(screen.getByRole('button', { name })).toBeTruthy()
})

test.each([
  ['no closes in the store', () => answer([])],
  ['a single close', () => answer([141.8])],
  ['a refused read', () => new Response('', { status: 402 })],
  ['a failed read', () => { throw new TypeError('Failed to fetch') }],
])('with no line to draw (%s) there is no empty box and no chips, only the three actions', async (_why, respond) => {
  phone(true)
  globalThis.fetch = vi.fn(async () => respond())
  ui()
  await waitFor(() => expect(line()).toBeNull())
  expect(screen.queryByRole('group', { name: 'Range' })).toBeNull()
  for (const name of ['Chart', 'Alert', 'Watchlist']) expect(screen.getByRole('button', { name })).toBeTruthy()
})

test('above the phone tier it renders nothing and asks for nothing (tablet and desktop unchanged)', async () => {
  phone(false)
  ui()
  await new Promise((r) => setTimeout(r, 20))
  expect(screen.queryByTestId('research-phone-bar')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Chart' })).toBeNull()
  expect(globalThis.fetch).not.toHaveBeenCalled()
})

test('the ranges are slices of the one series: a week, a month, and all three months the endpoint answers', () => {
  expect(rangeCloses([1, 2, 3, 4], 2)).toEqual([3, 4])
  expect(rangeCloses([1, 2], 5)).toEqual([1, 2])
  expect(rangeCloses(undefined, 3)).toEqual([])
  expect(rangeChange([100, 110])).toBeCloseTo(10)
  expect(rangeChange([100])).toBeNull()
  expect(rangeChange([0, 5])).toBeNull()
  expect(rangeChange(undefined)).toBeNull()
  expect(SPARK_RANGES.map((r) => r.key)).toEqual(['1W', '1M', '3M'])
  expect(sparksUrl('BRK.B')).toBe('/api/screener/sparks?tickers=BRK.B')
  // the longest chip draws exactly what the server sends (api/services/screener/sparks.py SESSIONS)
  const server = readFileSync(join(process.cwd(), '..', 'api', 'services', 'screener', 'sparks.py'), 'utf8')
  const sessions = Number(/^SESSIONS = (\d+)$/m.exec(server)?.[1])
  expect(sessions).toBeGreaterThan(0)
  expect(SPARK_RANGES[SPARK_RANGES.length - 1].closes).toBe(sessions)
})

test('the stylesheet: every chip and action is a finger target wherever the bar is drawn (no phone-only floor)', () => {
  const css = readFileSync(join(process.cwd(), 'src/pages/research/ResearchPage.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const base = css.replace(/@media[^{]+\{(?:[^{}]|\{[^{}]*\})*\}/g, '')
  expect(base).toMatch(/\.phoneRange \{[^}]*min-height: var\(--tap-min\);[^}]*min-width: var\(--tap-min\);/)
  expect(base).toMatch(/\.phoneAction \{[^}]*min-height: var\(--tap-min\);/)
})
