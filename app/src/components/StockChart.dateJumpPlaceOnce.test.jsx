// ⚡ A DATE JUMP THAT BRINGS NEW ROWS IS PLACED ONCE: THE SAME PICTURE, ONE DATA PASS (2026-12-24).
//
// The REAL StockChart on the REAL (patched) library (testing/stockChartLibraryTrace.js), a 250-bar 15m view, the date
// box's anchor moved through a list of dates: a first jump (its window read), back to the present, the same date again
// (the window held: the Enter's own commit brings the rows), date to date (read), a date nearby (its own read), and the
// same date at another span (no rows brought). Run twice: placed once (StockChart's anchor effect leaves a frame on rows a pass is about to hand to that
// pass, and the pass decides the window at an anchor that arrives on it) and with it switched off
// (`uct.dateJumpPlaceOnce.off`: the effect re-placed the outgoing rows' window and the pass re-placed or extended it).
// Per step:
//   1. the chart draws the same picture: every canvas call of a full redraw, the visible time range, and the rows of every
//      series the view shows, as the library holds them;
//   2. on the jumps that bring rows, the candles are handed rows ONCE (one data pass: a re-place or an extension of the
//      window re-sets every series), and no step hands the library more rows than before; switched off, the first and
//      the held jump hand the candles twice (the rail can tell the two apart);
//   3. on a step that brings no rows, the anchor effect frames as before: the same calls either way.
// Twice over: the date's rows a different count from the present's, and the same count (the pass frames in another arm).
import { useState } from 'react'
import { describe, it, expect, vi, afterAll } from 'vitest'
import { act, render, cleanup } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { installRecordingCanvas } from '../testing/stockChartLibraryTrace'
import { etUnix } from '../data/barStore/__fixtures__/seededSeries'

const S = vi.hoisted(() => ({ calls: [], n: 0, ids: new Map(), live: new Map(), chart: null }))
vi.mock('lightweight-charts', async () => (await import('../testing/stockChartLibraryTrace')).recordingLibrary(S))
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
vi.mock('../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

const clock = pinWallClock('2026-11-14T16:00:00Z')   // a Saturday: nothing forms
afterAll(() => clock.restore())
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const WIDTH = 250   // bars across: a narrow view (three screens of window)

/** `n` weekday RTH 15m rows ending on `last` (YYYY-MM-DD) */
function rth15(n, last) {
  const days = []
  for (let ms = Date.parse(`${last}T00:00:00Z`); days.length * 26 < n + 26; ms -= 86_400_000) {
    const wd = new Date(ms).getUTCDay()
    if (wd !== 0 && wd !== 6) days.push(new Date(ms).toISOString().slice(0, 10))
  }
  days.reverse()
  const out = []
  for (const d of days) for (let m = 570; m < 960; m += 15) {
    const t = etUnix(d, m)
    const k = t / 900
    const c = 50 + Math.sin(k / 37) * 8 + Math.cos(k / 5.3) * 1.2 + (k % 1000) * 0.001
    out.push({ t, o: c - 0.2, h: c + 0.6, l: c - 0.7, c, v: 1000 + ((k * 7919) % 90000) })
  }
  return out.slice(-n)
}
const PRESENT = rth15(9000, '2026-11-13')
// [date or null (the present), whether the step's rows are brought by the jump, bars across]
const STEPS = [['2019-03-14', true], [null, false], ['2019-03-14', true], ['2017-05-02', true], ['2017-04-20', true], ['2021-08-09', true], ['2021-08-09', false, 320]]

/** What the view shows: the visible time range, and every live series' rows inside it (as the library holds them). */
function shown() {
  const ts = S.chart.timeScale()
  const r = ts.getVisibleRange()
  const out = { range: r }
  for (const [id, e] of [...S.live.entries()].sort((a, b) => a[0] - b[0])) {
    out[id] = r ? e.s.data().filter((d) => typeof d.time === 'number' && d.time >= r.from && d.time <= r.to) : null
  }
  return JSON.stringify(out)
}

async function run(off, sameCount) {
  S.calls = []
  S.n = 0
  S.ids = new Map()
  S.live = new Map()
  S.chart = null
  localStorage.clear()
  if (off) localStorage.setItem('uct.dateJumpPlaceOnce.off', '1')
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    const json = (body) => ({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body })
    const m = /\/api\/bars\/([A-Z]+)\?tf=(\d+)/.exec(u)
    if (m && m[2] === '15') {
      const to = /[?&]to=([^&]+)/.exec(u)?.[1]
      const n = Number(/[?&]bars=(\d+)/.exec(u)?.[1] || 0)
      return Promise.resolve(json({ ticker: m[1], tf: '15', bars: to ? rth15(sameCount ? PRESENT.length : (n || 8000), to) : PRESENT, newest_bar_is_forming: false }))
    }
    return Promise.resolve(json({}))
  }))
  const M = await loadWithBarStore(true, async () => ({ StockChart: (await import('./StockChart')).default }))
  const rec = installRecordingCanvas()
  let setA = null
  const Host = () => {
    const [a, sa] = useState(null)
    setA = sa
    return (
      <M.StockChart sym="SYN" tf="15" backgroundWarm={false} showRangeSelector forceExtendedHours={false}
        hideAnchorMarker={a ? true : undefined}
        anchorDate={a?.date ?? null} anchorWidth={a?.width ?? null} onAnchorRelease={a ? () => sa(null) : undefined} />
    )
  }
  render(<Host />)
  const candle = () => [...S.live.values()].find((x) => x.kind === 'candle')
  const t0 = Date.now()
  while (!(candle()?.s.data().length > 0)) { if (Date.now() - t0 > 30000) throw new Error('the chart never painted'); await wait(30) }
  await wait(1500)
  const out = { pics: [], candle: [], rows: [], handed: [], calls: [], most: [], held: [] }
  for (const [date, , width] of STEPS) {
    const mark = S.calls.length
    const held = () => { const d = candle()?.s.data() || []; return `${d.length}:${d[0]?.time}` }
    const rows = held()
    await act(async () => { setA(date ? { date, width: width || WIDTH } : null) })
    await wait(2500)
    // the step's setData calls: how often the candles were handed rows, how many rows went to the library in all
    const sets = S.calls.slice(mark).filter((c) => c.m === 'setData')
    const cid = [...S.live.entries()].find(([, x]) => x.kind === 'candle')?.[0]
    out.candle.push(sets.filter((c) => c.id === cid && c.rows.length > 0).length)
    out.handed.push(sets.reduce((k, c) => k + c.rows.length, 0))
    out.calls.push(sets.map((c) => `${c.id}:${c.rows.length}`).join(' '))
    // the most often any series with values was handed rows (the future axis, whitespace only, is handed back after the pass)
    const per = new Map()
    for (const c of sets) if (c.rows.length > 0 && c.rows.some((r) => r[1] !== 'w')) per.set(c.id, (per.get(c.id) || 0) + 1)
    out.most.push(Math.max(0, ...per.values()))
    out.held.push(held())
    out.rows.push(held() !== rows)
    out.pics.push({ date, shown: shown(), drawing: rec.drawingOf(S.chart) })
  }
  cleanup()
  return out
}

