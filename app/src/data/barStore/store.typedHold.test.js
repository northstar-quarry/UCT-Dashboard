// ⚡ (2026-12-22, typed switches on the slow-device rig at 3x CPU) A TYPED PREFIX'S TOP NAME IS HYDRATED WITH ITS INDEXEDDB READS
// HELD (prefetch.deviceWarm `hold`, ChartPane's device lane for an UNDECIDED top: components/chart/typedLocal.js). Through the
// real store (registry + reducer + persist + network) and the real prefetch facade, a device source that answers, a fake
// IndexedDB whose reads are counted, a server that never answers, and the page's own press clock (a real `keydown`).
//
//   H1 (red first) the member is typing: the held key press's device copy enters the store at once, and NOTHING is read from
//      IndexedDB for the key (the saved copy and the deep history wait)
//   H2 the text decides on it (the key press's read without `hold`): the held reads are made at once, no timer advanced
//   H3 a subscriber of the key (the hidden layer the name re-targets) wakes them the same way
//   H4 a prefix typed THROUGH (no one ever waits on its key): its reads are made once the page is quiet, never in the typing
//   C1 CONTROL: the same key press without `hold` reads IndexedDB at once, while typing
//   C2 CONTROL: on a quiet page `hold` holds nothing (the reads go at once): it changes only the moment, never what is read
// All prices are synthetic.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf } from './types'
import { INPUT_QUIET_MS } from './inputQuiet'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { __resetPressClockForTests, ensurePressClock } from '../../lib/pressClock'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const SAT = Date.UTC(2026, 10, 21, 20, 50)             // Sat 2026-11-21 15:50 ET: the market is shut
const FRI = Date.UTC(2026, 10, 20) / 1000
const THROUGH = FRI + 86400
function sessions(n) {
  const out = []
  const d = new Date(FRI * 1000)
  while (out.length < n) {
    const wd = d.getUTCDay()
    if (wd !== 0 && wd !== 6) out.unshift(d.getTime() / 1000)
    d.setUTCDate(d.getUTCDate() - 1)
  }
  return out
}
const ROWS = sessions(40).map((t, i) => { const o = 40 + (i % 7); return { t, o, h: o + 1, l: o - 1, c: o + 0.5, v: 1000 + i } })

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(SAT); __resetPressClockForTests(); ensurePressClock() })
afterEach(() => { vi.useRealTimers() })

function boot() {
  const request = vi.fn(() => new Promise(() => {}))    // the server never answers
  const device = {
    peek: vi.fn(() => null),
    read: vi.fn(() => Promise.resolve({ rows: ROWS, through: THROUGH, savedAt: THROUGH * 1000 })),
  }
  const io = {
    idbGet: vi.fn(async () => null), idbGetHistoryEntry: vi.fn(async () => null),
    idbPutMonotonic: async () => {}, memPutMonotonic: () => {},
  }
  const store = createBarStore({
    request, device, io, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null,
  })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => false })
  const reads = (sym) => io.idbGet.mock.calls.filter((a) => a[0] === sym).length
  return { store, device, io, pf, reads }
}
const K = keyOf({ sym: 'MINE', tf: 'D' })
/** a typed character, as the page's press clock hears it */
const type = () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'M' })) }
/** promise reactions only: no timer advanced (the quiet time is never reached by this) */
const react = async () => { for (let i = 0; i < 40; i++) await Promise.resolve() }

describe("a typed prefix's top: its IndexedDB reads wait", () => {
  it('H1 typing: the device copy enters the store at once, nothing is read from IndexedDB', async () => {
    const { store, device, pf, reads } = boot()
    type()
    pf.deviceWarm('MINE', 'D', { hold: true })
    await react()
    expect(device.read.mock.calls.some((a) => a[0] === 'MINE' && a[2]?.urgent === true), 'the device read left, urgent').toBe(true)
    expect(store.peek(K)?.source, 'the device copy is in the store').toBe('device')
    expect(store.peek(K)?.bars?.length).toBeGreaterThan(0)
    expect(reads('MINE'), 'no IndexedDB read while the member types').toBe(0)
    store.dispose()
  })

  it('H2 the text decides on it: the key press without hold makes the held reads at once', async () => {
    const { store, pf, reads } = boot()
    type()
    pf.deviceWarm('MINE', 'D', { hold: true })
    await react()
    expect(reads('MINE')).toBe(0)
    pf.deviceWarm('MINE', 'D')
    await react()
    expect(reads('MINE'), 'woken by the decided read, no timer advanced').toBe(1)
    store.dispose()
  })

  it('H3 a subscriber of the key (the layer the name re-targets) wakes them', async () => {
    const { store, pf, reads } = boot()
    type()
    pf.deviceWarm('MINE', 'D', { hold: true })
    await react()
    expect(reads('MINE')).toBe(0)
    const off = store.subscribe(K, () => {})
    await react()
    expect(reads('MINE')).toBe(1)
    off?.()
    store.dispose()
  })

  it('H4 a prefix typed through: read once the page is quiet, never during the typing', async () => {
    const { store, pf, reads } = boot()
    type()
    pf.deviceWarm('MINE', 'D', { hold: true })
    for (let i = 0; i < 4; i++) { await vi.advanceTimersByTimeAsync(100); type() }   // the member keeps typing
    expect(reads('MINE'), 'still held while the keys come').toBe(0)
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS + 50)
    expect(reads('MINE'), 'made in the quiet after the typing').toBe(1)
    store.dispose()
  })

  it('C1 CONTROL: without hold the key press reads IndexedDB at once, while typing', async () => {
    const { store, pf, reads } = boot()
    type()
    pf.deviceWarm('MINE', 'D')
    await react()
    expect(reads('MINE')).toBe(1)
    store.dispose()
  })

  it('C2 CONTROL: a quiet page: hold holds nothing', async () => {
    const { store, pf, reads } = boot()
    pf.deviceWarm('MINE', 'D', { hold: true })
    await react()
    expect(reads('MINE')).toBe(1)
    expect(store.peek(K)?.source).toBe('device')
    store.dispose()
  })
})
