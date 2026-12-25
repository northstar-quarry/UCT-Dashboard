import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PAIR_SHAPE, isPairShaped } from './cryptoPairs'

vi.mock('./nativeBridge', () => ({
  hasNativeCapability: vi.fn(() => true),
  startLiveWatch: vi.fn(async () => ({ active: true, id: 'w0123456789abcdef', reason: '' })),
  updateLiveWatch: vi.fn(async () => ({ active: true })),
  endLiveWatch: vi.fn(async () => ({ ended: true })),
  getLiveWatchState: vi.fn(async () => null),
}))

import * as bridge from './nativeBridge'
import {
  AVAILABLE_URL, MIN_FEED_MS, REGISTER_URL, UNREGISTER_URL, __resetLockScreenWatchForTest, canWatchSymbol, feedWatch,
  getWatch, handleWatchChange, marketsOpen, nearestAlert, refreshWatch, registerWatchPush, startWatch, stopWatch,
  subscribeWatch, watchQuote, watchRefusal,
} from './lockScreenWatch'

// Monday 2026-12-21, 3:42 PM in New York: the regular session.
const NOW = 1797885720000
const ROW = { price: 181.25, change_pct: 2.41, updated_at: 1797885715 }
const ALERTS = [
  { id: 'a1', sym: 'NVDA', target_price: 185, direction: 'above', is_active: 1, alert_type: 'price' },
  { id: 'a2', sym: 'NVDA', target_price: 190, direction: 'above', is_active: 1 },
  { id: 'a3', sym: 'NVDA', target_price: 170, direction: 'below', is_active: 1 },
  { id: 'a4', sym: 'AMD', target_price: 182, direction: 'above', is_active: 1 },
]
const PUSH = { token: 'ab'.repeat(80), platform: 'ios', environment: 'production', bundleId: 'com.uctintelligence.app' }
const RUNNING = { active: true, id: 'w0123456789abcdef', symbol: 'NVDA', startedAt: 1797885720, endsAt: 1797901200, push: PUSH }

/** A fetch that answers the availability question and records every POST. */
function server({ available = true } = {}) {
  const posts = []
  const gets = []
  const fetchImpl = vi.fn(async (url, init) => {
    if (!init?.method) { gets.push(url); return { ok: true, json: async () => ({ available }) } }
    posts.push([url, JSON.parse(init.body)])
    return { ok: true, json: async () => ({}) }
  })
  return { fetchImpl, posts, gets }
}
const settle = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  __resetLockScreenWatchForTest()
  vi.clearAllMocks()
  bridge.hasNativeCapability.mockReturnValue(true)
  bridge.startLiveWatch.mockResolvedValue({ active: true, id: 'w0123456789abcdef', reason: '' })
  bridge.updateLiveWatch.mockResolvedValue({ active: true })
  bridge.getLiveWatchState.mockResolvedValue(null)
})
afterEach(() => { vi.useRealTimers() })

