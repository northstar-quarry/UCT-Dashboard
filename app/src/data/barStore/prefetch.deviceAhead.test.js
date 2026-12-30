// (2026-12-17, the slow-PC typed sweeps) THE TYPED TEXT'S PREDICTED NAME IS READ INTO THE DEVICE CLIENT'S CACHE ONLY
// (prefetch.deviceAhead): one read on the background lane, and nothing else. No registry entry, no hydrate, nothing a chart
// subscribes to: a wrong guess must cost the page nothing but that read. The real store and prefetch, a fake device source.
//   DA1 a background read of the key's device timeframe; the store holds no entry for it afterwards
//       CONTROL: the key press's own look (deviceWarm) on the same key does make the entry
//   DA2 nothing with no symbol or no source
//   DA4 (review of #6215) the top's warm asked inside a batch's synchronous phase asks the device IN THE CALL (urgent,
//       handNow: into the batch's one message, before any microtask); (negative) outside a batch, nothing extra is asked
//   DA5 (2026-12-30, deviceStore/aheadMemory) typedAhead: the first completions at three timeframes at most, four names at D / W / M, in
//       one call; no store entry, no read of the store's; the extended-hours view asks its own copies; nothing after a kill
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
import { noteDeviceStoreStopped, __resetChartSpeedForTests } from '../../lib/chartSpeed'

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

  it('DA5 the first completions, from the device only: one call, no entry, bounded, none after a kill', async () => {
    const b = make()
    b.src.readAhead = vi.fn(); b.src.endAhead = vi.fn()
    const names = ['NVDA', 'NVDL', 'NVO', 'NVAX', 'NVTS', 'NVS', 'NVCR', 'NVMI']
    b.pf.typedAhead(names, ['5', '60', '5', 'D', '15'])
    expect(b.src.readAhead.mock.calls).toEqual([[[{ tf: '5', syms: names }, { tf: '60', syms: names }, { tf: 'D', syms: names.slice(0, 4) }]]])
    expect([b.src.read.mock.calls.length, b.device.read.mock.calls.length], 'a read of the store left').toEqual([0, 0])
    expect(names.some((s) => b.store.peek(keyOf({ sym: s, tf: '5' }))), 'an entry was made').toBe(false)
    b.pf.typedAhead(['NVDA'], ['60'], { showExtended: true })
    expect(b.src.readAhead.mock.calls.length, 'this browser keeps no extended copies: never the regular ones in their place').toBe(1)
    b.pf.typedAheadEnd({ chosen: true }); b.pf.typedAheadEnd()
    expect(b.src.endAhead.mock.calls).toEqual([[{ chosen: true }], [{ chosen: false }]])
    b.pf.typedAhead(['NVDA'], ['60'])
    expect(b.src.readAhead.mock.calls.length, 'CONTROL').toBe(2)
    noteDeviceStoreStopped()
    b.pf.typedAhead(['NVDA'], ['60'])
    __resetChartSpeedForTests()
    expect(b.src.readAhead.mock.calls.length, 'read after a kill').toBe(2)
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
