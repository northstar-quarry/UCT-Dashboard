// (2026-12-19, perf/typed-stale-prefix) THE TYPED CANDIDATE POOL READS IN INPUT-QUIET TIME, AND A DROPPED CANDIDATE NOT AT ALL.
// On every key the pool re-ranks the text's completions (prefetch warmTypedCandidates); their hydrates (IndexedDB reads, rows
// built ahead, dispatches) ran between the keys, in front of the reply to the member's own device read of the top name.
//   P1 while the member types, a candidate's IndexedDB reads wait for input quiet
//   P2 a candidate the next key's list drops is never read; the one it keeps is read once the typing pauses
//   P3 CONTROL: a quiet page reads a candidate at once, as before
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { INPUT_QUIET_MS } from './inputQuiet'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const NOW = Date.UTC(2026, 10, 10, 23, 0)                    // Tue 18:00 ET
let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

function boot() {
  const io = { idbGet: vi.fn(async () => null), idbGetHistoryEntry: vi.fn(async () => null), idbPutMonotonic: async () => {} }
  const store = createBarStore({
    request: vi.fn(() => new Promise(() => {})), device: null, io, history: null,
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {} })
  const reads = (sym) => io.idbGet.mock.calls.filter(([s]) => s === sym).length
  return { store, pf, io, reads }
}
const key = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'A' }))
const turns = async (ms = 0) => { await vi.advanceTimersByTimeAsync(ms); for (let i = 0; i < 40; i++) await Promise.resolve() }

describe('the typed candidate pool reads in input-quiet time', () => {
  it('P1 + P2 typing holds the candidates; a dropped one is never read, a kept one is read once typing pauses', async () => {
    const w = boot()
    key()
    w.pf.warmTypedCandidates(['CRM', 'CRBG'], '5')
    await turns(50)
    expect(w.reads('CRM') + w.reads('CRBG'), 'held while typing').toBe(0)
    key()
    w.pf.warmTypedCandidates(['CRBG', 'CRBN'], '5')       // CR -> CRB: CRM dropped
    await turns(50)
    expect(w.reads('CRBG') + w.reads('CRBN')).toBe(0)
    await turns(INPUT_QUIET_MS + 2000)
    expect(w.reads('CRM'), 'the dropped candidate is never read').toBe(0)
    expect(w.reads('CRBG'), 'kept: read once typing paused').toBe(1)
    expect(w.reads('CRBN')).toBe(1)
    w.store.dispose()
  })

  it('P3 CONTROL: a quiet page reads a candidate at once', async () => {
    const w = boot()
    vi.setSystemTime(NOW + 60_000)                         // (the page clock is shared: the last key is a minute old)
    w.pf.warmTypedCandidates(['CRM'], '5')
    await turns(5)                                         // (held, it would wait INPUT_QUIET_MS)
    expect(w.reads('CRM')).toBe(1)
    w.store.dispose()
  })
})
