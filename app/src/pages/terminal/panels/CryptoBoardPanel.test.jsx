// COINS: loading; a failed read with Retry (never an empty board); switched off is said, not retried; the board
// biggest first, Gainers / Losers quick sorts (kept in the view), searched; a list price says so and shows no move; a
// coin loads its pair through the kit; the CoinGecko credit; no hard-coded color; axe. Every coin is invented.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react'
import { SWRConfig } from 'swr'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

vi.mock('../../../utils/jsonFetcher', () => ({ default: vi.fn() }))
import jsonFetcher from '../../../utils/jsonFetcher'
import { PanelFreshnessContext, PanelListContext } from '../../../components/terminal'
import CryptoBoardPanel from './CryptoBoardPanel'
import { CRYPTO_CATCH_UP_MAX, CRYPTO_CATCH_UP_MS, CRYPTO_URL } from './cryptoBoardModel'
import { colourLiteralsIn } from '../__tests__/themeScope'
import { expectNoAxeViolations } from '../../journal-2-0/a11y/axeHarness'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const httpError = (status) => Object.assign(new Error(`http ${status}`), { status })
const C = (rank, sym, today, over = {}) => ({ rank, pair: `${sym}USD`, symbol: sym, name: `${sym} Coin`, image: `https://img.example/${sym}.png`,
  market_cap: 1e12 / rank, volume_24h: 1e9 / rank, price: 100 / rank, change_today_pct: today, price_source: 'fmp', ...over })
const BOARD = { rows: [C(1, 'QZA', 1.5), C(2, 'QZB', -3.25), C(3, 'QZC', 7)], count: 3, list_as_of: 1_796_400_000, quotes_as_of: 1_796_490_000 }
const PENDING = Symbol('pending')
function serve(hit) {
  jsonFetcher.mockImplementation((u) => {
    if (u !== CRYPTO_URL) return Promise.reject(httpError(500))
    if (hit === PENDING) return new Promise(() => {})
    return hit instanceof Error ? Promise.reject(hit) : Promise.resolve(hit)
  })
}
function renderPanel(run = vi.fn()) {
  const view = render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <PanelFreshnessContext.Provider value={vi.fn()}>
        <PanelListContext.Provider value={{ open: vi.fn(), run, rerun: vi.fn(), publish: vi.fn(), publishRows: vi.fn() }}>
          <CryptoBoardPanel />
        </PanelListContext.Provider>
      </PanelFreshnessContext.Provider>
    </SWRConfig>,
  )
  return { container: view.container, run }
}
const pairs = () => screen.getAllByTestId('terminal-crypto-row').map((r) => r.dataset.pair)

beforeEach(() => { jsonFetcher.mockReset() })
afterEach(cleanup)

describe('COINS states', () => {
  it('loading, then a failed read is an error with Retry, never an empty board', async () => {
    serve(PENDING)
    renderPanel()
    expect(screen.getByTestId('terminal-crypto-loading')).toBeTruthy()
    cleanup()
    serve(httpError(500))
    renderPanel()
    const err = await screen.findByTestId('terminal-crypto-error')
    expect(err.textContent).toContain('could not be read just now')
    expect(screen.queryByTestId('terminal-crypto-none')).toBeNull()
    serve(BOARD)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId('terminal-crypto-table')).toBeTruthy()
  })

  it('switched off is said, without Retry; a board with no coins yet is an answer', async () => {
    serve(httpError(404))
    renderPanel()
    expect((await screen.findByTestId('terminal-crypto-error')).textContent).toContain('not switched on')
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    cleanup()
    serve({ rows: [], count: 0, list_as_of: null, quotes_as_of: null })
    renderPanel()
    expect(await screen.findByTestId('terminal-crypto-none')).toBeTruthy()
  })

  it('a shape the panel cannot read is an error, not an empty board', async () => {
    serve({ coins: [] })
    renderPanel()
    expect((await screen.findByTestId('terminal-crypto-error')).textContent).toContain('shape')
  })
})

