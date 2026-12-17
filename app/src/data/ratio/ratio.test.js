import { describe, it, expect, vi, beforeEach } from 'vitest'
import { combineRows, ratioDeveloping } from './combine'
import { createRatioFeed, _resetRatioFeedForTests } from './ratioFeed'
import { composeQuote } from '../../lib/ratioQuote'
import { parseRatio } from '../../lib/ratioSymbol'
import { viewDevelopingOf } from '../../components/chart/useBarSnapshotBars'
import { createBarStore } from '../barStore'

const DIV = parseRatio('AAA/BBB')
const b = (t, o, h, l, c, v = 1) => ({ t, o, h, l, c, v })
const T = 1797000000 - (1797000000 % 300)

describe('combineRows', () => {
  it('divides field by field and widens the wick to hold all four', () => {
    const [r] = combineRows([[b('2026-01-02', 10, 12, 8, 11, 7)], [b('2026-01-02', 5, 6, 2, 4)]], DIV.evaluate)
    expect(r).toEqual({ t: '2026-01-02', o: 2, h: 4, l: 2, c: 2.75, v: 7 })
  })
  it('an inverse keeps high above low', () => {
    const [r] = combineRows([[b('d', 2, 4, 1, 2)]], parseRatio('1/AAA').evaluate)
    expect(r).toMatchObject({ h: 1, l: 0.25 })
  })
  it('daily: only days every leg has', () => {
    const r = combineRows([[b('1', 1, 1, 1, 1), b('2', 2, 2, 2, 2), b('4', 4, 4, 4, 4)], [b('2', 1, 1, 1, 1), b('3', 1, 1, 1, 1), b('4', 1, 1, 1, 1)]], DIV.evaluate)
    expect(r.map((x) => x.t)).toEqual(['2', '4'])
  })
  it('intraday: a quiet leg stands at its last close, the same day only', () => {
    const a = [b(T, 10, 10, 10, 10), b(T + 300, 12, 12, 12, 12), b(T + 86400, 20, 20, 20, 20)]
    const q = [b(T, 2, 2, 2, 2)]
    expect(combineRows([a, q], DIV.evaluate, { intraday: true, live: [true, true] }).map((x) => [x.t - T, x.c])).toEqual([[0, 5], [300, 6]])
    // a leg whose own feed is behind is missing data, not a quiet market
    expect(combineRows([a, q], DIV.evaluate, { intraday: true, live: [true, false] }).map((x) => x.t - T)).toEqual([0])
  })
  it('a spread may go below zero; a zero divisor draws nothing', () => {
    const z = [b('1', 1, 1, 1, 1)]
    expect(combineRows([z, [b('1', 3, 3, 3, 3)]], parseRatio('AAA-BBB').evaluate)[0].c).toBe(-2)
    expect(combineRows([z, [b('1', 0, 0, 0, 0)]], DIV.evaluate)).toEqual([])
  })
})

describe('ratioDeveloping', () => {
  const leg = (dev, last = null, live = true) => ({ dev, last, live })
  it('reads each leg\'s forming candle, or its last close when it has not traded in the bucket', () => {
    expect(ratioDeveloping([leg(b(T, 10, 12, 9, 11)), leg(b(T, 5, 5, 5, 5))], DIV.evaluate, { intraday: true }).c).toBe(2.2)
    expect(ratioDeveloping([leg(b(T + 300, 10, 10, 10, 10)), leg(b(T, 5, 6, 4, 4))], DIV.evaluate, { intraday: true })).toMatchObject({ t: T + 300, c: 2.5, o: 2.5 })
    expect(ratioDeveloping([leg(b(T, 1, 1, 1, 1)), leg(null, null, false)], DIV.evaluate, { intraday: true })).toBe(null)
  })
})

// the REAL store (registry, reducer, live fold), no network: rows and trades go in as the server's and the stream's do
function rig() {
  const store = createBarStore({ request: () => new Promise(() => {}) })
  return store
}

