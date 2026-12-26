/**
 * A tab's trades are fetched when the tab is opened (production, 2026-12-26).
 *
 * With the server's TOP 10 in use, first paint needs no raw trades, so none were fetched, and
 * nothing asked for them later: the Leaderboard read "0 tickers" beside 1,208 trades and OI Check
 * was empty. These run the REAL page with production's switches on and a server TOP 10 the page
 * accepts, which is the state that hid it: with the TOP 10 declined, the page fetched the trades
 * anyway and both tabs filled.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, waitFor, screen, fireEvent } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 1, email: 't@t.dev', role: 'admin', plan: 'paid' } }),
  AuthContext: { Provider: ({ children }) => children },
}))
vi.mock('../components/TickerPopup', () => ({ default: ({ children }) => <span>{children}</span> }))

import { aggregateCsv } from './optionsFlow/flowFactsEntry.js'
import { _resetFlowWorker, forgetLoaded } from './optionsFlow/flowWorkerClient.js'
import { _resetErCache } from './optionsFlow/flowLoadPolicy.js'
import { buildTopPickProduct } from './optionsFlow/flowTopPicksProduct.js'
import { partsFrom } from './optionsFlow/flowBootstrap.js'

const CSV = fs.readFileSync(
  path.resolve(process.cwd(), 'src/pages/optionsFlow/__fixtures__/flow-sample.csv'), 'utf8')
const RESULT = aggregateCsv(CSV, { dateFilter: 'Last1' })
const PARTS = {
  ...partsFrom(RESULT.D),
  TOP_PICKS: buildTopPickProduct(RESULT.D, { isEtfFn: () => false, generation: 'g1' }),
}
class RO { observe() {} unobserve() {} disconnect() {} }

let asked, tape, refuse
function answer(url) {
  const u = String(url)
  const json = (body, headers = {}, status = 200) => Promise.resolve({
    ok: status === 200, status, headers: { get: (k) => headers[k] ?? null },
    json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)),
  })
  const part = /[?&]part=([A-Za-z_]+)/.exec(u)?.[1]
  if (part) {
    asked.push(part)
    if (refuse.has(part)) return json({}, {}, 500)
    const body = part === 'bootstrap' ? { ok: true, stats: RESULT.stats, D: PARTS.bootstrap } : PARTS[part]
    return json(body, { 'X-Flow-Part': part, 'X-Flow-Version': '1' })
  }
  if (u.includes('/api/flow/version')) return json({ version: 1 })
  if (u.includes('etf-index-symbols')) return json({ ok: true, symbols: [], generation: 'g1' })
  if (u.includes('/api/calendar')) return json({ week_start: '2026-08-24', days: {} })
  if (u.includes('/api/flow/data')) { tape += 1; return new Promise(() => {}) }
  return json({})
}

let OptionsFlow
beforeAll(async () => {
  for (const k of ['PARTS', 'SERVER_TOPPICKS', 'PREHYDRATE', 'DEFER_TAPE']) vi.stubEnv(`VITE_FLOW_${k}`, '1')
  vi.resetModules()
  OptionsFlow = (await import('./OptionsFlow.jsx')).default
}, 60000)
beforeEach(() => {
  asked = []; tape = 0; refuse = new Set()
  vi.stubGlobal('ResizeObserver', RO); vi.stubGlobal('fetch', vi.fn(answer))
  _resetErCache(); forgetLoaded(); _resetFlowWorker()
})
afterEach(() => { vi.unstubAllGlobals() })

const LONG = { timeout: 8000 }
async function openPage() {
  render(<OptionsFlow />)
  await waitFor(() => expect(asked).toEqual(expect.arrayContaining(['bootstrap', 'TOP_PICKS', 'TICKER_DB', 'CONV'])), LONG)
  await waitFor(() => expect(document.body.textContent).toContain(String(RESULT.D.totalTrades)), LONG)
}
const open = (tab) => fireEvent.click(screen.getByRole('button', { name: tab }))
const counts = () => [...document.body.textContent.matchAll(/(\d+) tickers/g)].map((m) => Number(m[1]))

describe('a tab fetches the trades it reads', () => {
  it('CONTROL: the default tab asks for none, with the server TOP 10 in use', async () => {
    await openPage()
    expect(PARTS.all_directional.length).toBeGreaterThan(0)
    expect(PARTS.WATCH.length).toBeGreaterThan(0)
    expect(asked.filter((p) => ['all_directional', 'all_trades', 'WATCH'].includes(p))).toEqual([])
    expect(tape).toBe(0)
  }, 30000)

  it('the Leaderboard fills on a plain open', async () => {
    await openPage()
    open('Leaderboard')
    await waitFor(() => expect(Math.max(...counts())).toBeGreaterThan(0), LONG)
    expect(asked.filter((p) => p === 'all_directional')).toHaveLength(1)
    expect(asked).not.toContain('all_trades')
    expect(screen.queryByText(/Loading the trades/)).toBeNull()
  }, 30000)

  it('OI Check asks for its own list alone', async () => {
    await openPage()
    open('OI Check')
    await waitFor(() => expect(asked).toContain('WATCH'), LONG)
    await waitFor(() => expect(screen.queryByText(/Loading the trades/)).toBeNull(), LONG)
    expect(document.querySelectorAll('td').length).toBeGreaterThan(0)
    expect(asked).not.toContain('all_directional')
  }, 30000)

  it('a tab opened again asks for nothing more', async () => {
    await openPage()
    open('Leaderboard')
    await waitFor(() => expect(Math.max(...counts())).toBeGreaterThan(0), LONG)
    open('Market Read'); open('Leaderboard')
    await waitFor(() => expect(Math.max(...counts())).toBeGreaterThan(0), LONG)
    expect(asked.filter((p) => p === 'all_directional')).toHaveLength(1)
  }, 30000)

  it('says so when the trades did not come, and Try again fetches them', async () => {
    await openPage()
    refuse.add('all_directional')
    open('Leaderboard')
    expect(screen.getByText(/Loading the trades for this view/)).toBeTruthy()
    const again = await screen.findByRole('button', { name: 'Try again' }, LONG)
    expect(asked.filter((p) => p === 'all_directional')).toHaveLength(1)     // no loop
    refuse.clear()
    fireEvent.click(again)
    await waitFor(() => expect(Math.max(...counts())).toBeGreaterThan(0), LONG)
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  }, 30000)
})
