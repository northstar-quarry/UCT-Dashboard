// The watchlist widget's add menu (owner 12-27): "a smaller, more compact version of our main symbol search".
// TickerCombobox `menu` lists rows the way SymbolSearch does (its popular list, the universe's rows at the keystroke, the
// server's answer merged in) with each row's logo, ticker and company name, and asks for the logos as SymbolSearch does.
//   M1 the empty text lists SymbolSearch's popular rows: a logo, the ticker and the company name on every row
//   M2 a row already in the list shows "Added"; the others do not
//   M3 typed text lists the universe's rows at the keystroke, then the answer fills in names; a nameless answer for a
//      ticker the page already knows takes that name
//   M4 a text typed through asks for no logo; the text it stops on releases the rows on screen (../chart/logoHold)
//   M5 Enter adds the highlighted row and keeps the menu open with the text cleared; Escape closes it
//   M6 a ratio typed whole is still added as its formula
import { render, screen, fireEvent, within, act } from '@testing-library/react'
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'

const seen = vi.hoisted(() => [])
vi.mock('../CompanyLogo', () => ({ default: (p) => { seen.push(p); return <i data-logo={p.sym} /> } }))
const { default: TickerCombobox } = await import('./TickerCombobox')
const { LOGO_HOLD_MS } = await import('../chart/logoHold')

const SYMS = ['NVDA', 'NVO', 'NVT', 'NVS', 'NVR', 'NVTS', 'NVMI', 'NVST', 'NVAX', 'NVCR']
const POP = { v: 't', symbols: SYMS, pop: SYMS.map((_, i) => 1000 - i) }
const wait = (ms) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const released = () => { const last = new Map(); for (const p of seen) last.set(p.sym, p); return [...last.values()].filter((p) => p.holdSrc === false).map((p) => p.sym) }
let serverNames = true

beforeEach(async () => {
  ;(await import('../../lib/tickerUniverse')).__resetTickerUniverseForTests()
  serverNames = true
  globalThis.fetch = vi.fn(async (url) => {
    const u = String(url)
    const q = (/[?&]q=([^&]*)/.exec(u)?.[1] || '').toUpperCase()
    const body = u.includes('/api/ticker-universe') ? POP
      : u.startsWith('/api/ticker-search')
        ? { results: SYMS.filter((s) => s.startsWith(q)).map((s) => ({ ticker: s, name: serverNames ? `${s} Holdings` : null, type: 'stock' })) }
        : { symbols: [] }
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => body }
  })
  seen.length = 0
})
afterEach(() => { vi.restoreAllMocks() })

function setup(props = {}) {
  const onPick = vi.fn()
  const onEscape = vi.fn()
  render(
    <TickerCombobox menu autoFocus onPick={onPick} onEscape={onEscape} existingSyms={new Set(['SPY', 'NVDA'])}
      targetLabel="Flagged" placeholder="Add to Flagged…" {...props} />,
  )
  const input = screen.getByRole('combobox', { name: 'Add to Flagged…' })
  return { input, onPick, onEscape }
}
const rows = () => within(screen.getByRole('listbox', { name: 'Ticker suggestions' })).getAllByRole('option')

describe('the watchlist add menu is a compact symbol search', () => {
  test('M1 + M2: popular rows with logo, ticker, company name; "Added" on rows already in the list', async () => {
    setup()
    await wait(5)
    const r = rows()
    expect(r.length).toBeGreaterThan(10)
    const spy = r.find((x) => x.textContent.startsWith('SPY'))
    expect(spy.querySelector('[data-logo="SPY"]'), 'M1: logo').toBeTruthy()
    expect(spy.textContent).toContain('SPDR S&P 500 ETF Trust')
    expect(spy.textContent, 'M2').toContain('Added')
    const qqq = r.find((x) => x.textContent.startsWith('QQQ'))
    expect(qqq.textContent).toContain('Invesco QQQ Trust')
    expect(qqq.textContent).not.toContain('Added')
    expect(screen.getByText('Popular')).toBeTruthy()
  })

  test('M3: universe rows at the key, then names; a nameless answer takes a name the page knows', async () => {
    const { input } = setup()
    await wait(10)                                    // the universe is held
    fireEvent.change(input, { target: { value: 'NV' } })
    expect(rows().length, 'M3: rows at the keystroke, before any answer').toBeGreaterThan(3)
    await wait(400)
    const nvo = rows().find((x) => x.textContent.startsWith('NVO'))
    expect(nvo.textContent).toContain('NVO Holdings')
    serverNames = false
    fireEvent.change(input, { target: { value: 'NVD' } })
    await wait(400)
    const nvda = rows().find((x) => x.textContent.startsWith('NVDA'))
    expect(nvda.textContent, 'the popular list names NVDA').toContain('NVIDIA Corp.')
    expect(nvda.querySelector('[data-logo="NVDA"]')).toBeTruthy()
  })

  test('M4: logos wait for the text to hold', async () => {
    const { input } = setup()
    await wait(10)
    seen.length = 0
    for (const q of ['N', 'NV', 'NVT']) { fireEvent.change(input, { target: { value: q } }); await wait(LOGO_HOLD_MS / 3) }
    expect(seen.length, 'NON-VACUITY: rows with logos were listed').toBeGreaterThan(3)
    expect(released(), 'a text typed through asks for no logo').toEqual([])
    await wait(LOGO_HOLD_MS + 400)
    expect(released().length, 'the held text releases the rows on screen').toBeGreaterThan(0)
  })

  test('M5: Enter adds and keeps the menu open; Escape closes', async () => {
    const { input, onPick, onEscape } = setup()
    await wait(10)
    fireEvent.change(input, { target: { value: 'NVO' } })
    await wait(400)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onPick).toHaveBeenCalledWith('NVO')
    expect(input.value).toBe('')
    expect(screen.getByRole('listbox', { name: 'Ticker suggestions' })).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onEscape).toHaveBeenCalled()
  })

  test('M6: a whole ratio is added as its formula', async () => {
    const { input, onPick } = setup()
    await wait(10)
    fireEvent.change(input, { target: { value: 'QQQ/SPY' } })
    await wait(400)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onPick).toHaveBeenCalledWith('QQQ/SPY')
  })
})