describe('createRatioFeed', () => {
  beforeEach(() => _resetRatioFeedForTests())
  function fake() {
    const snaps = new Map(); const subs = []
    const set = (key, bars, dev = null, status = 'current') => snaps.set(key, { key, sym: key.split('_')[0], tf: key.split('_')[1], status, bars, developing: dev, restSeen: true, devRev: 1, baseRev: 1 })
    return {
      snaps, set,
      store: {
        getSnapshot: (k) => snaps.get(k) ?? { key: k, status: 'empty', bars: [], developing: null },
        getBaseSnapshot: (k) => snaps.get(k) ?? { key: k, status: 'empty', bars: [], developing: null },
        subscribe: (k, cb) => { const s = { k, cb, kind: 'base' }; subs.push(s); return () => subs.splice(subs.indexOf(s), 1) },
        subscribeDeveloping: (k, cb) => { const s = { k, cb, kind: 'dev' }; subs.push(s); return () => subs.splice(subs.indexOf(s), 1) },
        lakePending: () => false, deepPending: () => false,
      },
      fire: (k, kind) => subs.filter((s) => s.k === k && s.kind === kind).forEach((s) => s.cb()),
      subs,
    }
  }
  const rows = (c) => [b(T - 300, c, c, c, c), b(T, c, c, c, c)]
  const make = (f, over = {}) => createRatioFeed({ store: f.store, ratio: DIV, keys: ['AAA_5', 'BBB_5'], developing: (s) => (s.developing ? { ...s.developing } : null), ...over })

  it('has its candles in the very first call when both legs are held', () => {
    const f = fake(); f.set('AAA_5', rows(10)); f.set('BBB_5', rows(4))
    expect(make(f).getState().bars.map((x) => x.c)).toEqual([2.5, 2.5])
  })
  it('a tick of EITHER leg moves the forming candle, without a new base state', async () => {
    const f = fake(); f.set('AAA_5', rows(10), b(T, 10, 10, 10, 10)); f.set('BBB_5', rows(4), b(T, 4, 4, 4, 4))
    const feed = make(f); const base = vi.fn(); const dev = vi.fn()
    feed.subscribe(base); feed.subscribeDev(dev); feed.start()
    await Promise.resolve(); await Promise.resolve()
    base.mockClear(); dev.mockClear()
    const was = feed.getState()
    f.snaps.get('AAA_5').developing = b(T, 10, 12, 10, 12); f.fire('AAA_5', 'dev')
    await Promise.resolve()
    expect(feed.getState().dev).toMatchObject({ t: T, c: 3, h: 3 })
    f.snaps.get('BBB_5').developing = b(T, 4, 4, 3, 3); f.fire('BBB_5', 'dev')
    await Promise.resolve()
    expect(feed.getState().dev.c).toBe(4)
    expect(dev).toHaveBeenCalledTimes(2)
    expect(base).not.toHaveBeenCalled()
    expect(feed.getState()).toBe(was)
    feed.stop(); expect(f.subs).toHaveLength(0)
  })
  it('waits for the second leg, then paints whole; names a leg that has no data', async () => {
    const f = fake(); f.set('AAA_5', rows(10))
    const feed = make(f); feed.start(); await Promise.resolve()
    expect(feed.getState().bars).toBe(null)
    f.set('BBB_5', rows(5)); f.fire('BBB_5', 'base'); await Promise.resolve()
    expect(feed.getState().bars).toHaveLength(2)
    const g = fake(); g.set('AAA_5', rows(1)); g.set('BBB_5', [], null, 'unavailable')
    expect(make(g).getState()).toMatchObject({ error: 'no_data', missing: 'BBB' })
  })
  it('runs on the real store', () => {
    const feed = createRatioFeed({ store: rig(), ratio: DIV, keys: ['AAA_5', 'BBB_5'], developing: viewDevelopingOf })
    expect(feed.getState().bars).toBe(null)
  })
})

describe('composeQuote', () => {
  it('prices and day change from the legs; extended hours keep the regular change', () => {
    const q = composeQuote(DIV, [{ price: 110, prev_close: 100 }, { price: 50, prev_close: 50 }])
    expect(q.price).toBeCloseTo(2.2); expect(q.change_pct).toBeCloseTo(10)
    const e = composeQuote(DIV, [{ price: 120, prev_close: 100, change: 10, ext_session: 'post_market', ext_price: 120, day_close: 110 }, { price: 50, prev_close: 50, change: 0, ext_session: 'post_market', day_close: 50 }])
    expect(e.change_pct).toBeCloseTo(10); expect(e.ext_price).toBeCloseTo(2.4); expect(e.day_close).toBeCloseTo(2.2)
    expect(composeQuote(DIV, [{ price: 1 }, null])).toBe(null)
  })
})
