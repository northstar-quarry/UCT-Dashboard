// @vitest-environment jsdom
/* Top-tier audit #9: the phone symbol search shows the member's own symbols the moment a letter is typed (before the
 * server answers), and a price + day change on each result row from the shared quote store. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react'

vi.mock('../../../components/mobile/haptics', () => ({ default: { tap: () => {} } }))
vi.mock('../../../components/CompanyLogo', () => ({ default: () => <span data-testid="logo" /> }))
let mockHeld = new Set()
vi.mock('../../../hooks/useUserTickerSet', () => ({ default: () => mockHeld }))
const quotes = {}
const registered = []
vi.mock('../../../hooks/livePriceStore', () => ({
  registerTickers: (list) => { registered.push([...list]); return () => {} },
  subscribe: () => () => {},
}))
vi.mock('../../../lib/liveQuote', () => ({ readLiveQuote: (s) => quotes[s] || null }))

import MobileSymbolSheet from './MobileSymbolSheet'

let resolveSearch
beforeEach(() => {
  cleanup()
  localStorage.clear()
  mockHeld = new Set()
  registered.length = 0
  for (const k of Object.keys(quotes)) delete quotes[k]
  globalThis.fetch = vi.fn((url) => {
    if (String(url).includes('/api/breadth-symbols')) return Promise.resolve({ ok: true, json: () => Promise.resolve({ symbols: [] }) })
    if (String(url).includes('/api/ticker-search')) {
      return new Promise((res) => { resolveSearch = (rows) => res({ ok: true, json: () => Promise.resolve({ results: rows }) }) })
    }
    return Promise.resolve({ ok: false, json: () => Promise.resolve({}) })
  })
})
afterEach(() => cleanup())

const open = () => render(<MobileSymbolSheet open onClose={() => {}} onPick={() => {}} />)
const typeQ = (v) => fireEvent.change(screen.getByLabelText('Search symbol'), { target: { value: v } })
const rowTickers = () => [...document.querySelectorAll('button')].map((b) => b.querySelector('[class*="resultTicker"]')?.textContent).filter(Boolean)

describe('instant local matches', () => {
  it('the member\'s list symbols and recents show in the keystroke\'s own render, before the server answers', () => {
    mockHeld = new Set(['SMCI', 'SMH'])
    localStorage.setItem('uct.charts.mobileRecents', JSON.stringify(['SMR']))
    open()
    typeQ('sm')
    expect(globalThis.fetch.mock.calls.some(([u]) => String(u).includes('/api/ticker-search'))).toBe(false)   // not asked yet
    expect(rowTickers()).toEqual(['SM', 'SMR', 'SMCI', 'SMH'])   // "Go to SM", then recent, then lists
  })

  it('the server\'s rows join under them; the rows already on screen keep their places', async () => {
    mockHeld = new Set(['SMCI'])
    open()
    typeQ('smc')
    expect(rowTickers()).toEqual(['SMC', 'SMCI'])
    await waitFor(() => expect(resolveSearch).toBeTypeOf('function'))
    await act(async () => { resolveSearch([{ ticker: 'SMC', name: 'Summit Midstream' }, { ticker: 'SMCI', name: 'Super Micro Computer' }, { ticker: 'SMCX', name: 'Other' }]) })
    await waitFor(() => expect(screen.getByText('Super Micro Computer')).toBeTruthy())
    expect(rowTickers()).toEqual(['SMC', 'SMCI', 'SMCX'])
  })

  it('CONTROL: another chip shows no local rows (its own closed list or a filtered search)', () => {
    mockHeld = new Set(['SMCI'])
    open()
    fireEvent.click(screen.getByRole('tab', { name: 'ETFs' }))
    typeQ('smc')
    expect(rowTickers()).toEqual(['SMC'])
  })
})

describe('price and day change on each row', () => {
  it('a row shows its live price and signed day change; a row with no quote keeps an empty slot', () => {
    mockHeld = new Set(['NVDA', 'NVDL'])
    quotes.NVDA = { price: 181.2, change_pct: 2.345 }
    open()
    typeQ('nvd')
    const nvda = [...document.querySelectorAll('button')].find((b) => b.textContent.startsWith('NVDA'))
    expect(nvda.querySelector('[data-row-quote]').textContent).toBe('181.20+2.35%')
    const nvdl = [...document.querySelectorAll('button')].find((b) => b.textContent.startsWith('NVDL'))
    expect(nvdl.querySelector('[data-row-quote]').textContent).toBe('')
  })

  it('a falling stock reads as down; Recents and Popular rows carry quotes too', () => {
    localStorage.setItem('uct.charts.mobileRecents', JSON.stringify(['TSLA']))
    quotes.TSLA = { price: 250, change_pct: -1.5 }
    open()
    const tsla = [...document.querySelectorAll('button')].find((b) => b.textContent.startsWith('TSLA'))
    const chg = tsla.querySelector('[data-row-quote]').lastChild
    expect(chg.textContent).toBe('\u22121.50%') // quoteFormat: the true minus sign
    expect(chg.className).toMatch(/down/)
  })

  it('a quote with no change figure leaves the slot blank (it read a green "+0.00%"); $5.12 reads "5.12"; a penny is never "0.00"', () => {
    localStorage.setItem('uct.charts.mobileRecents', JSON.stringify(['AAA', 'BBB', 'CCC']))
    quotes.AAA = { price: 5.12, change_pct: null }
    quotes.BBB = { price: 0.0045, change_pct: 0 }
    quotes.CCC = { price: 12, change_pct: 0.001 }
    open()
    const row = (s) => [...document.querySelectorAll('button')].find((b) => b.textContent.startsWith(s)).querySelector('[data-row-quote]')
    expect(row('AAA').textContent).toBe('5.12')
    expect(row('AAA').lastChild.className).not.toMatch(/up|down/)
    expect(row('BBB').textContent).toBe('0.00450.00%')
    expect(row('BBB').lastChild.className).not.toMatch(/up|down/) // unchanged is grey, never green
    expect(row('CCC').lastChild.className).not.toMatch(/up|down/)
  })

  it('registers only the rows on screen with the quote store, after the typing settles', async () => {
    mockHeld = new Set(['AMD'])
    open()
    typeQ('am')
    typeQ('amd')
    await waitFor(() => expect(registered.some((l) => l.includes('AMD'))).toBe(true), { timeout: 1500 })
    const last = registered[registered.length - 1]
    expect(last.length).toBeLessThanOrEqual(30)
    expect(registered.some((l) => l.join(',') === 'AM')).toBe(false)   // the in-between keystroke was never registered alone
  })
})
