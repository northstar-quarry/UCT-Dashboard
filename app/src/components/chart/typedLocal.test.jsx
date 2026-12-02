// app/src/components/chart/typedLocal.test.jsx
//
// The device lane of the typed text (2026-12-02, zero-network item 1): three completions with no pause, read from the
// device only, and the top one named the typed next symbol exactly when its device copy paints and covers the view.
import { render, screen, fireEvent } from '@testing-library/react'
import { describe, it, test, expect, vi, beforeEach } from 'vitest'
import SymbolSearch, { TYPED_CANDIDATES_DEBOUNCE_MS, TYPED_CANDIDATES_K } from './SymbolSearch'
import { createTypedLocal, publishTypedLocal, typedLocalList, TYPED_LOCAL_K, TYPED_LOCAL_DELAY_MS } from './typedLocal'

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve() }
const POP = { v: 't', symbols: ['CRBG', 'CRBN', 'CRM', 'CRWD', 'CRS', 'AAPL', 'F', 'FA'], pop: [40, 300, 2, 3, 90, 1, 5, 6] }

beforeEach(async () => {
  ;(await import('../../lib/tickerUniverse')).__resetTickerUniverseForTests()
  global.fetch = vi.fn(async (url) => ({ ok: true, json: async () => (String(url).includes('/api/ticker-universe') ? POP : { symbols: [] }) }))
})

const openSearch = async (props = {}) => {
  const onTypedLocal = vi.fn()
  const onTypedCandidates = vi.fn()
  render(<SymbolSearch sym="AAPL" onSymbolChange={vi.fn()} onTypedIntent={vi.fn()} onTypedCandidates={onTypedCandidates} onTypedLocal={onTypedLocal} {...props} />)
  fireEvent.click(screen.getByRole('button', { name: /AAPL — click to search/i }))
  await wait(10)
  return { input: screen.getByRole('textbox', { name: 'Search symbol or company' }), onTypedLocal, onTypedCandidates }
}

describe('TL1 SymbolSearch tells three completions with no pause', () => {
  it('the budget: three, no delay, and more than the fetch lane tells', () => {
    expect(TYPED_LOCAL_K).toBe(3)
    expect(TYPED_LOCAL_DELAY_MS).toBe(0)
    expect(TYPED_LOCAL_K).toBeGreaterThan(TYPED_CANDIDATES_K)
    expect(TYPED_CANDIDATES_DEBOUNCE_MS).toBeGreaterThan(30)       // the control below needs a real pause to stand inside
  })
  it('a keystroke is told BEFORE the fetch lane\'s pause ends, with the top three by rank', async () => {
    const { input, onTypedLocal, onTypedCandidates } = await openSearch()
    fireEvent.change(input, { target: { value: 'cr' } })
    await wait(20)
    expect(onTypedLocal.mock.calls).toEqual([[['CRM', 'CRWD', 'CRBG']]])
    // CONTROL: the fetch lane has not spoken yet at this instant, and does after its pause
    expect(onTypedCandidates).not.toHaveBeenCalled()
    await wait(TYPED_CANDIDATES_DEBOUNCE_MS + 30)
    expect(onTypedCandidates.mock.calls).toEqual([[['CRM', 'CRWD']]])
  })
  it('every key is told (no settle); the same list is not told twice; a one-letter prefix tells nothing', async () => {
    const { input, onTypedLocal } = await openSearch()
    fireEvent.change(input, { target: { value: 'c' } }); await wait(15)
    expect(onTypedLocal).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: 'cr' } }); await wait(15)
    fireEvent.change(input, { target: { value: 'crb' } }); await wait(15)
    fireEvent.change(input, { target: { value: 'crbg' } }); await wait(15)
    fireEvent.change(input, { target: { value: 'crbg ' } }); await wait(15)
    expect(onTypedLocal.mock.calls).toEqual([[['CRM', 'CRWD', 'CRBG']], [['CRBG', 'CRBN']], [['CRBG']]])
  })
  it('a paste is one change: told at once, the pasted ticker first', async () => {
    const { input, onTypedLocal } = await openSearch()
    fireEvent.change(input, { target: { value: 'CRWD' } })
    await wait(15)
    expect(onTypedLocal.mock.calls).toEqual([[['CRWD']]])
  })
  it('the chart\'s own symbol is never told; a one-letter ticker tells only itself', async () => {
    const { input, onTypedLocal } = await openSearch()
    fireEvent.change(input, { target: { value: 'aapl' } }); await wait(15)
    expect(onTypedLocal).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: 'f' } }); await wait(15)
    expect(onTypedLocal.mock.calls).toEqual([[['F']]])
  })
  it('without the prop nothing changes (the list helper is pure)', async () => {
    const { input, onTypedCandidates } = await openSearch({ onTypedLocal: null })
    fireEvent.change(input, { target: { value: 'cr' } }); await wait(TYPED_CANDIDATES_DEBOUNCE_MS + 30)
    expect(onTypedCandidates.mock.calls).toEqual([[['CRM', 'CRWD']]])
    expect(typedLocalList('cr', { sym: 'AAPL' })).toEqual(['CRM', 'CRWD', 'CRBG'])
    expect(typedLocalList('cr', { sym: 'CRM' })).toEqual(['CRWD', 'CRBG', 'CRS'])
    expect(typedLocalList('', { sym: 'AAPL' })).toEqual([])
  })
})

