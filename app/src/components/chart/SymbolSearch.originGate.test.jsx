// (2026-12-11, typed-switch requests on live production) EVERY TEXT'S ORIGIN GATE (SymbolSearch makeOriginGate), told with
// its intents and candidate lists: the host's typed warm asks the origin only once it opens (prefetch warmTypedSymbol).
//   O1b an exact ticker opens after TYPED_ORIGIN_HOLD_EXACT_MS (70), a prefix after TYPED_ORIGIN_HOLD_MS (140)
//   O2 the next key cancels the text's gate (false), and the next text has its own
//   O3 Enter on the text opens its gate at once
//   O4 the measurement key sets the holds
//   O5 (review of #4794) a row the arrow keys highlight is told with an OPEN gate, even when it was told under the text's
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { within } from '@testing-library/react'
import SymbolSearch, { TYPED_ORIGIN_HOLD_MS, TYPED_ORIGIN_HOLD_EXACT_MS, TYPED_CANDIDATES_DEBOUNCE_MS, makeOriginGate, OPEN_ORIGIN_GATE } from './SymbolSearch'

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

  // ⛔ FAKE TIMERS (review): a real-timer wait can stretch past a hold on a slow runner, so a mutant could pass and a
  // correct build could flake red. The search opens on real timers (the universe loads), then every step is a fake step.
  it("O1b an exact ticker's gate opens at TYPED_ORIGIN_HOLD_EXACT_MS (70), a prefix's at TYPED_ORIGIN_HOLD_MS (140), not a millisecond before", async () => {
    // the ruled holds as LITERALS: a test that read the constants would move with a mutant of them
    const EXACT_MS = 70
    const PREFIX_MS = 140
    const { input, onTypedIntent, onTypedCandidates } = await openSearch()
    vi.useFakeTimers()
    try {
      const step = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
      act(() => { fireEvent.change(input, { target: { value: 'crbg' } }) })
      await step(0)
      const p1 = gateOf(onTypedIntent, 'CRBG')
      expect(p1, 'NON-VACUITY: the exact ticker was told at once, with a gate').toBeInstanceOf(Promise)
      const s1 = watch(p1)
      await step(EXACT_MS - 1)
      expect(s1.v, 'an exact ticker, 1 ms short of its hold').toBe('pending')
      await step(1)
      expect(s1.v, 'an exact ticker, held 70 ms').toBe(true)
      act(() => { fireEvent.change(input, { target: { value: 'crb' } }) })     // no ticker: its completions' gate
      await step(TYPED_CANDIDATES_DEBOUNCE_MS)
      const last = onTypedCandidates.mock.calls.at(-1)
      expect(last && last[0] && last[0].length, 'the prefix told its completions').toBe(2)
      const p2 = last[1].originGate
      expect(p2, "NON-VACUITY: the prefix's candidates were told with a gate").toBeInstanceOf(Promise)
      expect(p2, "the prefix's own gate, not the ticker's").not.toBe(p1)
      const s2 = watch(p2)
      await step(PREFIX_MS - TYPED_CANDIDATES_DEBOUNCE_MS - 1)
      expect(s2.v, 'a prefix, 1 ms short of 140 (and long past 70)').toBe('pending')
      await step(1)
      expect(s2.v, 'a prefix, held 140 ms').toBe(true)
    } finally { vi.useRealTimers() }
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

  it("O5 a row the arrow keys highlight is told with an OPEN gate, though the text's own gate told it first", async () => {
    // CRW's one completion is CRWD: told at once under CRW's gate (pending, 140 ms). Arrowing onto the CRWD row is the
    // member's choice: it is told again, its gate already open, so Enter on the row keeps the warm's head start
    global.fetch = vi.fn(async (url) => ({ ok: true, json: async () => (String(url).includes('/api/ticker-universe') ? POP : String(url).includes('/api/ticker-search') ? { results: [{ ticker: 'CRWD', name: 'CrowdStrike' }] } : { symbols: [] }) }))
    const { input, onTypedIntent } = await openSearch()
    fireEvent.change(input, { target: { value: 'crw' } })
    await within(screen.getByRole('dialog')).findByRole('button', { name: /^CRWD/ })
    const first = onTypedIntent.mock.calls.filter((c) => c[0] === 'CRWD')
    expect(first.length, 'NON-VACUITY: the unique completion was told under the text').toBe(1)
    expect(first[0][1].originGate, 'NON-VACUITY: under the text gate, not the open one').not.toBe(OPEN_ORIGIN_GATE)
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    await wait(30)
    const calls = onTypedIntent.mock.calls.filter((c) => c[0] === 'CRWD')
    expect(calls.length, 'the highlighted row is told again').toBe(2)
    expect(calls[1][1].originGate).toBe(OPEN_ORIGIN_GATE)
    expect(await OPEN_ORIGIN_GATE).toBe(true)
  })
})
