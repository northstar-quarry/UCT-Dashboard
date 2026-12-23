/* Lane M (top-tier audit round 2): a long-press (right-click on desktop) on a ticker in the Options Flow tables opens
 * the SAME ticker actions menu as everywhere else in the app. It used to open the chart; a tap still does.
 * The load harness (fetch routes, fixture) is the one OptionsFlow.test.jsx uses. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import fs from 'node:fs'
import path from 'node:path'

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 1, email: 't@t.dev', role: 'admin', plan: 'paid' } }),
  AuthContext: { Provider: ({ children }) => children },
}))
vi.mock('../components/TickerPopup', () => ({
  default: ({ children }) => <span>{children}</span>,
}))

import OptionsFlow from './OptionsFlow.jsx'
import { aggregateCsv } from './optionsFlow/flowFactsEntry.js'
import { _resetFlowWorker, forgetLoaded } from './optionsFlow/flowWorkerClient.js'
import { _resetErCache } from './optionsFlow/flowLoadPolicy.js'

const CSV = fs.readFileSync(
  path.resolve(process.cwd(), 'src/pages/optionsFlow/__fixtures__/flow-sample.csv'), 'utf8')
const EXPECTED = aggregateCsv(CSV, { dateFilter: 'Last1' })
class RO { observe() {} unobserve() {} disconnect() {} }

function mockFetch() {
  return vi.fn((url) => {
    const u = String(url)
    const json = (body, headers = {}) => Promise.resolve({
      ok: true, status: 200,
      headers: { get: (k) => headers[k.toLowerCase()] ?? null },
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(JSON.stringify(body)),
    })
    if (u.includes('/api/flow/aggregate')) return json({ ok: true, stats: EXPECTED.stats, D: EXPECTED.D }, { 'x-flow-version': '1' })
    if (u.includes('/api/flow/version')) return json({ version: 1 })
    if (u.includes('/api/calendar')) return json({ week_start: '2026-08-24', days: {} })
    if (u.includes('/api/flow/data') || u.includes('-data')) {
      return Promise.resolve({
        ok: true, status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'x-flow-version' ? '1' : null) },
        text: () => Promise.resolve(CSV),
      })
    }
    return json([])
  })
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', RO)
  _resetErCache()
  forgetLoaded()
  _resetFlowWorker()
  vi.stubGlobal('fetch', mockFetch())
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('Options Flow: long-press a ticker', () => {
  it('opens the shared ticker actions menu for that ticker (right-click on desktop is the same door)', async () => {
    render(<MemoryRouter><OptionsFlow /></MemoryRouter>)
    // The Leaderboard tab's ticker column (the Top Flow table is the same ChartHoldCell).
    await waitFor(() => expect(document.body.textContent).toContain(String(EXPECTED.D.totalTrades)), { timeout: 15000 })
    fireEvent.click(screen.getAllByRole('button', { name: /^leaderboard$/i })[0])
    const cell = await waitFor(() => {
      const td = [...document.querySelectorAll('td')].find((n) => /^[A-Z]{1,5}$/.test(n.firstChild?.textContent || ''))
      expect(td).toBeTruthy()
      return td
    }, { timeout: 15000 })
    const sym = cell.firstChild.textContent
    // CONTROL: no menu before the press.
    expect(screen.queryByRole('button', { name: /full research/i })).toBeNull()
    fireEvent.contextMenu(cell, { clientX: 40, clientY: 60 })
    const research = await screen.findByRole('button', { name: /full research/i })
    // It is the menu for THIS ticker (Ask the UCT Agent about <sym>).
    const menu = research.parentElement
    expect(within(menu).getByText(new RegExp(`about ${sym}`))).toBeInTheDocument()
  }, 30000)
})
