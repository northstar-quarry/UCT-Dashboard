// (2026-12-11, typed-switch requests on live production: ~71 of a typed ticker's ~186 requests were the search dropdown's
// logos, every result row of every text typed through) THE RESULT ROWS ASK FOR THEIR LOGOS ONLY ONCE THE TEXT HAS HELD
// (LOGO_HOLD_MS), AND ONLY THE ROWS ON SCREEN.
//   L1 a text typed through (keys closer than LOGO_HOLD_MS) releases no row's logo, though every key lists rows
//   L2 the text it stops on releases the rows on screen, and only those; a scroll releases the rows it brings in
//   L3 the next text holds every row again until it has held (a row that already asked keeps its image: CompanyLogo H2)
import { render, screen, fireEvent, within, act } from '@testing-library/react'
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'

const seen = vi.hoisted(() => [])
vi.mock('../CompanyLogo', () => ({ default: (p) => { seen.push(p); return <i data-logo={p.sym} /> } }))
const { default: SymbolSearch, LOGO_HOLD_MS, logoRowsOnScreen } = await import('./SymbolSearch')

// the universe this browser holds: the rows each keystroke lists (localSuggestions), as on the live site
const SYMS = ['NVDA', ...Array.from({ length: 24 }, (_, i) => `NV${String.fromCharCode(65 + i)}${String.fromCharCode(65 + i)}`)]
const POP = { v: 't', symbols: SYMS, pop: SYMS.map((_, i) => 1000 - i) }
const wait = (ms) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
/** each symbol's newest logo props: the ones released (asked for an image) */
const released = () => { const last = new Map(); for (const p of seen) last.set(p.sym, p); return [...last.values()].filter((p) => p.holdSrc === false).map((p) => p.sym) }
const isList = (el) => !!el && String(el.className || '').includes('resultList')
beforeEach(async () => {
  ;(await import('../../lib/tickerUniverse')).__resetTickerUniverseForTests()
  globalThis.fetch = vi.fn(async (url) => {
    const u = String(url)
    const q = (/[?&]q=([^&]*)/.exec(u)?.[1] || '').toUpperCase()
    const body = u.includes('/api/ticker-universe') ? POP
      : u.startsWith('/api/ticker-search') ? { results: SYMS.filter((s) => s.startsWith(q)).map((s) => ({ ticker: s, name: `${s} Inc`, type: 'stock' })) }
        : { symbols: [] }
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => body }
  })
  // the list's box ends at 200 px; its rows are 40 px apart, scrolled by the list's scrollTop
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function () {
    if (isList(this)) return { top: 0, bottom: 200 }
    if (isList(this.parentElement)) { const i = [...this.parentElement.children].indexOf(this); return { top: i * 40 - (this.parentElement.scrollTop || 0) } }
    return { top: 0, bottom: 0 }
  })
  seen.length = 0
})
afterEach(() => { vi.restoreAllMocks() })

describe('SymbolSearch result logos wait for the text to hold', () => {
  test('L1 + L2 + L3', async () => {
    // (2026-12-22) the chart's search, as on the live site: it holds the universe (onTypedIntent), so each key lists the universe's
    // rows. Without it the keys listed only "Go to" rows, and the logos seen mid-typing were the OLD list drawn under the new
    // text, a render a key no longer makes (SymbolSearch.keyCommit.test.jsx)
    render(<SymbolSearch sym="AAPL" onSymbolChange={() => {}} onTypedIntent={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /AAPL — click to search/i }))
    const input = within(screen.getByRole('dialog')).getByPlaceholderText(/Search symbol/)
    await wait(10)                                       // the universe is held
    seen.length = 0
    for (const q of ['N', 'NV', 'NVB']) { fireEvent.change(input, { target: { value: q } }); await wait(LOGO_HOLD_MS / 3) }
    const midRows = document.querySelector('[class*=resultList]')?.children.length
    fireEvent.change(input, { target: { value: 'NV' } })
    await wait(5)
    expect(seen.length, `NON-VACUITY: every key listed rows with logos (rows mid-typing ${midRows})`).toBeGreaterThan(10)
    expect(released(), 'L1: a text typed through released logos').toEqual([])
    await wait(LOGO_HOLD_MS + 650)                      // (the search's own answer, ~150 ms on, re-lists the rows: held again)
    const list = document.querySelector('[class*=resultList]')
    expect(logoRowsOnScreen(list), 'NON-VACUITY: the stubbed layout puts 7 rows on screen').toBe(7)
    const first = released()
    expect(list.getAttribute('data-logo-rows'), `the release (${list.children.length} rows; logo props seen ${seen.length}; first rows ${[...list.children].slice(0, 3).map((c) => c.textContent.slice(0, 12)).join('|')})`).toBe('7')
    expect(first.length, 'L2: the rows on screen are released (7 rows on screen, the first the typed text: no logo)').toBe(6)
    expect(list.children.length, 'NON-VACUITY: more rows are listed').toBeGreaterThan(first.length)
    list.scrollTop = 200
    fireEvent.scroll(list)
    await wait(5)
    expect(released().length, 'L2: the scroll released the rows it brought in').toBeGreaterThan(first.length)
    seen.length = 0
    fireEvent.change(input, { target: { value: 'NVD' } })
    await wait(5)
    expect(seen.length, 'NON-VACUITY').toBeGreaterThan(0)
    expect(released(), 'L3: the next text held every row again').toEqual([])
  })

  test('logoRowsOnScreen counts the leading rows whose top is above the box bottom plus the pad', () => {
    const list = document.createElement('div')
    list.className = 'resultList'
    for (let i = 0; i < 10; i++) list.appendChild(document.createElement('button'))
    expect(logoRowsOnScreen(list)).toBe(7)                // tops 0..240 under 260
    expect(logoRowsOnScreen(list, 0)).toBe(5)
    expect(logoRowsOnScreen(null)).toBe(0)
  })
})
