// (2026-12-17, the slow-PC typed sweeps) THE TYPED TEXT'S PREDICTED NAME IS READ INTO THE DEVICE CLIENT'S CACHE ONLY
// (prefetch.deviceAhead): one read on the background lane, and nothing else. No registry entry, no hydrate, nothing a chart
// subscribes to: a wrong guess must cost the page nothing but that read. The real store and prefetch, a fake device source.
//   DA1 a background read of the key's device timeframe; the store holds no entry for it afterwards
//       CONTROL: the key press's own look (deviceWarm) on the same key does make the entry
//   DA2 nothing with no symbol or no source
//   DA4 (review of #6215) the top's warm asked inside a batch's synchronous phase asks the device IN THE CALL (urgent,
//       handNow: into the batch's one message, before any microtask); (negative) outside a batch, nothing extra is asked
//   DA3 (2026-12-23, deviceStore/readSchedule) the typed lane's URGENT guess read says `handNow` (a cache fill: its answer is
//       never held for an idle page); (negative) the background guess read asks exactly as before
// Mutation proof (remote runs): deviceAhead made a deviceWarm(..., { background: true }) -> DA1 red (an entry made);
// the read asked `urgent` -> DA1 red.
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { batchDeviceReads, _resetReadSchedule } from '../deviceStore/readSchedule'
import { keyOf } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear() })

const make = () => {
  const now = Math.floor(Date.now() / 1000)
  const rows = Array.from({ length: 50 }, (_, i) => ({ t: now - (50 - i) * 300, o: 10, h: 11, l: 9, c: 10, v: 100 + i }))
  const device = { peek: vi.fn(() => null), read: vi.fn(async () => ({ rows, through: now, savedAt: now * 1000 })) }
  const io = { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} }
  const store = createBarStore({ request: vi.fn(() => new Promise(() => {})), device, io, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null })
  const src = { read: vi.fn(async () => ({ t: [1], o: [1], h: [1], l: [1], c: [1], v: [1] })) }
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => false, deviceSource: () => src })
  return { store, device, src, pf }
}

describe('DA prefetch.deviceAhead', () => {
  it('DA1 one background read into the device cache; no store entry (CONTROL: deviceWarm makes one)', async () => {
    const b = make()
    const key = keyOf({ sym: 'AAPL', tf: '5' })
    await expect(b.pf.deviceAhead('aapl', '5')).resolves.toBe(true)
    expect(b.src.read.mock.calls, 'one read, no lane option: the background lane').toEqual([['AAPL', '5']])
    expect(b.store.peek(key), 'the guess made a store entry').toBeFalsy()
    expect(b.device.read, 'the store\'s own device read ran for the guess').not.toHaveBeenCalled()
    // CONTROL: the key press's own look makes the entry (and reads through the store's source)
    await b.pf.deviceWarm('AAPL', '5')
    await new Promise((r) => setTimeout(r, 20))
    expect(b.store.peek(key), 'NON-VACUITY: the same key, looked at by a press').toBeTruthy()
  })

  it('DA3 the urgent guess read asks handNow; the background one as before', async () => {
    const b = make()
    await b.pf.deviceAhead('AAPL', '5', { urgent: true })
    await b.pf.deviceAhead('MSFT', '5')
    expect(b.src.read.mock.calls).toEqual([['AAPL', '5', { urgent: true, handNow: true }], ['MSFT', '5']])
  })

  it('DA4 a warm in a batch\'s sync phase asks the device in the call; (negative) outside a batch it does not', () => {
    _resetReadSchedule()
    const b = make()
    batchDeviceReads(() => { b.pf.deviceWarm('AAPL', '5') })
    expect(b.src.read.mock.calls, 'in the call').toEqual([['AAPL', '5', { urgent: true, handNow: true }]])
    b.pf.deviceWarm('MSFT', '5')
    b.pf.deviceWarm('NVDA', '5', { background: true })
    expect(b.src.read.mock.calls.length, 'outside a batch: the store\'s own read only').toBe(1)
    _resetReadSchedule()
  })

  it('DA2 nothing with no symbol or no source', async () => {
    const b = make()
    await expect(b.pf.deviceAhead('', '5')).resolves.toBe(false)
    expect(b.src.read).not.toHaveBeenCalled()
    const none = createPrefetch({ store: b.store, tickerMeta: () => {}, extended: () => false, deviceSource: () => null })
    await expect(none.deviceAhead('AAPL', '5')).resolves.toBe(false)
    await expect(b.pf.deviceAhead('AAPL', '5')).resolves.toBe(true)
    expect(b.src.read, 'NON-VACUITY: a served timeframe is read').toHaveBeenCalledTimes(1)
  })
})
