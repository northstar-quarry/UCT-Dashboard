// (2026-12-11, typed-switch requests on live production) EVERY TEXT'S ORIGIN GATE (SymbolSearch makeOriginGate), told with
// its intents and candidate lists: the host's typed warm asks the origin only once it opens (prefetch warmTypedSymbol).
//   O1 a text that holds: the gate is open after its hold, not before
//   O1b an exact ticker opens after TYPED_ORIGIN_HOLD_EXACT_MS (70), a prefix after TYPED_ORIGIN_HOLD_MS (140)
//   O2 the next key cancels the text's gate (false), and the next text has its own
//   O3 Enter on the text opens its gate at once
//   O4 the measurement key sets the holds
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import SymbolSearch, { TYPED_ORIGIN_HOLD_MS, TYPED_ORIGIN_HOLD_EXACT_MS, makeOriginGate } from './SymbolSearch'

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const POP = { v: 't', symbols: ['CRBG', 'CRBN', 'CRM', 'CRWD', 'CRS', 'AAPL', 'F', 'FA'], pop: [40, 300, 2, 3, 90, 1, 5, 6] }

beforeEach(async () => {
  ;(await import('../../lib/tickerUniverse')).__resetTickerUniverseForTests()
  global.fetch = vi.fn(async (url) => ({ ok: true, json: async () => (String(url).includes('/api/ticker-universe') ? POP : { symbols: [] }) }))
})
afterEach(() => { cleanup(); localStorage.removeItem('uct.typedOriginHold.measure') })

const openSearch = async () => {
  const onTypedIntent = vi.fn()
  const onTypedCandidates = vi.fn()
  const onSymbolChange = vi.fn()
  render(<SymbolSearch sym="AAPL" onSymbolChange={onSymbolChange} onTypedIntent={onTypedIntent} onTypedCandidates={onTypedCandidates} />)
  fireEvent.click(screen.getByRole('button', { name: /AAPL — click to search/i }))
  await wait(30)
  return { input: screen.getByRole('textbox', { name: 'Search symbol or company' }), onTypedIntent, onTypedCandidates, onSymbolChange }
}
// the gate's state, read without waiting on it
const watch = (p) => { const s = { v: 'pending' }; Promise.resolve(p).then((v) => { s.v = v }); return s }
const gateOf = (fn, sym) => {
  const c = fn.mock.calls.find((x) => x[0] === sym || (Array.isArray(x[0]) && x[0][0] === sym))
  return c && c[1] ? c[1].originGate : undefined
}

describe('the typed text\'s origin gate', () => {
  it('the holds, and a gate settles once', async () => {
    expect(TYPED_ORIGIN_HOLD_MS).toBe(140)
    expect(TYPED_ORIGIN_HOLD_EXACT_MS).toBe(70)
    const g = makeOriginGate('X')
    const s = watch(g.promise)
    g.cancel(); g.open()
    await wait(0)
    expect(s.v).toBe(false)
  })

  it('O1 a text that holds: told with its gate at once, open only after the hold', async () => {
    const { input, onTypedIntent } = await openSearch()
    fireEvent.change(input, { target: { value: 'crbg' } })
    await wait(10)
    const p = gateOf(onTypedIntent, 'CRBG')
    expect(p, 'NON-VACUITY: told at once, with a gate').toBeInstanceOf(Promise)
    const s = watch(p)
    await wait(Math.min(TYPED_ORIGIN_HOLD_EXACT_MS, TYPED_ORIGIN_HOLD_MS) - 60)
    expect(s.v, 'before the hold').toBe('pending')
    await wait(Math.max(TYPED_ORIGIN_HOLD_EXACT_MS, TYPED_ORIGIN_HOLD_MS) + 40)
    expect(s.v, 'after the hold').toBe(true)
  })

  it('O2 the next key cancels the text\'s gate; the next text has its own', async () => {
    const { input, onTypedCandidates, onTypedIntent } = await openSearch()
    fireEvent.change(input, { target: { value: 'crb' } })
    await wait(90)
    const p1 = gateOf(onTypedCandidates, 'CRBN') || gateOf(onTypedCandidates, 'CRBG')
    expect(p1, 'NON-VACUITY: the candidates were told with a gate').toBeInstanceOf(Promise)
    const s1 = watch(p1)
    fireEvent.change(input, { target: { value: 'crbg' } })
    await wait(10)
    expect(s1.v, 'the text moved on').toBe(false)
    const p2 = gateOf(onTypedIntent, 'CRBG')
    expect(p2).toBeInstanceOf(Promise)
    expect(p2).not.toBe(p1)
    const s2 = watch(p2)
    await wait(Math.max(TYPED_ORIGIN_HOLD_EXACT_MS, TYPED_ORIGIN_HOLD_MS) + 40)
    expect(s2.v).toBe(true)
  })

  it('O3 Enter on the text opens its gate at once', async () => {
    const { input, onTypedIntent, onSymbolChange } = await openSearch()
    fireEvent.change(input, { target: { value: 'crbg' } })
    await wait(10)
    const s = watch(gateOf(onTypedIntent, 'CRBG'))
    fireEvent.keyDown(input, { key: 'Enter' })
    await wait(0)
    expect(onSymbolChange, 'NON-VACUITY: Enter opened the text').toHaveBeenCalledWith('CRBG')
    expect(s.v).toBe(true)
  })

  it("O1b an exact ticker's gate opens after TYPED_ORIGIN_HOLD_EXACT_MS (70), a prefix's after TYPED_ORIGIN_HOLD_MS (140)", async () => {
    const { input, onTypedIntent, onTypedCandidates } = await openSearch()
    fireEvent.change(input, { target: { value: 'crbg' } })
    await wait(10)
    const s = watch(gateOf(onTypedIntent, 'CRBG'))
    await wait(TYPED_ORIGIN_HOLD_EXACT_MS + 30)
    expect(s.v, 'an exact ticker, held 70 ms').toBe(true)
    fireEvent.change(input, { target: { value: 'crb' } })        // no ticker: its completions' gate
    await wait(90)
    const last = onTypedCandidates.mock.calls.at(-1)
    expect(last && last[0] && last[0].length, 'the prefix told its completions').toBe(2)
    const p = last[1].originGate
    expect(p, "NON-VACUITY: the prefix's candidates were told with a gate").toBeInstanceOf(Promise)
    expect(p, "the prefix's own gate, not the ticker's").not.toBe(gateOf(onTypedIntent, 'CRBG'))
    const s2 = watch(p)
    await wait(0)
    expect(s2.v, 'a prefix, ~90 ms after its key (past 70, short of 140)').toBe('pending')
    await wait(TYPED_ORIGIN_HOLD_MS - 90 + 40)
    expect(s2.v, 'a prefix, held 140 ms').toBe(true)
  })

  it('O4 the measurement key sets the holds', async () => {
    localStorage.setItem('uct.typedOriginHold.measure', '300,20')
    const { input, onTypedIntent } = await openSearch()
    fireEvent.change(input, { target: { value: 'crbg' } })
    await wait(10)
    const s = watch(gateOf(onTypedIntent, 'CRBG'))
    await wait(40)
    expect(s.v, 'an exact ticker: 20 ms').toBe(true)
  })
})