for (const sameCount of [false, true]) {
  describe(`a date jump that brings new rows is placed once${sameCount ? ' (the date rows the same count as the present)' : ''}`, () => {
    it('the same picture after every step; the candles handed rows once on the jumps that bring rows', async () => {
      const off = await run(true, sameCount)
      const on = await run(false, sameCount)
      expect(on.pics.length).toBe(STEPS.length)
      for (let i = 0; i < STEPS.length; i++) {
        const what = `${i}: ${STEPS[i][0] || 'present'}`
        expect(on.pics[i].shown, what).toBe(off.pics[i].shown)
        expect(on.pics[i].drawing.length, what).toBeGreaterThan(100)
        expect(on.pics[i].drawing.join('\n') === off.pics[i].drawing.join('\n'), what).toBe(true)
      }
      // the steps moved the chart (identical pictures of an unmoved chart prove nothing): a picture per frame at least (the
      // same date twice can differ by the future axis: a first jump's line is lost both ways when the window is not moved)
      expect(new Set(off.pics.map((p) => p.shown)).size).toBeGreaterThanOrEqual(new Set(STEPS.map(([d, , w]) => `${d}|${w}`)).size)
      const counts = JSON.stringify({ on: on.candle, off: off.candle, onRows: on.handed, offRows: off.handed })
      STEPS.forEach(([date, brings], i) => {
        const what = `${i}: ${date || 'present'} ${counts}`
        expect(on.rows[i], `${what}: the step brings rows`).toBe(brings || date === null)
        expect(on.handed[i], what).toBeLessThanOrEqual(off.handed[i])
        if (brings) {
          expect(on.candle[i], what).toBe(1)
          expect(on.most[i], `${what} ${on.calls[i]}`).toBe(1)
        }
        else expect(on.calls[i], what).toBe(off.calls[i])
      })
      // the held jump (the same date, the same span) holds the window the first jump to that date placed: decided at the
      // anchor by the pass, never cut by the present's window and then moved
      expect(on.held[2], JSON.stringify(on.held)).toBe(on.held[0])
      // switched off, the first and the held jump re-set the candles twice when the date's rows are not the present's count
      // (the old window, re-placed or extended around the new rows' indices, then the pass): what the rail rules out
      if (!sameCount) expect([off.candle[0], off.candle[2]], counts).toEqual([2, 2])
    }, 240_000)
  })
}
