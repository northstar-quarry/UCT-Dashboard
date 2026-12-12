// (2026-12-11, typed-switch requests on live production) EVERY TEXT'S ORIGIN GATE (SymbolSearch makeOriginGate), told with
// its intents and candidate lists: the host's typed warm asks the origin only once it opens (prefetch warmTypedSymbol).
//   O1b an exact ticker opens after TYPED_ORIGIN_HOLD_EXACT_MS (70), a prefix after TYPED_ORIGIN_HOLD_MS (140)
//   O2 the next key cancels the text's gate (false), and the next text has its own
//   O3 Enter on the text opens its gate at once
//   O4 the measurement key sets the holds
//   O5 (review of #4794) a row the arrow keys highlight, told under the text's gate, OPENS that gate (the warm kept, not re-told)
//   G8 (review of #4891) choosing a name told under the text (CRW typed, the CRWD row clicked) OPENS its gate, never cancels
//   G9 a name told under an EARLIER text, chosen before anything is told of it under the new one: the new gate CANCELS
//   G10 Enter on an arrowed candidate row before its own re-tell: the gate OPENS (the row was told in the text's list)
import { render, screen, fireEvent, cleanup, act, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import SymbolSearch, { TYPED_ORIGIN_HOLD_MS, TYPED_ORIGIN_HOLD_EXACT_MS, TYPED_CANDIDATES_DEBOUNCE_MS, makeOriginGate } from './SymbolSearch'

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

  it("O5 a row the arrow keys highlight, told under the text's gate, opens that gate: its warm asks the origin at once", async () => {
    // CRW's one completion is CRWD: told at once under CRW's gate. Arrowing onto the CRWD row is the member's choice, no
    // text typed through: the gate opens then (not at the hold's end, not only at Enter), and CRWD is not told again (the
    // warm already running for it is the one released, not replaced)
    global.fetch = vi.fn(async (url) => ({ ok: true, json: async () => (String(url).includes('/api/ticker-universe') ? POP : String(url).includes('/api/ticker-search') ? { results: [{ ticker: 'CRWD', name: 'CrowdStrike' }] } : { symbols: [] }) }))
    // the holds long, so only the arrow can open the gate inside this test
    localStorage.setItem('uct.typedOriginHold.measure', '9000,9000')
    const { input, onTypedIntent, onSymbolChange } = await openSearch()
    fireEvent.change(input, { target: { value: 'crw' } })
    await within(screen.getByRole('dialog')).findByRole('button', { name: /^CRWD/ })
    const first = onTypedIntent.mock.calls.filter((c) => c[0] === 'CRWD')
    expect(first.length, 'NON-VACUITY: the unique completion was told under the text').toBe(1)
    expect(first[0][1] && first[0][1].originGate, "NON-VACUITY: told under the text's gate").toBeInstanceOf(Promise)
    const s1 = watch(first[0][1].originGate)
    await wait(30)
    expect(s1.v, 'NON-VACUITY: still pending before the arrow').toBe('pending')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    await wait(30)
    expect(onSymbolChange, 'NON-VACUITY: nothing chosen, only highlighted').not.toHaveBeenCalled()
    expect(s1.v, "the arrow opened the text's gate").toBe(true)
    expect(onTypedIntent.mock.calls.filter((c) => c[0] === 'CRWD').length, 'not told again: the running warm is kept').toBe(1)
  })

  it("G8 choosing a completion row told under the text opens the text's gate: the warm running for it is not aborted", async () => {
    global.fetch = vi.fn(async (url) => ({ ok: true, json: async () => (String(url).includes('/api/ticker-universe') ? POP : String(url).includes('/api/ticker-search') ? { results: [{ ticker: 'CRWD', name: 'CrowdStrike' }] } : { symbols: [] }) }))
    // the holds long, so the gate is still pending when the row is clicked: only the click can settle it
    localStorage.setItem('uct.typedOriginHold.measure', '9000,9000')
    const { input, onTypedIntent, onTypedCandidates, onSymbolChange } = await openSearch()
    fireEvent.change(input, { target: { value: 'crw' } })
    const row = await within(screen.getByRole('dialog')).findByRole('button', { name: /^CRWD/ })
    await wait(TYPED_CANDIDATES_DEBOUNCE_MS + 30)
    const told = [...onTypedIntent.mock.calls, ...onTypedCandidates.mock.calls.map((c) => [c[0] && c[0][0], c[1]])].filter((c) => c[0] === 'CRWD' && c[1] && c[1].originGate)
    expect(told.length, 'NON-VACUITY: CRWD was told under the text').toBeGreaterThan(0)
    const s1 = watch(told[0][1].originGate)
    await wait(0)
    expect(s1.v, 'NON-VACUITY: still pending before the click').toBe('pending')
    fireEvent.click(row)
    await wait(0)
    expect(onSymbolChange, 'NON-VACUITY: the row was chosen').toHaveBeenCalledWith('CRWD')
    expect(s1.v, "the text's gate opened, not cancelled").toBe(true)
  })

  it('G9 a name told under an earlier text, chosen before anything is told of it under the new text: the new gate cancels', async () => {
    global.fetch = vi.fn(async (url) => ({ ok: true, json: async () => (String(url).includes('/api/ticker-universe') ? POP : String(url).includes('/api/ticker-search') ? { results: [{ ticker: 'CRWD', name: 'CrowdStrike' }] } : { symbols: [] }) }))
    localStorage.setItem('uct.typedOriginHold.measure', '9000,9000')
    const { input, onTypedIntent, onTypedCandidates, onSymbolChange } = await openSearch()
    fireEvent.change(input, { target: { value: 'crw' } })
    await within(screen.getByRole('dialog')).findByRole('button', { name: /^CRWD/ })
    await wait(TYPED_CANDIDATES_DEBOUNCE_MS + 30)
    expect(onTypedIntent.mock.calls.some((c) => c[0] === 'CRWD'), 'NON-VACUITY: CRWD told under CRW').toBe(true)
    fireEvent.change(input, { target: { value: 'crx' } })       // a new text: CRWD is no candidate of it
    await wait(200)                                              // (CRX's own intent told, after its settle; its answer listed)
    const row = await within(screen.getByRole('dialog')).findByRole('button', { name: /^CRWD/ })
    const crx = onTypedIntent.mock.calls.find((c) => c[0] === 'CRX')
    expect(crx && crx[1] && crx[1].originGate, "NON-VACUITY: CRX's gate").toBeInstanceOf(Promise)
    const s2 = watch(crx[1].originGate)
    await wait(0)
    expect(s2.v, 'NON-VACUITY: pending before the choice').toBe('pending')
    fireEvent.click(row)
    await wait(0)
    expect(onSymbolChange).toHaveBeenCalledWith('CRWD')
    expect(s2.v, "the new text's gate cancels: CRWD was never told under it").toBe(false)
  })

  it("G10 Enter on an arrowed candidate row before the highlight's own re-tell: the gate opens", async () => {
    global.fetch = vi.fn(async (url) => ({ ok: true, json: async () => (String(url).includes('/api/ticker-universe') ? POP : String(url).includes('/api/ticker-search') ? { results: [{ ticker: 'CRM', name: 'Salesforce' }, { ticker: 'CRWD', name: 'CrowdStrike' }] } : { symbols: [] }) }))
    localStorage.setItem('uct.typedOriginHold.measure', '9000,9000')
    const { input, onTypedCandidates, onSymbolChange } = await openSearch()
    fireEvent.change(input, { target: { value: 'cr' } })
    await within(screen.getByRole('dialog')).findByRole('button', { name: /^CRWD/ })
    await wait(TYPED_CANDIDATES_DEBOUNCE_MS + 30)
    const last = onTypedCandidates.mock.calls.at(-1)
    expect(last && last[0], "NON-VACUITY: CRWD is one of the text's candidates").toContain('CRWD')
    const s1 = watch(last[1].originGate)
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })                // in the same task: the highlight's re-tell has not run
    await wait(0)
    expect(onSymbolChange).toHaveBeenCalledWith('CRWD')
    expect(s1.v, "the text's gate opened").toBe(true)
  })
})
