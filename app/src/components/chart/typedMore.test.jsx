// app/src/components/chart/typedMore.test.jsx
//
// ⭐ (2026-12-30) THE NAMES THE NEXT LETTER MAY PICK (typedLocal typedMore), told with the list the text's own reads carry.
//   TM1 from the second letter on: up to eight completions, without the two the text already reads (its top, its guess)
//   TM2 (negative) one letter, a text that names one ticker, a decided text: nothing more is told, as before
//   TM3 (negative) not switched on in this browser, under the server's chart-speed kill, or with the browser's data saver: the list as before
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import SymbolSearch from './SymbolSearch'
import { typedMore, TYPED_MORE_K } from './typedLocal'
import { __setPressNameAheadForTests, PRESS_NAME_AHEAD_KEY } from './pressSwitch'
import { __resetTickerUniverseForTests } from '../../lib/tickerUniverse'

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
// eleven tickers begin with CR, best first by popularity; CRM is a ticker CRMX extends
const SYMS = ['CRM', 'CRWD', 'CRMX', 'CRCL', 'CRS', 'CRH', 'CROX', 'CRBG', 'CRSP', 'CRDO', 'CRK', 'AAPL', 'F', 'FA']
const POP = { v: 'tm', symbols: SYMS, pop: SYMS.map((_, i) => i + 1) }
let saver
beforeEach(() => {
  __resetTickerUniverseForTests(); localStorage.setItem(PRESS_NAME_AHEAD_KEY, '1'); __setPressNameAheadForTests(null)
  saver = undefined
  Object.defineProperty(navigator, 'connection', { configurable: true, get: () => saver })
  global.fetch = vi.fn(async (url) => ({ ok: true, json: async () => (String(url).includes('/api/ticker-universe') ? POP : { symbols: [] }) }))
})
afterEach(() => { cleanup(); localStorage.removeItem(PRESS_NAME_AHEAD_KEY); __setPressNameAheadForTests(null); delete navigator.connection })

const open = async () => {
  const onTypedLocal = vi.fn()
  render(<SymbolSearch sym="AAPL" onSymbolChange={vi.fn()} onTypedIntent={vi.fn()} onTypedCandidates={vi.fn()} onTypedLocal={onTypedLocal} />)
  fireEvent.click(screen.getByRole('button', { name: /AAPL — click to search/i }))
  await wait(10)
  const input = screen.getByRole('textbox', { name: 'Search symbol or company' })
  return { onTypedLocal, type: async (value) => { fireEvent.change(input, { target: { value } }); await wait(20); return onTypedLocal.mock.calls.at(-1) } }
}

describe('TM the names the next letter may pick', () => {
  it('TM1 two letters: the first eight completions, the top left out; three letters: the guess left out too', async () => {
    const s = await open()
    expect(await s.type('cr')).toEqual([['CRM', 'CRWD', 'CRMX'], { more: SYMS.slice(1, TYPED_MORE_K) }])
    // CRM is a ticker of its own, CRMX the guess: both are read by the text itself
    expect(await s.type('crm')).toEqual([['CRM', 'CRMX'], expect.not.objectContaining({ more: expect.anything() })])
  })

  it('TM2 (negative) one letter, one name, a decided text: nothing more', async () => {
    const s = await open()
    expect(await s.type('f'), 'one letter').toEqual([['F']])
    expect(await s.type('crw')).toEqual([['CRWD'], { decided: true }])
    expect(typedMore('cr', ['CRM', 'CRWD']), 'CONTROL').not.toBe(null)
    expect([typedMore('c', ['C', 'CRM']), typedMore('crw', ['CRWD'])]).toEqual([null, null])
  })

  it('TM3 (negative) switched off, or the browser saves data: the list alone, as before; no stored value is on', async () => {
    const s = await open()
    expect((await s.type('cr'))[1]?.more?.length, 'CONTROL: on').toBeGreaterThan(3)
    saver = { saveData: true }
    expect(typedMore('cr', ['CRM', 'CRWD'])).toBe(null)
    saver = { saveData: false }
    expect(typedMore('cr', ['CRM', 'CRWD'])).not.toBe(null)
    localStorage.setItem(PRESS_NAME_AHEAD_KEY, '0'); __setPressNameAheadForTests(null)
    expect(typedMore('cr', ['CRM', 'CRWD']), 'a stored 0').toBe(null)
    localStorage.removeItem(PRESS_NAME_AHEAD_KEY); __setPressNameAheadForTests(null)
    expect(typedMore('cr', ['CRM', 'CRWD']), 'off without a stored value').not.toBe(null)
  })
})
