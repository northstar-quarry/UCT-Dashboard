// ⚡ A DATE JUMP EMPTIES EVERY SERIES FIRST: THE SAME PICTURE, NEVER AN EMPTY SERIES ON SCREEN (2026-12-24).
//
// The REAL StockChart on the REAL (patched) library (testing/stockChartLibraryTrace.js), a wide 15m view, the date box's
// anchor moved through a list of dates: a first jump (its window read), back to the present, the same date again (the
// window held: the Enter's own commit does the work), then date to date. Run twice: with the date jump's clear
// (StockChart `_clearFirst`, chart/windowedChart.js clearForJump) and with it switched off (`uct.dateJumpClear.off`, the
// series-by-series re-set every jump made before). Per step:
//   1. what the library holds and shows is identical: the visible logical range and time range, every series' rows as the
//      library holds them, every price scale's range (libraryState), and every canvas call of a full redraw;
//   2. the clear really ran on the jumps it is for (every series handed no rows, then its rows, in one task) and never
//      with the switch off;
//   3. no frame the library paints ever finds a series empty (by series id) that the series-by-series run did not also
//      find empty, and a linked grid is never sent the range of a half-emptied axis;
//   4. on a hidden double-buffer layer, whose full pass is split across tasks (the averages land in later tasks), the clear
//      never runs: they would be empty in between.
import { useState } from 'react'
import { describe, it, expect, vi, afterAll } from 'vitest'
import { act, render, cleanup } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { installRecordingCanvas, libraryState } from '../testing/stockChartLibraryTrace'
import { etUnix } from '../data/barStore/__fixtures__/seededSeries'

const S = vi.hoisted(() => ({ calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, cleared: 0, ctl: null, sends: [] }))
vi.mock('lightweight-charts', async () => (await import('../testing/stockChartLibraryTrace')).recordingLibrary(S))
// every clear the chart asks of its render window, counted when it emptied anything
vi.mock('./chart/windowedChart', async (orig) => {
  const real = await orig()
  return {
    ...real,
    createWindowedChart: (chart, o) => {
      const f = real.createWindowedChart(chart, o)
      const ctl = f.window
      S.ctl = ctl
      const clear = ctl.clearForJump
      ctl.clearForJump = () => { const r = clear(); if (r) S.cleared += 1; return r }
      return f
    },
  }
})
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
const WIDTH = 2400   // bars across: a wide view (chart/windowedChart.js RENDER_WINDOW_WIDE_SPAN)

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
// [date or null (the present), whether the jump is one the clear is for]
const STEPS = [['2019-03-14', true], [null, false], ['2019-03-14', true], ['2017-05-02', true], ['2017-06-01', false], ['2021-08-09', true]]

/** The first place two JSON values differ (a path and both values, short), or null. */
function firstDiff(a, b, path = '') {
  if (a === b) return null
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return `${path}: ${JSON.stringify(a)?.slice(0, 120)} vs ${JSON.stringify(b)?.slice(0, 120)}`
  if (Array.isArray(a) && Array.isArray(b) && a.length !== b.length) return `${path}.length: ${a.length} vs ${b.length}`
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const d = firstDiff(a[k], b[k], `${path}.${k}`)
    if (d) return d
  }
  return null
}

