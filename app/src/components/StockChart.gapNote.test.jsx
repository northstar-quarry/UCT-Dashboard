// app/src/components/StockChart.gapNote.test.jsx
//
// ⭐ (2026-12-28, the goal scorecard CLEAN1222) BRR 1m AT 9/11/2015 DREW AN EARLIER COMPANY'S BARS OF AUGUST 2007 AND SAID NOTHING. The
// symbol was free for eighteen years; its own days start 7/31/2025 and its listing is not final, so the note that names the
// gap (chart/anchorHistory anchorGapProved) had no proof. The REAL StockChart on the REAL bar store: the 1m window as the
// history lake or the held rows give it (no word on its tail, so by today's clock it reads UPDATING: prefetch settledRows), a daily
// (or weekly) chart of the same symbol beside it, as on a board. Which bars are drawn never changes.
//   G1 a daily chart beside it: the note, naming the last bar before the date (red without the rule); G2 a weekly one: the same
//   G8 (BBBB) the same, its older window cut from the minutes the chart already held (network `_windowFromHeld`), trimmed to the view
//   G5 (2026-12-30, GOAL1229N: LWACU) NO other chart on the board: the chart asks the days itself and says the note; G6 silent
//      where those days run through the date; G7 no day is asked for a date the window has bars at
//   G3 silent: the symbol's own days run through the date (a quiet name whose minutes we lack); G4 silent: a gap under 150 days
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { installRecordingCanvas } from '../testing/stockChartLibraryTrace'
import { etUnix } from '../data/barStore/__fixtures__/seededSeries'

const S = vi.hoisted(() => ({ calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] }))
vi.mock('lightweight-charts', async () => (await import('../testing/stockChartLibraryTrace')).recordingLibrary(S))
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
vi.mock('../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }), useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

const clock = pinWallClock('2026-12-22T22:00:00Z')
afterAll(() => clock.restore())
const DATE = '2015-09-11'
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const until = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await wait(20) } return false }
const row = (t, i) => ({ t, o: 10, h: 10.5, l: 9.5, c: 10 + (i % 5) * 0.1, v: 1000 + i })
/** one regular session of 1-minute rows */
const session = (iso) => Array.from({ length: 390 }, (_, i) => row(etUnix(iso, 570 + i), i))
const weekdays = (a, b, step = 1) => {
  const out = []
  for (let ms = Date.parse(`${a}T00:00:00Z`); ms <= Date.parse(`${b}T00:00:00Z`); ms += 86_400_000) {
    const wd = new Date(ms).getUTCDay()
    if (step === 7 ? wd === 5 : wd !== 0 && wd !== 6) out.push(new Date(ms).toISOString().slice(0, 10))
  }
  return out.map((t, i) => row(t, i))
}
const OLD = ['2007-08-06', '2007-08-07', '2007-08-08', '2007-08-09'].flatMap(session)   // the earlier company's last days
const note = () => document.querySelector('[data-view-date-note]')
let M, minutes, days, present
const asks = []