describe('what can be watched, and what a watch shows', () => {
  it('a plain stock or ETF ticker only', () => {
    for (const ok of ['NVDA', 'SPY', 'BRK.B', 'BF-B', 'A']) expect(canWatchSymbol(ok), ok).toBe(true)
    for (const no of ['BTCUSD', 'ETHUSD', 'QQQ/SPY', '$SPX', 'ECON:CPI', 'nvda', '', null, undefined, 42, 'TOOLONGSYMBOL']) {
      expect(canWatchSymbol(no), String(no)).toBe(false)
    }
    // the pair rule is lib/cryptoPairs' own: the two never disagree about a symbol
    for (const s of ['BTCUSD', 'OPUSD', 'SOLUSD', 'DOGEUSD', 'NVDA', 'CUSD', 'USD', 'AUSD']) {
      expect(canWatchSymbol(s), s).toBe(!isPairShaped(s) && /^[A-Z][A-Z0-9.-]{0,9}$/.test(s))
    }
    expect(PAIR_SHAPE.source).toBe('^[A-Z0-9]{1,20}USD$')
  })

  it('a quote is the row on screen: price, change and the price\'s own time', () => {
    expect(watchQuote(ROW, NOW)).toEqual({ last: 181.25, changePct: 2.41, asOf: 1797885715 })
    // milliseconds are read as seconds; a time in the future is clamped to now; no time = now
    expect(watchQuote({ price: 181.25, observed_at: 1797885715123 }, NOW).asOf).toBe(1797885715)
    expect(watchQuote({ price: 181.25, updated_at: 1797999999 }, NOW).asOf).toBe(1797885720)
    expect(watchQuote({ price: 181.25 }, NOW)).toEqual({ last: 181.25, asOf: 1797885720 })
    // a change the feed does not carry is left out, never sent as zero
    expect('changePct' in watchQuote({ price: 181.25, change_pct: null }, NOW)).toBe(false)
    for (const bad of [null, undefined, {}, { price: 0 }, { price: 'x' }, { price: -3 }, { price: 181.25, market_closed: true },
      { price: 181.25, stale: true }]) {
      expect(watchQuote(bad, NOW), JSON.stringify(bad)).toBeNull()
    }
  })

  it('the nearest armed alert the price has not reached yet', () => {
    expect(nearestAlert(ALERTS, 'NVDA', 181.25)).toEqual({ level: 185, levelKind: 'above' })
    expect(nearestAlert(ALERTS, 'NVDA', 172)).toEqual({ level: 170, levelKind: 'below' })
    // 185 is already behind the price: the next one counts
    expect(nearestAlert(ALERTS, 'NVDA', 186)).toEqual({ level: 190, levelKind: 'above' })
    expect(nearestAlert(ALERTS, 'TSLA', 181.25)).toBeNull()
    expect(nearestAlert([{ sym: 'NVDA', target_price: 185, direction: 'above', is_active: 0 }], 'NVDA', 181.25)).toBeNull()
    // a trendline alert's level moves with time: not a level to measure against
    expect(nearestAlert([{ sym: 'NVDA', target_price: 185, direction: 'above', is_active: 1, alert_type: 'trendline' }], 'NVDA', 181.25)).toBeNull()
    expect(nearestAlert([{ sym: 'NVDA', target_price: 'x', direction: 'above', is_active: 1 }], 'NVDA', 181.25)).toBeNull()
    expect(nearestAlert(null, 'NVDA', 181.25)).toBeNull()
    expect(nearestAlert(ALERTS, 'NVDA', 0)).toBeNull()
  })

  it('markets are open pre-market, in the session and after hours, and closed overnight and at the weekend', () => {
    expect(marketsOpen(new Date(NOW))).toBe(true)                          // Mon 3:42 PM ET
    expect(marketsOpen(new Date(NOW - (15 * 60 + 42 - 5 * 60) * 60000))).toBe(true)   // Mon 5:00 AM ET, pre-market
    expect(marketsOpen(new Date(NOW + (2 * 60 + 18) * 60000))).toBe(true)  // Mon 6:00 PM ET, after hours
    expect(marketsOpen(new Date(NOW + (6 * 60 + 18) * 60000))).toBe(false) // Mon 10:00 PM ET
    expect(marketsOpen(new Date(NOW - 2 * 86400000))).toBe(false)          // Saturday
  })

  it('every refusal has words, and no reason has none', () => {
    for (const r of ['disabled', 'permission', 'closed', 'price', 'signed_out', 'failed', 'invalid']) {
      expect(watchRefusal(r).length, r).toBeGreaterThan(10)
    }
    expect(watchRefusal('')).toBe('')
    expect(watchRefusal(undefined)).toBe('')
  })
})