describe('COINS board', () => {
  it('biggest first, with price, today in its tone, market value and volume', async () => {
    serve(BOARD)
    renderPanel()
    await screen.findByTestId('terminal-crypto-table')
    expect(pairs()).toEqual(['QZAUSD', 'QZBUSD', 'QZCUSD'])
    const row = screen.getAllByTestId('terminal-crypto-row')[1]
    expect(row.textContent).toContain('$50.00')
    expect(within(row).getByTestId('terminal-crypto-today').textContent).toBe('-3.25%')
    expect(row.textContent).toContain('$500.0B')
    expect(screen.getByTestId('terminal-crypto-count').textContent).toBe('3 coins, biggest by market value first')
    expect(screen.getByTestId('coingecko-credit')).toBeTruthy()
    expect(screen.queryByTestId('terminal-crypto-list-price')).toBeNull()
  })

  it('Gainers and Losers sort by today; Biggest puts the list back', async () => {
    serve(BOARD)
    renderPanel()
    await screen.findByTestId('terminal-crypto-table')
    fireEvent.click(screen.getByTestId('terminal-crypto-order-gainers'))
    expect(pairs()).toEqual(['QZCUSD', 'QZAUSD', 'QZBUSD'])
    expect(screen.getByTestId('terminal-crypto-order-gainers').getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByTestId('terminal-crypto-order-losers'))
    expect(pairs()).toEqual(['QZBUSD', 'QZAUSD', 'QZCUSD'])
    fireEvent.click(screen.getByTestId('terminal-crypto-order-size'))
    expect(pairs()).toEqual(['QZAUSD', 'QZBUSD', 'QZCUSD'])
  })

  it('the search narrows the board', async () => {
    serve(BOARD)
    renderPanel()
    await screen.findByTestId('terminal-crypto-table')
    fireEvent.change(screen.getByTestId('terminal-crypto-search'), { target: { value: 'qzc' } })
    expect(pairs()).toEqual(['QZCUSD'])
    expect(screen.getByTestId('terminal-crypto-count').textContent).toBe('1 of 3 coins match "qzc"')
    fireEvent.change(screen.getByTestId('terminal-crypto-search'), { target: { value: 'nothing' } })
    expect(screen.getByTestId('terminal-crypto-no-match')).toBeTruthy()
  })

  it('a list price says so and shows no move', async () => {
    serve({ ...BOARD, rows: BOARD.rows.map((r) => ({ ...r, price_source: 'coingecko_list' })), quotes_as_of: null })
    renderPanel()
    await screen.findByTestId('terminal-crypto-table')
    expect(screen.getByTestId('terminal-crypto-list-price').textContent).toContain('until the live quote arrives')
    for (const t of screen.getAllByTestId('terminal-crypto-today')) expect(t.textContent).toBe('—')
  })

  it('a coin loads its pair through the kit', async () => {
    serve(BOARD)
    const { run } = renderPanel()
    await screen.findByTestId('terminal-crypto-table')
    fireEvent.click(screen.getByTestId('panel-symbol-QZBUSD'))
    expect(run).toHaveBeenCalledWith('$QZBUSD')
  })
})

describe('COINS catch-up read', () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const nowS = () => Math.floor(Date.now() / 1000)
  it('an answer with old prices is read again about a second and a half later, and the fresh prices show', async () => {
    let n = 0
    jsonFetcher.mockImplementation(() => {
      n += 1
      return Promise.resolve(n === 1
        ? { ...BOARD, quotes_as_of: nowS() - 3600 }
        : { ...BOARD, rows: [C(1, 'QZA', 1.5, { price: 123.45 }), ...BOARD.rows.slice(1)], quotes_as_of: nowS() })
    })
    renderPanel()
    expect(await screen.findAllByTestId('terminal-crypto-row')).toHaveLength(3)
    expect(n).toBe(1)
    await wait(CRYPTO_CATCH_UP_MS + 600)
    expect(n).toBe(2)
    expect(screen.getAllByTestId('terminal-crypto-row')[0].textContent).toContain('123.45')
    await wait(CRYPTO_CATCH_UP_MS + 600)
    expect(n).toBe(2)                                     // fresh now: the 10 s poll carries on, no third read
  }, 15000)

  it('prices that stay old are chased only so many times; fresh prices are never chased', async () => {
    let n = 0
    jsonFetcher.mockImplementation(() => { n += 1; return Promise.resolve({ ...BOARD, quotes_as_of: null }) })
    renderPanel()
    await screen.findAllByTestId('terminal-crypto-row')
    await wait((CRYPTO_CATCH_UP_MAX + 1.6) * CRYPTO_CATCH_UP_MS)
    expect(n).toBe(1 + CRYPTO_CATCH_UP_MAX)
    cleanup()
    n = 0
    jsonFetcher.mockImplementation(() => { n += 1; return Promise.resolve({ ...BOARD, quotes_as_of: nowS() }) })
    renderPanel()
    await screen.findAllByTestId('terminal-crypto-row')
    await wait(CRYPTO_CATCH_UP_MS + 800)
    expect(n).toBe(1)
  }, 20000)
})

describe('COINS follows the member\'s theme and is accessible', () => {
  it('no hard-coded color', () => {
    for (const f of ['CryptoBoardPanel.jsx', 'cryptoBoardModel.js']) {
      const text = fs.readFileSync(path.join(HERE, f), 'utf8')
      expect(colourLiteralsIn(`pages/terminal/panels/${f}`, text).map((h) => h.lit), f).toEqual([])
    }
  })

  it('axe: the board and a failed read', async () => {
    serve(BOARD)
    const ok = renderPanel()
    await screen.findByTestId('terminal-crypto-table')
    await expectNoAxeViolations(ok.container)
    cleanup()
    serve(httpError(500))
    const failed = renderPanel()
    await screen.findByTestId('terminal-crypto-error')
    await expectNoAxeViolations(failed.container)
  })
})