async function board(tf, { undatedFirst = false } = {}) {
  Object.assign(S, { calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] })
  localStorage.clear()
  if (undatedFirst) localStorage.setItem('uct.historyLake', '1')   // (as in the app; the test runner's default is off)
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  vi.stubGlobal('fetch', vi.fn((url) => {
    const json = (b) => { const r = { ok: true, status: 200, headers: { get: () => null }, json: async () => b }; r.clone = () => r; return r }
    const u = String(url)
    if (u.includes('/api/ticker-ipo/BRR')) return Promise.resolve(json({ symbol: 'BRR', list_date: null, first_trade_date: null, first_trade_final: false }))
    if (!/\/api\/bars(-history)?\/BRR\?/.test(u)) return Promise.resolve(json({}))
    const k = /[?&]tf=([0-9A-Z]+)/.exec(u)?.[1]
    asks.push(`${u.includes('bars-history') ? 'h' : ''}${k}${/[?&]to=/.test(u) ? '@' : ''}`)
    if (k === '1') return Promise.resolve(json({ ticker: 'BRR', tf: '1', bars: /[?&]to=/.test(u) ? minutes : present, newest_bar_is_forming: false }))
    return Promise.resolve(json({ ticker: 'BRR', tf: k, bars: days, newest_bar_is_forming: false }))
  }))
  M = await loadWithBarStore(true, async () => ({ StockChart: (await import('./StockChart')).default, pf: await import('../data/barStore/prefetch'), vw: await import('./chart/viewWindow'), store: (await import('../data/barStore')).getBarStore() }))
  installRecordingCanvas()
  const at = (date) => <>
    {tf && <M.StockChart sym="BRR" tf={tf} backgroundWarm={false} />}
    <M.StockChart sym="BRR" tf="1" backgroundWarm={false} forceExtendedHours={false} anchorDate={date} anchorWidth={date ? 200 : null} onAnchorRelease={() => {}} />
  </>
  const view = render(at(undatedFirst ? null : DATE))
  if (undatedFirst) {
    expect(await until(() => !!M.store.peek('BRR_1')?.restSeen && M.store.peek('BRR_1').bars.length === present.length, 20_000), 'the present minutes are held').toBe(true)
    await wait(300)
    act(() => { view.rerender(at(DATE)) })
  }
  const drawn = () => [...S.live.values()].filter((x) => x.kind === 'candle').map((x) => x.s.data())
  expect(await until(() => drawn().filter((d) => d.length > 0).length >= (tf ? 2 : 1), 20_000), 'the charts are up').toBe(true)
  if (tf) expect(await until(() => !!M.pf.settledRows('BRR', tf), 6000), `NON-VACUITY: the ${tf} rows are settled`).toBe(true)
  const own = () => M.pf.settledRows('BRR', '1', { showExtended: false, viewWindow: M.vw.viewWindowOfDate(DATE, '1'), pastWindow: true })
  const key = `BRR_1@to=${M.vw.viewWindowOfDate(DATE, '1').to}`
  const said = () => { const e = M.store.peek(key) || {}; return JSON.stringify({ status: e.status, rest: e.restSeen, full: e.needsFull, err: String(e.error), n: e.bars?.length, rev: e.pendingHistoryRev, hole: e.localHoleFrom, gap: e.liveGapFrom, filling: M.store.network?.filling?.(key) }) }
  expect(await until(() => !!own(), 6000), `NON-VACUITY: the 1m window is settled ${said()}`).toBe(true)
  await until(() => !!note(), 1500)
  // the bars drawn at the date are the ones they always were
  if (undatedFirst) expect(own().at(-1).t, 'NON-VACUITY: the window ends at the last bar before the date').toBe(minutes.at(-1).t)   // (cut to the view: fewer rows)
  else expect(drawn().map((d) => d.length), 'NON-VACUITY: the 1m chart draws its window').toContain(minutes.length)
}
beforeEach(() => { asks.length = 0; present = []; minutes = OLD; days = weekdays('2025-07-31', '2026-12-22') })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('a date between two companies of one symbol says so, its listing not final', () => {
  it('G1 a daily chart beside it: the note names the date and the last bar before it', async () => {
    await board('D')
    expect(note()?.textContent).toBe('No 1m bars at 9/11/2015: showing the last before it, 8/9/2007')
  }, 60_000)
  it('G2 a weekly chart beside it: the same note', async () => {
    days = weekdays('2025-08-01', '2026-12-18', 7)
    await board('W')
    expect(note()?.textContent).toBe('No 1m bars at 9/11/2015: showing the last before it, 8/9/2007')
  }, 60_000)
  it('G5 no other chart on the board: the days are asked, and the note comes', async () => {
    await board(null)
    expect(note()?.textContent).toBe('No 1m bars at 9/11/2015: showing the last before it, 8/9/2007')
    await wait(600)
    // (the store reads the newest days again once their history has joined: its own rule, network `_drain`)
    expect(asks.filter((k) => k === 'D').length, asks.join()).toBeLessThanOrEqual(2)
    expect(asks.filter((k) => k === 'hD').length, asks.join()).toBeLessThanOrEqual(1)
  }, 60_000)
  it('G8 the older window cut from the minutes already held: the days are asked, and the note comes', async () => {
    present = [...OLD, ...['2026-12-21', '2026-12-22'].flatMap(session)]
    await board(null, { undatedFirst: true })
    expect(M.store.network.windowSource?.(`BRR_1@to=${M.vw.viewWindowOfDate(DATE, '1').to}`), 'NON-VACUITY: from the rows held').toBe('held')
    expect(note()?.textContent).toBe('No 1m bars at 9/11/2015: showing the last before it, 8/9/2007')
  }, 60_000)
  it('G6 the same, and its own days run through the date: asked, and silent', async () => {
    days = weekdays('2014-01-02', '2026-12-22')
    await board(null)
    expect(asks, 'NON-VACUITY: the days were asked').toContain('D')
    expect(await until(() => !!M.pf.settledRows('BRR', 'D'), 6000), 'NON-VACUITY: and settled').toBe(true)
    await wait(300)
    expect(note()).toBeNull()
  }, 60_000)
  it('G7 bars at the date: no day is asked for a note nobody needs', async () => {
    minutes = ['2015-09-09', '2015-09-10'].flatMap(session)
    await board(null)
    expect(note()).toBeNull()
    expect(asks, asks.join()).not.toContain('D')
  }, 60_000)
  it('G3 silent: its own days run through the date', async () => {
    days = weekdays('2014-01-02', '2026-12-22')
    await board('D')
    expect(note()).toBeNull()
  }, 60_000)
  it('G4 silent: the rows end under 150 days before the date', async () => {
    minutes = ['2015-05-13', '2015-05-14'].flatMap(session)
    await board('D')
    expect(note()).toBeNull()
  }, 60_000)
})
