// app/src/components/StockChart.dateLoading.test.jsx
//
// ⭐ (2026-12-28, the PC scorecard: SNGX 1m at 6/28/2013) A DATE JUMP WHOSE BARS ARE STILL COMING SAYS SO IN THE PRESS. The chart it leaves
// stays on screen while the window is read (the date hold), and nothing showed that the press was heard until the loading
// cover, 1.2 s later. The REAL StockChart on the REAL bar store.
//   L1 the server answers `warming`: the note in the press's own commit, over the chart it leaves; then the loading cover instead of
//      it; then the server's word ("no bars at this date"), and no note (red before: no note)
//   L2 the window's rows are in hand: the date is drawn, and no note was ever there
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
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

const clock = pinWallClock('2026-11-14T16:00:00Z')   // a Saturday: nothing forms
afterAll(() => clock.restore())
const DATE = '2013-06-28'
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const until = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await wait(20) } return false }
const session = (iso) => Array.from({ length: 390 }, (_, i) => ({ t: etUnix(iso, 570 + i), o: 10, h: 10.5, l: 9.5, c: 10 + (i % 5) * 0.1, v: 1000 + i }))
const TODAY = ['2026-11-11', '2026-11-12', '2026-11-13'].flatMap(session)
const THEN = ['2013-06-25', '2013-06-26', '2013-06-27', '2013-06-28'].flatMap(session)
const note = () => document.querySelector('[data-view-date-loading]')
const drawn = () => [...S.live.values()].filter((x) => x.kind === 'candle' && x.chart === S.chart).at(-1)?.s.data() || []
let M, windowAnswer

async function chart() {
  Object.assign(S, { calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] })
  localStorage.clear()
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const reply = (status, b, head = {}) => { const r = { ok: status < 400, status, headers: { get: (h) => head[h] ?? null }, json: async () => b }; r.clone = () => r; return r }
    const u = String(url)
    if (!/\/api\/bars\/SNGX\?tf=1(&|$)/.test(u)) return reply(200, {})
    if (!/[?&]to=/.test(u)) return reply(200, { ticker: 'SNGX', tf: '1', bars: TODAY, newest_bar_is_forming: false })
    await new Promise((r) => setTimeout(r, 60))
    return windowAnswer(reply)
  }))
  M = await loadWithBarStore(true, async () => ({ StockChart: (await import('./StockChart')).default, store: (await import('../data/barStore')).getBarStore(), vw: await import('./chart/viewWindow') }))
  installRecordingCanvas()
  const el = (more = {}) => <M.StockChart sym="SNGX" tf="1" backgroundWarm={false} forceExtendedHours={false} {...more} />
  const view = render(el())
  expect(await until(() => drawn().length > 0, 20_000), 'the chart is up').toBe(true)
  await wait(400)
  expect(note()).toBeNull()
  return { go: () => act(async () => { view.rerender(el({ anchorDate: DATE, anchorWidth: 200, onAnchorRelease: () => {} })) }) }
}
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('a date whose bars are still coming', () => {
  it('L1 says so in the press, over the chart it leaves; then the loading cover; then the answer', async () => {
    let settled = false
    windowAnswer = (reply) => (settled ? reply(200, { ticker: 'SNGX', tf: '1', bars: [], no_data: true, reason: 'no_intraday_history' })
      : reply(503, { ticker: 'SNGX', tf: '1', bars: [], error: 'warming' }, { 'Retry-After': '3' }))
    const c = await chart()
    const before = drawn().length
    await c.go()
    expect(note()?.textContent, 'nothing said that the press was heard').toBe('Loading 1m history to 6/28/2013…')
    expect(note().getAttribute('role')).toBe('status')
    expect(drawn().length, 'the chart it leaves stays').toBe(before)
    await wait(500)
    expect(note(), 'still coming').not.toBeNull()
    expect(await until(() => document.body.textContent.includes('Loading SNGX'), 3000), 'the loading cover').toBe(true)
    expect(note(), 'one of the two, never both').toBeNull()
    settled = true
    expect(await until(() => /No 1m bars for SNGX at this date/.test(document.body.textContent), 8000), 'the answer').toBe(true)
    expect(note()).toBeNull()
  }, 60_000)

  it('L2 the rows are in hand: the date is drawn and no note was ever there', async () => {
    windowAnswer = (reply) => reply(200, { ticker: 'SNGX', tf: '1', bars: THEN, tail_status: 'verified' })
    const c = await chart()
    const key = `SNGX_1@to=${M.vw.viewWindowOfDate(DATE, '1').to}`
    await act(async () => { await M.store.ensure(key, { depth: 1000 }) })
    expect(M.store.peek(key)?.bars?.length, 'NON-VACUITY: in hand').toBe(THEN.length)
    let seen = 0
    const look = new MutationObserver(() => { if (note()) seen += 1 })
    look.observe(document.body, { childList: true, subtree: true })
    await c.go()
    expect(await until(() => drawn().length === THEN.length, 3000), 'the date is drawn').toBe(true)
    await wait(300)
    look.disconnect()
    expect(seen).toBe(0)
  }, 60_000)
})
