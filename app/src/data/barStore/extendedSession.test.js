// The extended-session rule, client side (the live follow-up to #2781): the store's ingest drops an intraday bar outside
// its ET day's extended session, so a held 20:00 bar (live, or read into IndexedDB before the server refused them)
// cannot survive: a delta answer never deletes one. The case list is SHARED with the server's rule
// (tests/fixtures/session_clamp_cases.json, also read by tests/test_bars_live_session_clamp.py).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sessionClampApplies, inExtendedSession, clampToExtendedSession } from './extendedSession'
import { reduce, initialState } from './reducer'
import { keyOf } from './types'
import { etUnix } from './__fixtures__/seededSeries'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CASES = JSON.parse(readFileSync(path.resolve(HERE, '../../../../tests/fixtures/session_clamp_cases.json'), 'utf8'))
const at = (iso) => etUnix(iso.slice(0, 10), Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16)))

describe('extendedSession: one rule with the server', () => {
  it('the shared case list: which names the session governs', () => {
    for (const s of CASES.clamped) expect(sessionClampApplies(s), s).toBe(true)
    for (const s of CASES.exempt) expect(sessionClampApplies(s), s).toBe(false)
  })
  it('the shared case list: which instants lie inside it (half day, weekend, Thanksgiving, both DST weeks)', () => {
    for (const t of CASES.inside) expect(inExtendedSession(at(t)), t).toBe(true)
    for (const t of CASES.outside) expect(inExtendedSession(at(t)), t).toBe(false)
  })
  it('clampToExtendedSession returns the same array when nothing goes, and leaves an exempt name alone', () => {
    const rows = [{ t: at('2026-11-11T19:55') }, { t: at('2026-11-11T20:00') }]
    expect(clampToExtendedSession(rows.slice(0, 1), 'SPY')).toHaveLength(1)
    const one = rows.slice(0, 1)
    expect(clampToExtendedSession(one, 'SPY')).toBe(one)
    expect(clampToExtendedSession(rows, 'SPY').map((r) => r.t)).toEqual([at('2026-11-11T19:55')])
    expect(clampToExtendedSession(rows, 'BTC-USD')).toBe(rows)
  })
})

describe('the store never ingests a bar outside the session', () => {
  const NOW = at('2026-11-11T20:30') * 1000
  const ctx = { nowMs: NOW, streamLive: true }
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
  afterEach(() => { vi.useRealTimers() })
  const bar = (t) => ({ t, o: 100, h: 101, l: 99, c: 100.5, v: 10 })

  it('a 60m eth answer (or a held copy) carrying a 20:00 row: the row never enters the store', () => {
    const K = keyOf({ sym: 'SPY', tf: '60', session: 'eth' })
    const rows = [bar(at('2026-11-11T18:00')), bar(at('2026-11-11T19:00')), bar(at('2026-11-11T20:00'))]
    const s = reduce(initialState(K, ctx), { type: 'rest-full', payload: { bars: rows } }, ctx)
    const held = [...s.bars.map((b) => b.t), s.developing?.t].filter(Boolean)
    expect(held).not.toContain(at('2026-11-11T20:00'))
    expect(held).toContain(at('2026-11-11T19:00'))
  })
  it('a 5m answer: 20:00, 20:05 and a Saturday row go; 19:55 stays; a crypto name keeps its night', () => {
    const rows = [bar(at('2026-11-11T19:55')), bar(at('2026-11-11T20:00')), bar(at('2026-11-11T20:05'))]
    const s = reduce(initialState(keyOf({ sym: 'SPY', tf: '5' }), ctx), { type: 'rest-full', payload: { bars: rows } }, ctx)
    const held = [...s.bars.map((b) => b.t), s.developing?.t].filter(Boolean)
    expect(held).toEqual([at('2026-11-11T19:55')])
    const c = reduce(initialState(keyOf({ sym: 'BTC-USD', tf: '5' }), ctx), { type: 'rest-full', payload: { bars: rows } }, ctx)
    const kept = [...c.bars.map((b) => b.t), c.developing?.t].filter(Boolean)
    expect(kept).toHaveLength(3)
  })
  // (2026-12-06, production, a Sunday) BTCUSD is the shape the site serves a pair under: it was judged as a stock, so
  // every weekend and overnight one-minute bar the server sent was dropped, and the chart held only the candles formed
  // since it opened.
  it('a currency pair (BTCUSD, ETHUSD, SOLUSD) keeps its weekend and its night', () => {
    for (const s of ['BTCUSD', 'ETHUSD', 'SOLUSD', 'btcusd']) expect(sessionClampApplies(s), s).toBe(false)
    const rows = [bar(at('2026-12-06T00:53')), bar(at('2026-12-06T08:52')), bar(at('2026-11-11T23:00'))]
    const p = reduce(initialState(keyOf({ sym: 'BTCUSD', tf: '1' }), ctx), { type: 'rest-full', payload: { bars: rows } }, ctx)
    expect([...p.bars.map((b) => b.t), p.developing?.t].filter(Boolean)).toHaveLength(3)
  })
  it('CONTROL: a stock still loses the same Sunday rows', () => {
    const rows = [bar(at('2026-12-06T00:53')), bar(at('2026-12-06T08:52'))]
    const s = reduce(initialState(keyOf({ sym: 'SPY', tf: '1' }), ctx), { type: 'rest-full', payload: { bars: rows } }, ctx)
    expect([...s.bars.map((b) => b.t), s.developing?.t].filter(Boolean)).toHaveLength(0)
  })
})