async function run(off, hidden = false) {
  S.calls = []
  S.n = 0
  S.ids = new Map()
  S.live = new Map()
  S.chart = null
  S.cleared = 0
  S.ctl = null
  S.sends = []
  localStorage.clear()
  if (off) localStorage.setItem('uct.dateJumpClear.off', '1')
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    const json = (body) => ({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body })
    const m = /\/api\/bars\/([A-Z]+)\?tf=(\d+)/.exec(u)
    if (m && m[2] === '15') {
      const to = /[?&]to=([^&]+)/.exec(u)?.[1]
      const n = Number(/[?&]bars=(\d+)/.exec(u)?.[1] || 0)
      return Promise.resolve(json({ ticker: m[1], tf: '15', bars: to ? rth15(n || 8000, to) : PRESENT, newest_bar_is_forming: false }))
    }
    return Promise.resolve(json({}))
  }))
  // every frame the library paints: which series it finds holding no row
  const frames = []
  const raf = window.requestAnimationFrame
  window.requestAnimationFrame = (cb) => raf.call(window, (ts) => {
    frames.push([...S.live.entries()].filter(([, e]) => e.s.data().length === 0).map(([id]) => id).sort((x, y) => x - y).join(','))
    return cb(ts)
  })
  try {
    const M = await loadWithBarStore(true, async () => ({
      StockChart: (await import('./StockChart')).default,
      vis: await import('./chart/boardVisibility'),
    }))
    // a hidden double-buffer layer: its full passes are split across tasks (StockChart `_split`)
    const vis = M.vis.createBoardVisibility({ layer: true })
    if (hidden) vis.state = 'hidden'
    const rec = installRecordingCanvas()
    let setA = null
    const Host = () => {
      const [a, sa] = useState(null)
      setA = sa
      return (
        <M.vis.BoardVisibilityContext.Provider value={vis}>
          <M.StockChart sym="SYN" tf="15" backgroundWarm={false} showRangeSelector forceExtendedHours={false}
            hideAnchorMarker={a ? true : undefined}
            subscribeTimeRange={() => () => {}} onTimeRangeChange={() => { S.sends.push(!!S.ctl?.clearing?.()) }}
            anchorDate={a?.date ?? null} anchorWidth={a?.width ?? null} onAnchorRelease={a ? () => sa(null) : undefined} />
        </M.vis.BoardVisibilityContext.Provider>
      )
    }
    render(<Host />)
    const candle = () => [...S.live.values()].find((x) => x.kind === 'candle')
    const t0 = Date.now()
    while (!(candle()?.s.data().length > 0)) { if (Date.now() - t0 > 30000) throw new Error('the chart never painted'); await wait(30) }
    await wait(1500)
    const out = { pics: [], clears: [], asked: [], frames, sends: S.sends }
    for (const [date] of STEPS) {
      const mark = S.calls.length
      const asked = S.cleared
      await act(async () => { setA(date ? { date, width: WIDTH } : null) })
      await wait(2500)
      // the clear: the series handed no rows during the step (a first jump's rows land after their read, a held one's in
      // the step's own commit)
      out.clears.push(new Set(S.calls.slice(mark).filter((c) => c.m === 'setData' && c.rows.length === 0).map((c) => c.id)).size)
      out.asked.push(S.cleared - asked)
      out.pics.push({ date, state: libraryState(S), drawing: rec.drawingOf(S.chart) })
    }
    cleanup()
    return out
  } finally { window.requestAnimationFrame = raf }
}

describe('a date jump empties every series first, and the chart shows exactly what the series-by-series jump shows', () => {
  it('the same library state and drawing after every step; the clear runs on the jumps it is for; no series painted empty', async () => {
    const off = await run(true)
    const on = await run(false)
    expect(on.pics.length).toBe(STEPS.length)
    for (let i = 0; i < STEPS.length; i++) {
      const what = `${i}: ${STEPS[i][0] || 'present'}`
      expect(firstDiff(JSON.parse(on.pics[i].state), JSON.parse(off.pics[i].state)), what).toBe(null)
      expect(on.pics[i].state, what).toBe(off.pics[i].state)
      expect(on.pics[i].drawing.length, what).toBeGreaterThan(100)
      expect(on.pics[i].drawing.join('\n') === off.pics[i].drawing.join('\n'), what).toBe(true)
    }
    // the steps moved the chart (identical pictures of an unmoved chart prove nothing)
    expect(new Set(off.pics.map((p) => p.state)).size).toBe(STEPS.length)
    // the clear ran on every jump it is for, emptying every series the chart holds (candles, volume, the averages, the
    // future axis), and on no other step
    const live = [...S.live.values()].length
    STEPS.forEach(([date, clears], i) => {
      if (clears) expect(on.clears[i], `${i}: ${date}`).toBeGreaterThanOrEqual(Math.max(3, live - 1))
      else expect(on.clears[i], `${i}: ${date || 'present'}`).toBe(0)
      expect(on.asked[i], `${i}: ${date || 'present'}`).toBe(clears ? 1 : 0)
    })
    expect(off.asked.every((n) => n === 0)).toBe(true)
    // (switched off, a first jump hands ONE series no rows: the future-axis line, written by its own effect before the pass
    // places the new window, is cut away by the old one; the same happens with the clear: what it holds is compared above)
    expect(off.clears.every((n) => n <= 1), JSON.stringify({ on: on.clears, off: off.clears })).toBe(true)
    // a linked grid is never sent a range while the clear is emptying the series (review of #6418, F3); it is sent ranges
    expect(on.sends.length).toBeGreaterThan(0)
    expect(on.sends.filter(Boolean).length, 'ranges sent mid-clear').toBe(0)
    // no frame found a series empty (by series id) that the series-by-series run never found empty
    expect(on.frames.length).toBeGreaterThan(10)
    const seen = new Set(off.frames)
    for (const f of on.frames) expect(seen.has(f), `a frame painted with [${f}] empty`).toBe(true)
  }, 240_000)

  it('a hidden layer (its full pass split across tasks) never clears: the averages would be empty between its tasks', async () => {
    // (what a hidden layer shows is compared nowhere here: its split tasks interleave with timers, so two runs of it do
    // not end on the same frame even with nothing changed. The rail is that the clear is never asked of it.)
    const on = await run(false, true)
    expect(on.pics.length).toBe(STEPS.length)
    expect(on.asked, 'the clear is never asked on a split pass').toEqual(STEPS.map(() => 0))
  }, 240_000)
})
