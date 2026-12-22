/* (uct-ios v11, lane R3) The phone app's offline pages: what the site hands the app, and when it refuses to. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SAVE_EVERY_MS, MAX_CHART_BARS, __resetOfflineSnapshotForTest, barRows, buildChartPage, buildTodayPage,
  buildWatchlistPage, forgetOfflineMember, registerOfflineChart, saveOfflineSnapshots, setOfflineMember,
} from './offlineSnapshot'
import { USER_LISTS_URL } from '../hooks/useUserTickerSet'
import { lockLandscape, unlockOrientation, saveOfflinePage, clearOfflinePages, hasNativeCapability } from './nativeBridge'

const NOW = Date.UTC(2026, 11, 22, 15, 41)
const LISTS = [
  { id: 1, name: 'Leaders', items: [{ sym: 'NVDA' }, { sym: 'aapl' }, { sym: 'NVDA' }] },
  { id: 2, name: 'Empty', items: [] },
  { id: 3, name: 'Semis', items: [{ ticker: 'AMD' }] },
]
const PRICES = { NVDA: { price: 180.456, change_pct: 1.25 }, AAPL: { price: 0, change_pct: null }, AMD: { price: 1234.5, change_pct: -2 } }
const RUNDOWN = '<h2>The Lead</h2><p>Semis led a broad rally; breadth confirmed.</p>'
const bars = (n, t0 = 1_700_000_000) => Array.from({ length: n }, (_, i) => ({ t: t0 + i * 86400, o: 10 + i, h: 12 + i, l: 9 + i, c: 11 + i }))

function shell(caps = ['offline-snapshot', 'orientation']) {
  const s = {
    platform: 'ios', bridgeVersion: 11, capabilities: caps,
    offline: { save: vi.fn(async () => ({ saved: true })), clear: vi.fn(async () => true) },
    orientation: { lockLandscape: vi.fn(async () => ({ locked: true })), unlock: vi.fn(async () => ({ locked: false })) },
  }
  window.uctNative = s
  return s
}
const cacheOf = (entries) => new Map(Object.entries(entries).map(([k, data]) => [k, { data }]))

beforeEach(() => { __resetOfflineSnapshotForTest() })
afterEach(() => { delete window.uctNative })

describe('bridge v11 helpers', () => {
  it('reach the shell by capability, and do nothing without it', async () => {
    expect(hasNativeCapability('orientation')).toBe(false)
    expect(await lockLandscape()).toBe(null)
    expect(await saveOfflinePage({})).toBe(null)
    expect(() => { unlockOrientation(); clearOfflinePages() }).not.toThrow()
    const s = shell()
    expect(hasNativeCapability('orientation')).toBe(true)
    expect(hasNativeCapability('offline-snapshot')).toBe(true)
    expect(await lockLandscape()).toEqual({ locked: true })
    unlockOrientation(); clearOfflinePages()
    expect(s.orientation.unlock).toHaveBeenCalledTimes(1)
    expect(s.offline.clear).toHaveBeenCalledTimes(1)
    expect(await saveOfflinePage({ account: 'a', page: {} })).toEqual({ saved: true })
    expect(s.offline.save).toHaveBeenCalledWith({ account: 'a', page: {} })
  })

  it('a shell that lists the capability without its methods has not got it', () => {
    window.uctNative = { platform: 'ios', bridgeVersion: 11, capabilities: ['orientation', 'offline-snapshot'], orientation: { lockLandscape() {} } }
    expect(hasNativeCapability('orientation')).toBe(false)
    expect(hasNativeCapability('offline-snapshot')).toBe(false)
  })
})

describe('the pages', () => {
  it('Today: the Wire lead and the first list with tickers, priced', () => {
    const p = buildTodayPage({ rundownHtml: RUNDOWN, lists: LISTS, prices: PRICES, now: NOW })
    expect(p.kind).toBe('today')
    expect(p.savedAt).toBe(NOW)
    expect(p.sections[0].title).toBe('Morning Wire')
    expect(p.sections[0].text).toContain('Semis led')
    expect(p.sections[1]).toEqual({ title: 'Leaders', rows: [{ label: 'NVDA', value: '180.46', change: 1.25 }, { label: 'AAPL' }] })
  })

  it('watchlists: every list with tickers, none empty', () => {
    const p = buildWatchlistPage({ lists: LISTS, prices: PRICES, now: NOW })
    expect(p.sections.map((s) => s.title)).toEqual(['Leaders', 'Semis'])
    expect(p.sections[1].rows).toEqual([{ label: 'AMD', value: '1,235', change: -2 }])
  })

  it('nothing to show is no page', () => {
    expect(buildTodayPage({ rundownHtml: '', lists: null, prices: {} })).toBe(null)
    expect(buildWatchlistPage({ lists: [], prices: {} })).toBe(null)
    expect(buildChartPage({ symbol: 'NVDA', tf: 'D', bars: bars(1) })).toBe(null)
    expect(buildChartPage({ symbol: '', tf: 'D', bars: bars(5) })).toBe(null)
  })

  it('chart: candles in milliseconds, the newest 300, bad candles dropped', () => {
    const p = buildChartPage({ symbol: 'nvda', tf: 'D', bars: [...bars(400), { t: 'x', o: 1, h: 1, l: 1, c: 1 }, { t: 1_800_000_000, o: 0, h: 1, l: 1, c: 1 }], prices: PRICES, now: NOW })
    expect(p.title).toBe('NVDA')
    expect(p.chart.symbol).toBe('NVDA')
    expect(p.chart.bars.length).toBe(MAX_CHART_BARS - 2)
    expect(p.chart.bars[0][0]).toBeGreaterThan(1e12)
    expect(p.sections[0].rows[0]).toMatchObject({ label: 'NVDA', value: '180.46' })
    expect(barRows([{ t: '2026-12-22T14:30:00Z', o: 1, h: 2, l: 1, c: 2 }])[0][0]).toBe(Date.parse('2026-12-22T14:30:00Z'))
  })
})

describe('saving', () => {
  const cache = cacheOf({ [USER_LISTS_URL]: LISTS, '/api/rundown': { html: RUNDOWN } })

  it('saves nothing for a signed-out page', async () => {
    const s = shell()
    expect(await saveOfflineSnapshots({ cache, prices: PRICES, now: NOW })).toEqual([])
    expect(s.offline.save).not.toHaveBeenCalled()
  })

  it('saves nothing without the capability (a browser, an older app)', async () => {
    const s = shell(['orientation'])
    setOfflineMember('u-1')
    expect(await saveOfflineSnapshots({ cache, prices: PRICES, now: NOW })).toEqual([])
    expect(s.offline.save).not.toHaveBeenCalled()
  })

  it('a signed-in member: Today and watchlists, for their account, and only what changed', async () => {
    const s = shell()
    setOfflineMember('u-1')
    expect(await saveOfflineSnapshots({ cache, prices: PRICES, now: NOW })).toEqual(['today', 'watchlist'])
    expect(s.offline.save.mock.calls.map(([r]) => [r.account, r.page.kind])).toEqual([['u-1', 'today'], ['u-1', 'watchlist']])
    const json = JSON.stringify(s.offline.save.mock.calls.map(([r]) => r))
    expect(json).not.toMatch(/token|cookie|email|password/i)
    // the same pages a minute later: nothing new to keep
    s.offline.save.mockClear()
    expect(await saveOfflineSnapshots({ cache, prices: PRICES, now: NOW + SAVE_EVERY_MS * 2 })).toEqual([])
    // a new price inside the minute waits; past it, it is kept
    const moved = { ...PRICES, NVDA: { price: 181, change_pct: 1.5 } }
    expect(await saveOfflineSnapshots({ cache, prices: moved, now: NOW + SAVE_EVERY_MS * 2 + 1000 })).toEqual(['today', 'watchlist'])
    const moved2 = { ...PRICES, NVDA: { price: 182, change_pct: 1.7 } }
    expect(await saveOfflineSnapshots({ cache, prices: moved2, now: NOW + SAVE_EVERY_MS * 2 + 2000 })).toEqual([])
    // ...unless the app is leaving the screen
    expect(await saveOfflineSnapshots({ cache, prices: moved2, now: NOW + SAVE_EVERY_MS * 2 + 3000, force: true })).toEqual(['today', 'watchlist'])
  })

  it('the phone chart registers its chart; leaving it keeps the last copy', async () => {
    const s = shell()
    setOfflineMember('u-1')
    let shown = { symbol: 'NVDA', tf: 'D', bars: bars(10) }
    const off = registerOfflineChart(() => shown)
    expect(await saveOfflineSnapshots({ cache: cacheOf({}), prices: PRICES, now: NOW })).toEqual(['chart'])
    shown = { symbol: 'AMD', tf: 'D', bars: bars(12) }
    off()
    shown = null
    s.offline.save.mockClear()
    expect(await saveOfflineSnapshots({ cache: cacheOf({}), prices: PRICES, now: NOW + SAVE_EVERY_MS + 1 })).toEqual(['chart'])
    expect(s.offline.save.mock.calls[0][0].page.chart.symbol).toBe('AMD')
  })

  it('sign-out stops saving and wipes the app copy; a failed save is tried again', async () => {
    const s = shell()
    setOfflineMember('u-1')
    s.offline.save.mockResolvedValueOnce({ saved: false })
    expect(await saveOfflineSnapshots({ cache, prices: PRICES, now: NOW })).toEqual(['watchlist'])
    expect(await saveOfflineSnapshots({ cache, prices: PRICES, now: NOW + 1 })).toEqual(['today'])
    forgetOfflineMember()
    expect(s.offline.clear).toHaveBeenCalledTimes(1)
    s.offline.save.mockClear()
    expect(await saveOfflineSnapshots({ cache, prices: PRICES, now: NOW + SAVE_EVERY_MS * 3, force: true })).toEqual([])
    expect(s.offline.save).not.toHaveBeenCalled()
  })

  it('a different member on the device starts clean', async () => {
    const s = shell()
    setOfflineMember('u-1')
    await saveOfflineSnapshots({ cache, prices: PRICES, now: NOW })
    setOfflineMember('u-2')
    s.offline.save.mockClear()
    expect(await saveOfflineSnapshots({ cache, prices: PRICES, now: NOW + 1 })).toEqual(['today', 'watchlist'])
    expect(s.offline.save.mock.calls.every(([r]) => r.account === 'u-2')).toBe(true)
  })
})