// (2026-12-10) Since overnight trading began the quote feed carries prints from 20:00 to 04:00 ET. A live price in
// that window opened a developing bucket: a flat, volume-less candle at the current minute on every intraday chart.
describe('a live price outside the session opens no bucket', () => {
  const NIGHT = at('2026-12-09T23:05')
  const EVENING = at('2026-12-09T19:30')
  const bar = (t, c = 100) => ({ t, o: c, h: c + 1, l: c - 1, c, v: 10 })
  const seeded = (sym, tf, nowSec, session) => {
    const ctx = { nowMs: nowSec * 1000, streamLive: false }
    const rows = [bar(at('2026-12-09T19:00')), bar(at('2026-12-09T19:05'))]
    return [reduce(initialState(keyOf({ sym, tf, ...(session ? { session } : {}) }), ctx), { type: 'rest-full', payload: { bars: rows } }, ctx), ctx]
  }
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }) })
  afterEach(() => { vi.useRealTimers() })

  it('a tick at 23:05 ET: nothing forms on a stock chart; CONTROL: the same tick at 19:30 does', () => {
    vi.setSystemTime(NIGHT * 1000)
    const [s, ctx] = seeded('SPY', '5', NIGHT, 'eth')
    expect(reduce(s, { type: 'tick-fallback', event: { price: 100.4, ts: NIGHT * 1000 } }, ctx)).toBe(s)
    vi.setSystemTime(EVENING * 1000)
    const [e, ectx] = seeded('SPY', '5', EVENING, 'eth')
    const out = reduce(e, { type: 'tick-fallback', event: { price: 100.4, ts: EVENING * 1000 } }, ectx)
    expect(out.developing?.t).toBe(EVENING)
  })
  it('a push frame stamped 23:05 ET: refused; CONTROL: 19:30 is taken', () => {
    vi.setSystemTime(NIGHT * 1000)
    const [s] = seeded('SPY', '5', NIGHT, 'eth')
    const ctx = { nowMs: NIGHT * 1000, streamLive: true }
    const frame = (t) => ({ type: 'push-bar', event: { bar: { t: t * 1000, o: 100, h: 100.5, l: 99.8, c: 100.2, v: 9 }, rev: t * 1000 } })
    expect(reduce(s, frame(NIGHT), ctx)).toBe(s)
    vi.setSystemTime(EVENING * 1000)
    const [e] = seeded('SPY', '5', EVENING, 'eth')
    const out = reduce(e, frame(EVENING), { nowMs: EVENING * 1000, streamLive: true })
    expect([out.developing?.t, ...out.bars.map((b) => b.t)]).toContain(EVENING)
  })
  it('a pair trades around the clock: its 23:05 tick still forms a bar', () => {
    vi.setSystemTime(NIGHT * 1000)
    const [s, ctx] = seeded('BTCUSD', '5', NIGHT)
    expect(reduce(s, { type: 'tick-fallback', event: { price: 100.4, ts: NIGHT * 1000 } }, ctx).developing?.t).toBe(NIGHT)
  })
})

// (2026-12-10, production 01:55 ET) A delta answer carried the store's overnight row as `developing`, and the chart
// drew it after the 19:55 bar in the extended view. The answer's forming bar obeys the rule like the other live doors.
describe('an answer whose developing bar lies outside the session opens nothing', () => {
  const NIGHT = at('2026-12-10T01:57')
  const bar = (t, c = 100) => ({ t, o: c, h: c + 1, l: c - 1, c, v: 10 })
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NIGHT * 1000) })
  afterEach(() => { vi.useRealTimers() })
  const answer = (dev) => ({ contract: 1, bars: [bar(at('2026-12-09T19:50')), bar(at('2026-12-09T19:55'))], developing: dev, complete_through: null })

  it('an overnight developing row is dropped; CONTROL: a pair keeps it, and a stock keeps one inside the session', () => {
    const ctx = { nowMs: NIGHT * 1000, streamLive: true }
    const dev = { ...bar(at('2026-12-10T01:55'), 133.4), rev: 5 }
    const s = reduce(initialState(keyOf({ sym: 'NVDA', tf: '5', session: 'eth' }), ctx), { type: 'rest-full', payload: answer(dev) }, ctx)
    expect(s.developing).toBe(null)
    expect(s.bars.map((b) => b.t)).toEqual([at('2026-12-09T19:50'), at('2026-12-09T19:55')])
    const p = reduce(initialState(keyOf({ sym: 'BTCUSD', tf: '5' }), ctx), { type: 'rest-full', payload: answer(dev) }, ctx)
    expect(p.developing?.t).toBe(at('2026-12-10T01:55'))
    const EVE = at('2026-12-09T19:57')
    vi.setSystemTime(EVE * 1000)
    const ectx = { nowMs: EVE * 1000, streamLive: true }
    const inside = { contract: 1, bars: [bar(at('2026-12-09T19:50'))], developing: { ...bar(at('2026-12-09T19:55')), rev: 5 }, complete_through: null }
    const e = reduce(initialState(keyOf({ sym: 'NVDA', tf: '5', session: 'eth' }), ectx), { type: 'rest-full', payload: inside }, ectx)
    expect(e.developing?.t).toBe(at('2026-12-09T19:55'))
  })
})
