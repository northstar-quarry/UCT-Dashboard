// ⚡ (2026-12-29) THE CHART ON SCREEN ASKS FOR ITS LIVE CANDLE NOW (lib/barsStreamManager `want`, `soon`; why:
// lib/streamRebuildDelay.js QUICK_*). The store knows which chart is on screen: a subscriber that is not hidden, or a
// hidden layer the switch just showed (`setHidden(false)`, called in the press's own task).
//   W1 a chart's stream subscription is `soon`, a row ahead's is not
//   W2 shown at its subscribe: wanted once; hidden: not, until it is shown; hiding it again asks nothing
//   W3 a second subscriber of a hidden key that is on screen wants it
//   W4 D / W / M want the 1m pair they fold; a dated window and a build without the push feed want nothing
//   W5 (red first) the real pool: a switch to a hidden chart is on the wire a gather later, though every other hidden chart
//      changes its target meanwhile
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { keyOf } from './types'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import * as pool from '../../lib/barsStreamManager'
import { REBUILD_GATHER_MS } from '../../lib/streamRebuildDelay'

const K = (sym, tf = '5') => keyOf({ sym, tf, session: 'rth' })
const io = { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} }
const opts = (o = {}) => ({
  request: () => new Promise(() => {}), history: null, device: null, io, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => true, ...o,
})

function world(o = {}) {
  const stream = fakeStream()
  stream.wanted = []
  stream.want = (sym, tf, session) => stream.wanted.push([sym, tf, session])
  const store = createBarStore(opts({ stream, ...o }))
  return { store, stream }
}
const sub = (store, key, o) => store.subscribe(key, () => {}, { session: 'rth', ...o })

describe('the chart on screen wants its live candle', () => {
  it('W1 a chart is `soon`, a row ahead is not', () => {
    const { store, stream } = world()
    sub(store, K('TSLA'), {})
    store.live.attach(K('NVDA'), { session: 'rth', pushOnly: true })
    expect(stream.subsOf('TSLA:5').map((c) => c.soon)).toEqual([true])
    expect(stream.subsOf('NVDA:5').map((c) => !!c.soon)).toEqual([false])
  })

  it('W2 shown: wanted once; hidden: only when it is shown', () => {
    const { store, stream } = world()
    sub(store, K('TSLA'), {})
    expect(stream.wanted).toEqual([['TSLA', '5', 'rth']])
    const off = sub(store, K('NVDA'), { hidden: true })
    expect(stream.wanted.length).toBe(1)
    off.setHidden(false)
    expect(stream.wanted.slice(1)).toEqual([['NVDA', '5', 'rth']])
    off.setHidden(true)
    off.setHidden(true)
    expect(stream.wanted.length).toBe(2)
  })

  it('W3 a second subscriber of a hidden key that is on screen wants it', () => {
    const { store, stream } = world()
    sub(store, K('NVDA'), { hidden: true })
    expect(stream.wanted).toEqual([])
    sub(store, K('NVDA'), {})
    expect(stream.wanted).toEqual([['NVDA', '5', 'rth']])
  })

  it('W4 D wants the 1m pair it folds; a dated window and a build without the push feed want nothing', () => {
    const a = world()
    sub(a.store, K('TSLA', 'D'), {})
    expect(a.stream.wanted).toEqual([['TSLA', '1', 'rth']])
    a.stream.wanted.length = 0
    sub(a.store, keyOf({ sym: 'TSLA', tf: '5', session: 'rth', window: { to: 1_790_000_000 } }), {})
    expect(a.stream.wanted).toEqual([])
    const b = world({ pushEnabled: () => false })
    sub(b.store, K('TSLA'), {})
    expect(b.stream.wanted).toEqual([])
  })

  describe('with the real pool', () => {
    class MockES {
      static all = []
      constructor(url) { this.url = url; this.at = Date.now(); this.closed = false; MockES.all.push(this) }
      addEventListener() {}
      close() { this.closed = true }
    }
    beforeEach(() => { vi.useFakeTimers(); MockES.all = []; globalThis.EventSource = MockES; pool._resetForTests() })
    afterEach(() => { pool._resetForTests(); vi.useRealTimers() })

    it('W5 (red first) the switched-to chart is on the wire a gather later, while the other hidden charts change', () => {
      const store = createBarStore(opts({ stream: pool }))
      sub(store, K('SPY'), {})
      vi.advanceTimersByTime(REBUILD_GATHER_MS + 200)
      // the hidden charts use up their own share, so TSLA's pair still waits when its chart is shown
      const hid = []
      for (const s of ['A', 'B', 'C', 'D']) { hid.shift()?.(); hid.push(sub(store, K(s), { hidden: true })); vi.advanceTimersByTime(100) }
      hid.shift()?.()
      const tsla = sub(store, K('TSLA'), { hidden: true })
      vi.advanceTimersByTime(100)
      const asked = () => MockES.all.filter((e) => e.url.includes('TSLA'))
      expect(asked().length).toBe(0)
      const t0 = Date.now()
      tsla.setHidden(false)                                    // the press
      for (const s of ['E', 'F', 'G']) { vi.advanceTimersByTime(20); sub(store, K(s), { hidden: true }) }
      vi.advanceTimersByTime(20)
      expect(asked().length).toBeGreaterThan(0)
      expect(asked()[0].at - t0).toBeLessThanOrEqual(REBUILD_GATHER_MS)
    })
  })
})