// a device whose reads resolve when the test says so
const device = () => {
  const gates = new Map()
  const paints = new Set()
  const asked = []
  return {
    asked, paints,
    deviceWarm: vi.fn((s, tf, o) => { asked.push([s, tf, o]); return new Promise((res) => gates.set(s, res)) }),
    devicePaints: vi.fn((s) => paints.has(s)),
    land: async (s, ok = true) => { if (ok) paints.add(s); gates.get(s)?.(ok); await flush() },
  }
}
const CTX = (over = {}) => ({ center: 'AAPL', tf: 'D', showExtended: false, covers: () => true, ...over })

describe('TL2 the host reads the device for each and names the top one only when its copy is ready', () => {
  it('all three are read from the device (and only the device) in the report\'s own task', () => {
    const d = device(); const publish = vi.fn()
    const tl = createTypedLocal({ ...d, publish })
    expect(tl.report(['crm', 'CRWD', 'CRBG', 'CRBN'], CTX({ showExtended: true }))).toEqual(['CRM', 'CRWD', 'CRBG'])
    expect(d.asked).toEqual([['CRM', 'D', { showExtended: true }], ['CRWD', 'D', { showExtended: true }], ['CRBG', 'D', { showExtended: true }]])
    expect(publish).not.toHaveBeenCalled()
  })
  it('the top one is named when its read lands and the copy paints and covers', async () => {
    const d = device(); const publish = vi.fn()
    createTypedLocal({ ...d, publish }).report(['CRM', 'CRWD'], CTX())
    await d.land('CRWD')
    expect(publish, 'named before the TOP read landed').not.toHaveBeenCalled()
    await d.land('CRM')
    expect(publish.mock.calls).toEqual([['AAPL', 'CRM']])
  })
  it('never named: the device rule refuses the copy, or it does not cover the view, or the read failed', async () => {
    for (const how of ['refused', 'short', 'throws']) {
      const d = device(); const publish = vi.fn()
      const tl = createTypedLocal({ ...d, publish })
      if (how === 'throws') d.deviceWarm.mockImplementationOnce(() => { throw new Error('x') })
      tl.report(['CRM'], CTX({ covers: () => how !== 'short' }))
      await d.land('CRM', how === 'short')
      if (how === 'throws') await flush()
      expect(publish, how).not.toHaveBeenCalled()
    }
  })
  it('a newer text, a moved chart, a reset: the older report names nothing', async () => {
    const d = device(); const publish = vi.fn()
    const tl = createTypedLocal({ ...d, publish })
    tl.report(['CRM'], CTX())
    tl.report(['CRBG'], CTX())
    await d.land('CRM')
    expect(publish).not.toHaveBeenCalled()
    await d.land('CRBG')
    expect(publish.mock.calls).toEqual([['AAPL', 'CRBG']])
    publish.mockClear()
    tl.report(['CRS'], CTX({ live: () => false }))
    await d.land('CRS')
    expect(publish).not.toHaveBeenCalled()
    tl.report(['CRWD'], CTX()); tl.reset()
    await d.land('CRWD')
    expect(publish).not.toHaveBeenCalled()
  })
  it('the chart\'s own symbol and duplicates are dropped; an empty list reads nothing', () => {
    const d = device(); const publish = vi.fn()
    const tl = createTypedLocal({ ...d, publish })
    expect(tl.report(['AAPL', 'crm', 'CRM'], CTX())).toEqual(['CRM'])
    expect(tl.report([], CTX())).toEqual([])
    expect(tl.report(null, CTX())).toEqual([])
    expect(d.deviceWarm).toHaveBeenCalledTimes(1)
  })
})

describe('TL3 the pair form (neighborFrames accepts [top, second])', () => {
  it('pair on: the second is named beside the top one when it is ready too, else the top one alone', async () => {
    const d = device(); const publish = vi.fn()
    const tl = createTypedLocal({ ...d, publish, pair: true })
    tl.report(['CRM', 'CRWD', 'CRBG'], CTX())
    await d.land('CRM')
    expect(publish, 'pair: waits for the second read too').not.toHaveBeenCalled()
    await d.land('CRWD')
    expect(publish.mock.calls).toEqual([['AAPL', ['CRM', 'CRWD']]])
    publish.mockClear()
    tl.report(['CRS', 'CRBN'], CTX())
    await d.land('CRS'); await d.land('CRBN', false)
    expect(publish.mock.calls).toEqual([['AAPL', 'CRS']])
  })
  it('CONTROL pair off: the same reads name the top one alone', async () => {
    const d = device(); const publish = vi.fn()
    createTypedLocal({ ...d, publish }).report(['CRM', 'CRWD'], CTX())
    await d.land('CRWD'); await d.land('CRM')
    expect(publish.mock.calls).toEqual([['AAPL', 'CRM']])
  })
  test('a one-name publish never drops a second the pool already named beside the same top', () => {
    const publish = vi.fn()
    const nf = { publish, topOf: () => 'CRM', secondOf: () => 'CRWD' }
    expect(publishTypedLocal('AAPL', 'CRM', nf)).toBe(false)
    expect(publish).not.toHaveBeenCalled()
    // CONTROLS: another top, no second standing, the pair form, a neighborFrames without the pair functions
    expect(publishTypedLocal('AAPL', 'CRS', nf)).toBe(true)
    expect(publishTypedLocal('AAPL', 'CRM', { publish, topOf: () => 'CRM', secondOf: () => null })).toBe(true)
    expect(publishTypedLocal('AAPL', ['CRM', 'CRBG'], nf)).toBe(true)
    expect(publishTypedLocal('AAPL', 'CRM', { publish })).toBe(true)
    expect(publish.mock.calls).toEqual([['AAPL', 'CRS'], ['AAPL', 'CRM'], ['AAPL', ['CRM', 'CRBG']], ['AAPL', 'CRM']])
  })
})