describe('starting, feeding and stopping', () => {
  it('start hands the shell the row and the nearest alert, then registers the push with the server', async () => {
    const s = server()
    bridge.getLiveWatchState.mockResolvedValue(RUNNING)
    const seen = []
    subscribeWatch(() => seen.push(getWatch()))
    expect(await startWatch('NVDA', ROW, ALERTS, { fetchImpl: s.fetchImpl, nowMs: NOW })).toEqual({ ok: true })
    expect(bridge.startLiveWatch).toHaveBeenCalledWith({ symbol: 'NVDA', last: 181.25, changePct: 2.41, asOf: 1797885715, level: 185, levelKind: 'above' })
    expect(getWatch()).toEqual({ active: true, id: 'w0123456789abcdef', symbol: 'NVDA' })
    expect(seen).toHaveLength(1)
    await settle()
    expect(s.gets).toEqual([AVAILABLE_URL])
    expect(s.posts).toEqual([[REGISTER_URL, { id: RUNNING.id, symbol: 'NVDA', ...PUSH, endsAt: 1797901200, level: 185, levelKind: 'above' }]])
  })

  it('no alert on the symbol: price and change only', async () => {
    const s = server()
    await startWatch('NVDA', ROW, [], { fetchImpl: s.fetchImpl, nowMs: NOW })
    expect(bridge.startLiveWatch).toHaveBeenCalledWith({ symbol: 'NVDA', last: 181.25, changePct: 2.41, asOf: 1797885715 })
  })

  it('refuses without reaching the shell: no capability, a pair, no live price, markets closed', async () => {
    const s = server()
    expect(await startWatch('BTCUSD', ROW, ALERTS, { fetchImpl: s.fetchImpl, nowMs: NOW })).toEqual({ ok: false, reason: 'symbol' })
    expect(await startWatch('NVDA', { price: 181.25, market_closed: true }, ALERTS, { fetchImpl: s.fetchImpl, nowMs: NOW })).toEqual({ ok: false, reason: 'price' })
    expect(await startWatch('NVDA', ROW, ALERTS, { fetchImpl: s.fetchImpl, nowMs: NOW - 2 * 86400000 })).toEqual({ ok: false, reason: 'closed' })
    bridge.hasNativeCapability.mockReturnValue(false)
    expect(await startWatch('NVDA', ROW, ALERTS, { fetchImpl: s.fetchImpl, nowMs: NOW })).toEqual({ ok: false, reason: 'symbol' })
    expect(bridge.startLiveWatch).not.toHaveBeenCalled()
    expect(s.fetchImpl).not.toHaveBeenCalled()
    expect(getWatch().active).toBe(false)
  })

  it('the shell\'s own refusal comes back with its reason, and nothing is registered', async () => {
    const s = server()
    bridge.startLiveWatch.mockResolvedValue({ active: false, id: '', reason: 'permission' })
    expect(await startWatch('NVDA', ROW, ALERTS, { fetchImpl: s.fetchImpl, nowMs: NOW })).toEqual({ ok: false, reason: 'permission' })
    bridge.startLiveWatch.mockResolvedValue(null) // an older shell, a bridge error
    expect(await startWatch('NVDA', ROW, ALERTS, { fetchImpl: s.fetchImpl, nowMs: NOW })).toEqual({ ok: false, reason: 'failed' })
    expect(getWatch().active).toBe(false)
    expect(s.fetchImpl).not.toHaveBeenCalled()
  })

  it('a dark server costs ONE question per page load and no register, ever', async () => {
    const s = server({ available: false })
    bridge.getLiveWatchState.mockResolvedValue(RUNNING)
    await startWatch('NVDA', ROW, ALERTS, { fetchImpl: s.fetchImpl, nowMs: NOW })
    await settle()
    handleWatchChange({ type: 'token', id: RUNNING.id }, { fetchImpl: s.fetchImpl })
    await stopWatch({ fetchImpl: s.fetchImpl })
    await settle()
    expect(s.gets).toEqual([AVAILABLE_URL])
    expect(s.posts).toEqual([])
  })

  it('no token yet (an unsigned build, a phone without push): nothing is registered until one arrives', async () => {
    const s = server()
    bridge.getLiveWatchState.mockResolvedValue({ ...RUNNING, push: null })
    await startWatch('NVDA', ROW, ALERTS, { fetchImpl: s.fetchImpl, nowMs: NOW })
    await settle()
    expect(s.posts).toEqual([])
    bridge.getLiveWatchState.mockResolvedValue(RUNNING)
    handleWatchChange({ type: 'token', id: RUNNING.id, push: PUSH }, { fetchImpl: s.fetchImpl })
    await settle()
    expect(s.posts.map((p) => p[0])).toEqual([REGISTER_URL])
  })

  it('feeds at most one update every 5 s, and only a live price', async () => {
    const s = server({ available: false })
    await startWatch('NVDA', ROW, ALERTS, { fetchImpl: s.fetchImpl, nowMs: NOW })
    const next = { price: 182, change_pct: 2.83, updated_at: 1797885722 }
    expect(await feedWatch(next, ALERTS, { fetchImpl: s.fetchImpl, nowMs: NOW + MIN_FEED_MS - 1 })).toBe(false)
    expect(await feedWatch({ price: 182, market_closed: true }, ALERTS, { fetchImpl: s.fetchImpl, nowMs: NOW + MIN_FEED_MS })).toBe(false)
    expect(bridge.updateLiveWatch).not.toHaveBeenCalled()
    expect(await feedWatch(next, ALERTS, { fetchImpl: s.fetchImpl, nowMs: NOW + MIN_FEED_MS })).toBe(true)
    // the level did not move: the update names only the quote
    expect(bridge.updateLiveWatch).toHaveBeenCalledWith({ last: 182, changePct: 2.83, asOf: 1797885722 })
    expect(await feedWatch(next, ALERTS, { fetchImpl: s.fetchImpl, nowMs: NOW + MIN_FEED_MS + 100 })).toBe(false)
    expect(bridge.updateLiveWatch).toHaveBeenCalledTimes(1)
    expect(MIN_FEED_MS).toBe(5000)
  })

  it('nothing running: a feed is a no-op', async () => {
    expect(await feedWatch(ROW, ALERTS, { nowMs: NOW })).toBe(false)
    expect(bridge.updateLiveWatch).not.toHaveBeenCalled()
  })

  it('a moved or deleted alert rides the next update and is re-registered', async () => {
    const s = server()
    bridge.getLiveWatchState.mockResolvedValue(RUNNING)
    await startWatch('NVDA', ROW, ALERTS, { fetchImpl: s.fetchImpl, nowMs: NOW })
    await settle()
    const moved = [{ sym: 'NVDA', target_price: 183, direction: 'above', is_active: 1 }]
    await feedWatch(ROW, moved, { fetchImpl: s.fetchImpl, nowMs: NOW + 6000 })
    expect(bridge.updateLiveWatch).toHaveBeenLastCalledWith({ last: 181.25, changePct: 2.41, asOf: 1797885715, level: 183, levelKind: 'above' })
    await settle()
    expect(s.posts.at(-1)).toEqual([REGISTER_URL, expect.objectContaining({ level: 183, levelKind: 'above' })])
    // the alert is deleted: the watch is told the level is gone (null), and the server too
    await feedWatch(ROW, [], { fetchImpl: s.fetchImpl, nowMs: NOW + 12000 })
    expect(bridge.updateLiveWatch).toHaveBeenLastCalledWith({ last: 181.25, changePct: 2.41, asOf: 1797885715, level: null })
    await settle()
    expect('level' in s.posts.at(-1)[1]).toBe(false)
    // alerts still loading (not an array) never clears a level
    await feedWatch(ROW, undefined, { fetchImpl: s.fetchImpl, nowMs: NOW + 18000 })
    expect(bridge.updateLiveWatch).toHaveBeenLastCalledWith({ last: 181.25, changePct: 2.41, asOf: 1797885715 })
  })

  it('the shell ending the watch on an update (the level was hit) clears it and unregisters', async () => {
    const s = server()
    bridge.getLiveWatchState.mockResolvedValue(RUNNING)
    await startWatch('NVDA', ROW, ALERTS, { fetchImpl: s.fetchImpl, nowMs: NOW })
    await settle()
    bridge.updateLiveWatch.mockResolvedValue({ active: false })
    await feedWatch({ price: 185.2, change_pct: 4.6, updated_at: 1797885730 }, ALERTS, { fetchImpl: s.fetchImpl, nowMs: NOW + 10000 })
    await settle()
    expect(getWatch().active).toBe(false)
    expect(s.posts.at(-1)).toEqual([UNREGISTER_URL, { id: RUNNING.id }])
  })

  it('stop ends it in the shell, clears it and unregisters', async () => {
    const s = server()
    bridge.getLiveWatchState.mockResolvedValue(RUNNING)
    await startWatch('NVDA', ROW, ALERTS, { fetchImpl: s.fetchImpl, nowMs: NOW })
    await settle()
    await stopWatch({ fetchImpl: s.fetchImpl })
    await settle()
    expect(bridge.endLiveWatch).toHaveBeenCalledWith('stopped')
    expect(getWatch()).toEqual({ active: false, id: '', symbol: '' })
    expect(s.posts.at(-1)).toEqual([UNREGISTER_URL, { id: RUNNING.id }])
  })

  it('an end the page did not make (Stop on the notification, a swipe) clears it and unregisters', async () => {
    const s = server()
    bridge.getLiveWatchState.mockResolvedValue(RUNNING)
    await startWatch('NVDA', ROW, ALERTS, { fetchImpl: s.fetchImpl, nowMs: NOW })
    await settle()
    // an end for ANOTHER watch (the one this one replaced) leaves this one alone
    handleWatchChange({ type: 'ended', id: 'w0000000000000000', symbol: 'AMD', reason: 'stopped' }, { fetchImpl: s.fetchImpl })
    expect(getWatch().active).toBe(true)
    handleWatchChange({ type: 'ended', id: RUNNING.id, symbol: 'NVDA', reason: 'stopped' }, { fetchImpl: s.fetchImpl })
    await settle()
    expect(getWatch().active).toBe(false)
    expect(s.posts.at(-1)).toEqual([UNREGISTER_URL, { id: RUNNING.id }])
    expect(() => handleWatchChange(null)).not.toThrow()
  })

  it('starting on another symbol replaces the watch and unregisters the old one', async () => {
    const s = server()
    bridge.getLiveWatchState.mockResolvedValue(RUNNING)
    await startWatch('NVDA', ROW, ALERTS, { fetchImpl: s.fetchImpl, nowMs: NOW })
    await settle()
    bridge.startLiveWatch.mockResolvedValue({ active: true, id: 'wfedcba9876543210', reason: '' })
    bridge.getLiveWatchState.mockResolvedValue({ ...RUNNING, id: 'wfedcba9876543210', symbol: 'AMD' })
    await startWatch('AMD', { price: 140, change_pct: 1.1 }, ALERTS, { fetchImpl: s.fetchImpl, nowMs: NOW + 1000 })
    await settle()
    expect(getWatch()).toEqual({ active: true, id: 'wfedcba9876543210', symbol: 'AMD' })
    expect(s.posts.map((p) => [p[0], p[1].id])).toEqual([
      [REGISTER_URL, RUNNING.id], [UNREGISTER_URL, RUNNING.id], [REGISTER_URL, 'wfedcba9876543210'],
    ])
    expect(s.posts.at(-1)[1]).toMatchObject({ symbol: 'AMD', level: 182, levelKind: 'above' })
  })

  it('refresh reads what the shell is running (after a reload or a resume)', async () => {
    bridge.getLiveWatchState.mockResolvedValue(RUNNING)
    expect(await refreshWatch()).toEqual({ active: true, id: RUNNING.id, symbol: 'NVDA' })
    bridge.getLiveWatchState.mockResolvedValue({ active: false })
    expect((await refreshWatch()).active).toBe(false)
    bridge.getLiveWatchState.mockResolvedValue(null)   // a browser, an older shell
    expect((await refreshWatch()).active).toBe(false)
  })

  it('a failing network never throws into the page', async () => {
    const fetchImpl = vi.fn(async () => { throw new Error('offline') })
    bridge.getLiveWatchState.mockResolvedValue(RUNNING)
    expect(await startWatch('NVDA', ROW, ALERTS, { fetchImpl, nowMs: NOW })).toEqual({ ok: true })
    await settle()
    expect(await registerWatchPush(fetchImpl)).toBe(false)
    expect(getWatch().active).toBe(true)
  })
})
