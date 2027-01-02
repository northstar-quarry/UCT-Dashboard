// ⛔ (2027-01-02, written by the second reader of #7218) IN A DATE REPLAY THE PREPARED CHART IS THE PICTURE THE FULL REDRAW WOULD HAVE DRAWN.
// The real StockChart on the real chart library as members run it. Every canvas call is recorded, so "the same" is the ink itself (candles, averages, price
// lines, marks, drawings, labels, axis), plus what each series holds, every text, the place of every label, and the frame.
//   REDRAWN   one chart, shown: the step bar moves, the member pans; then the press draws the next ticker on it
//   PREPARED  the hidden chart as a walk down the list leaves it: it showed another ticker, a press hid it, it was aimed at the next one, and it followed each
//             step with the mirror's frames. After the LAST step nothing waits: it is shown the first moment `flipDecision` says yes
// CONTROL: a prepared chart one candle behind is refused, and the comparison sees that candle.
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { render, cleanup, act, fireEvent } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'

const S = vi.hoisted(() => ({ chart: null, rec: null }))
vi.mock('lightweight-charts', async () => {
  const builds = await import('../testing/chartLibraryBuilds')
  builds.stubCanvasForChartLibrary()
  const num = (v) => (typeof v === 'number' ? Math.round(v * 10) / 10 : v)
  const PATH = new Set(['moveTo', 'lineTo', 'arc', 'rect', 'quadraticCurveTo', 'bezierCurveTo', 'arcTo', 'closePath', 'roundRect', 'ellipse'])
  const make = (canvas) => {
    let st = {}, path = []
    const stack = []
    const put = (x) => { (canvas.__ink ||= []).push(x); if (S.rec) S.rec.push(x) }
    return new Proxy({}, {
      get: (_t, k) => {
        if (k === 'canvas') return canvas
        if (typeof k === 'symbol') return undefined
        if (k in st) return st[k]
        if (k === 'measureText') return (s) => ({ width: String(s).length * 6, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 })
        if (k === 'createLinearGradient' || k === 'createRadialGradient' || k === 'createPattern') return () => ({ addColorStop() {} })
        if (k === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) })
        if (k === 'getLineDash') return () => []
        return (...a) => {
          const on = `${canvas.width}x${canvas.height}`
          if (k === 'save') stack.push({ ...st })
          else if (k === 'restore') { if (stack.length) st = stack.pop() }
          else if (k === 'beginPath') path = []
          else if (k === 'clearRect') canvas.__ink = []
          else if (PATH.has(k)) path.push(`${k[0]}${a.map(num).join(',')}`)
          else if (k === 'stroke') put(`${on} stroke ${st.strokeStyle} w${num(st.lineWidth)} ${path.join(' ')}`)
          else if (k === 'fill') put(`${on} fill ${st.fillStyle} ${path.join(' ')}`)
          else if (k === 'fillRect' || k === 'strokeRect') put(`${on} ${k} ${st.fillStyle} ${a.map(num).join(',')}`)
          else if (k === 'fillText' || k === 'strokeText') put(`${on} text "${a[0]}" ${st.fillStyle} ${a.slice(1).map(num).join(',')}`)
          return undefined
        }
      },
      set: (_t, k, v) => { st[k] = v; return true },
    })
  }
  const kept = new WeakMap()
  HTMLCanvasElement.prototype.getContext = function getContext() { let c = kept.get(this); if (!c) kept.set(this, c = make(this)); return c }
  const lib = (await builds.loadChartLibraryBuilds()).patched
  return { ...lib, createChart: (el, options) => { S.chart = lib.createChart(el, { ...(options || {}), autoSize: false, width: 900, height: 500 }); return S.chart } }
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

const clock = pinWallClock('2026-11-14T16:00:00Z')
const realRect = Element.prototype.getBoundingClientRect
Element.prototype.getBoundingClientRect = function () { return { x: 0, y: 0, left: 0, top: 0, right: 900, bottom: 500, width: 900, height: 500, toJSON() { return {} } } }
afterAll(() => { clock.restore(); Element.prototype.getBoundingClientRect = realRect })

const { default: StockChart } = await import('./StockChart')
const { BoardVisibilityContext, createBoardVisibility } = await import('./chart/boardVisibility')
const { LayerPaintContext } = await import('./chart/layerPaint')
const { flipDecision, viewParity, mirrorFrameFor, mirrorStillFits } = await import('./chart/doubleBuffer')
const { createReplaySeat } = await import('./chart/replaySeat')
const { mergeChartSettings } = await import('./chart/chartDefaults')

const OVERLAYS = [{ enabled: true, type: 'EMA', period: 9, color: '#f00' }, { enabled: true, type: 'SMA', period: 20, color: '#0f0' }, { enabled: true, type: 'SMA', period: 50, color: '#00f' }]
const CTL = Object.freeze({ active: true, playing: false, driving: false, speed: 1, step: () => {}, play: () => {}, setSpeed: () => {}, exit: () => {}, start: () => {} })
const noop = () => {}
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))

// ── the rows: each ticker its own prices (`k`) and its own first day ──
const DD = (() => { const out = [], x = new Date('2026-11-13T00:00:00Z'); while (out.length < 900) { const w = x.getUTCDay(); if (w && w !== 6) out.push(x.toISOString().slice(0, 10)); x.setUTCDate(x.getUTCDate() - 1) } return out.reverse() })()
const d = (i) => DD.at(i)   // (counted from the end)
const priced = (t, i, k) => { const c = 40 * k + Math.sin(i / 11) * 3 * k + Math.sin(i / 3) * k; return Object.freeze({ t, o: c - 0.2 * k, h: c + 0.5 * k, l: c - 0.6 * k, c, v: 1000 + ((i * 7919 * k) % 500) }) }
const memo = new Map()
const kept = (key, make) => { if (!memo.has(key)) memo.set(key, Object.freeze(make())); return memo.get(key) }
const daily = (k, from, skip = []) => () => kept(`D${k}|${from}|${skip}`, () => DD.slice(from).filter((t) => !skip.includes(t)).map((t) => priced(t, DD.indexOf(t), k)))
const SESSIONS = [2, 3, 4, 5, 6, 9, 10, 11, 12, 13]   // (of November 2026; `win`: the sessions a load day's window holds)
const minutes = (k) => (win) => kept(`5|${k}|${win}`, () => SESSIONS.slice(...win).flatMap((day) => Array.from({ length: 78 }, (_, i) => Date.UTC(2026, 10, day, 14, 30) / 1000 + i * 300)).map((t) => priced(t, (t - 1793600000) / 300, k)))

// ── what the member has on the chart ──
const INK = '#ff00ff'
const drew = (id, type, points) => ({ id, type, color: INK, lineWidth: 2, points })
/** A line in the view, one that ends after the day shown, one from before the view, a level, an anchored average price. */
const drawings = (k) => [
  drew('a', 'trendline', [{ time: d(-95), price: 38 * k }, { time: d(-72), price: 42 * k }]), drew('b', 'trendline', [{ time: d(-80), price: 41 * k }, { time: d(-35), price: 39 * k }]),
  drew('c', 'trendline', [{ time: d(-400), price: 36 * k }, { time: d(-66), price: 43 * k }]), drew('d', 'horizontal', [{ time: d(-70), price: 40.5 * k }]), drew('e', 'avwap', [{ time: d(-90), price: 40 * k }]),
]
/** (the last report is after the day shown) */
const events = (b) => ({ earnings: [{ date: d(-61 - b), beat: true }, { date: d(-85 - b), beat: false }, { date: d(-30), beat: true }], splits: [{ date: d(-75 - b), ratio: '4:1' }], dividends: [{ date: d(-68 - b), amount: 0.25 }] })
const plain = mergeChartSettings({})
const marked = mergeChartSettings({ markers: { earnings: true, splits: true, dividends: true }, nextEarningsMarker: true })
const wideGap = mergeChartSettings({ scaleTime: { rightMargin: 14 } })
const sessions = mergeChartSettings({ sessionBreaks: true, preMarketLevels: true, showMaLabels: true })

const D0 = { load: d(-60), shown: d(-60) }
const CASES = [
  { name: 'daily: nine candles back at once, thirty on; the member\'s drawings', tf: 'D', cs: plain, drawings, B: daily(3, 50), start: D0, ops: [{ shown: d(-69) }, { shown: d(-39) }], seen: /#ff00ff/i },
  { name: 'daily: panned into the past, then steps', tf: 'D', cs: plain, B: daily(3, 50), start: D0, ops: [{ pan: 30 }, { shown: d(-59) }, { shown: d(-58) }] },
  { name: 'daily: a right margin of the member\'s', tf: 'D', cs: wideGap, B: daily(3, 50), start: D0, ops: [{ shown: d(-55) }, { shown: d(-40) }] },
  { name: 'daily: a ticker without a candle on the day shown; earnings, splits, dividends', tf: 'D', cs: marked, B: daily(3, 50, [d(-58), d(-57)]), start: D0, ops: [{ shown: d(-59) }, { shown: d(-58) }, { shown: d(-57) }], seen: /text "E"/ },
  { name: '5 minutes: the window loaded moves a session ahead under the candle shown', tf: '5', cs: sessions, B: minutes(3), start: { load: '2026-11-11', shown: '2026-11-11', win: [0, 8] },
    ops: [{ load: '2026-11-12', win: [1, 9] }, { shown: '2026-11-12T10:00' }, { load: '2026-11-13', win: [2, 10] }, { shown: '2026-11-12T10:05' }] },
]

// ── one chart of the widget ──
let api = null
function layerOf(c, sym) {
  cleanup(); localStorage.clear(); api = null
  localStorage.setItem('uct.intradayLoadAnchor.enabled', '1')
  for (const v of ['v1', 'v2']) localStorage.setItem(`uct.charts.viewLockHeal.${v}`, '{}')
  if (c.drawings) localStorage.setItem('uct-chart-drawings', JSON.stringify({ AAA: c.drawings(1), BBB: c.drawings(3) }))
  const vis = createBoardVisibility({ layer: true, current: true }), seat = createReplaySeat(), reports = []
  const report = (r) => reports.push(r), onApi = (a) => { if (a) api = a }
  let st = c.start, name = sym, front = true
  const rows = (s) => (s === 'BBB' ? c.B : c.tf === 'D' ? daily(s === 'AAA' ? 1 : 2, s === 'AAA' ? 0 : 20) : minutes(s === 'AAA' ? 1 : 2))(st.win)
  const el = () => (
    <LayerPaintContext.Provider value={report}>
      <BoardVisibilityContext.Provider value={vis}>
        <StockChart sym={name} tf={c.tf} chartId="replay-picture" barsOverride={rows(name)} overlays={OVERLAYS} settingsOverride={c.cs} onSettingsPersist={noop} viewLockKey="uct.charts.viewLock.replay-picture"
          backgroundWarm={false} forceExtendedHours={false} keepPresentOnSymbolChange carryDragPlacement showDrawingTools liveUpdates={false} replayCutoff={st.load} replayViewCutoff={st.shown}
          replayControls={front ? CTL : null} replaySeat={seat} onDateNavApi={onApi} />
      </BoardVisibilityContext.Provider>
    </LayerPaintContext.Provider>
  )
  const view = render(el()), again = () => act(() => { view.rerender(el()) })
  return {
    view, meta: () => api.getDateMeta(),
    to: (op) => { st = { ...st, ...op }; again() },
    aim: (s) => { name = s; again() },
    swap: (shown) => { front = shown; again(); act(() => { vis.flip(shown ? 'visible' : 'hidden') }) },
    /** What useDoubleBuffer's mirror writes in its next quiet task. */
    mirror: (to) => { const f = mirrorFrameFor(to, api.getDateMeta(), { tf: c.tf }); if (f && mirrorStillFits(f, to)) act(() => { api.restoreView(f) }) },
    /** What a press to BBB is told, the front at `to`, the step bar at `shown`. */
    ask: (to, shown = st.shown) => {
      const r = reports.at(-1)
      return flipDecision({ sym: 'BBB', tf: r.tf, ext: r.ext, settings: r.settings, cutoff: st.load, shown, anchor: null, need: 0, seen: null }, r, () => rows('BBB'), () => viewParity(to, api.getDateMeta(), { tf: c.tf }))
    },
  }
}
/** The member's own hand on the chart shown: the library has moved its view, and the chart takes note of it. */
async function pan(view, by) {
  const ts = S.chart.timeScale(), r = ts.getVisibleLogicalRange()
  act(() => { ts.setVisibleLogicalRange({ from: r.from - by, to: r.to - by }) })
  await wait(40)
  act(() => { fireEvent.wheel(view.container.querySelector('[data-guide="chart.plot"]')) })
}

// ── the picture ──
const fine = (_k, v) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v)
const held = () => S.chart.panes().flatMap((p, i) => p.getSeries().map((s) => {
  const rows = s.data(), o = s.options(), last = rows.findLast((x) => x.value !== undefined || x.open !== undefined)
  return JSON.stringify([i, s.seriesType(), rows.length, last ?? null, o.color, o.visible, o.title, o.lastValueVisible, o.priceLineVisible, (s.priceLines?.() || []).map((l) => [l.options().price, l.options().title, l.options().axisLabelVisible])], fine)
}))
async function shot({ container }) {
  S.rec = []
  act(() => { S.chart.applyOptions({}) })
  await wait(80)
  const ink = [...S.rec]
  S.rec = null
  const all = [...container.querySelectorAll('*')].filter((e) => !['CANVAS', 'STYLE', 'SCRIPT'].includes(e.tagName)), { frame } = api.getDateMeta()
  // (the drawings' own canvas is drawn when it has to be: its last picture. The countdown to a candle's close runs with the test's own clock)
  for (const c of container.querySelectorAll('canvas')) if (!c.closest('.tv-lightweight-charts')) ink.push(...(c.__ink || []))
  return {
    ink, held: held(), frame: [`${frame.fromRight.toFixed(1)} ${frame.toRight.toFixed(1)}`],
    text: all.filter((e) => !e.childElementCount).map((e) => e.textContent.trim()).filter((x) => x && !/^\d\d:\d\d(:\d\d)?$/.test(x)),
    placed: all.filter((e) => e.style?.left || e.style?.top || e.style?.bottom || e.style?.transform).map((e) => `${e.tagName} ${e.style.left}|${e.style.top}|${e.style.bottom}|${e.style.transform}`),
  }
}
/** What two pictures do not share, by kind (empty: the same picture). */
function apart(a, b) {
  const only = (x, y) => { const Y = new Set(y); return [...new Set(x)].filter((v) => !Y.has(v)).slice(0, 5) }
  return Object.fromEntries(Object.keys(a).map((k) => [k, { redrawn: only(a[k], b[k]), prepared: only(b[k], a[k]) }]).filter(([, v]) => v.redrawn.length || v.prepared.length))
}

async function redrawn(c) {
  const l = layerOf(c, 'AAA')
  await wait(400)
  const fronts = [l.meta()]
  for (const op of c.ops) { if (op.pan) await pan(l.view, op.pan); else l.to(op); await wait(200); fronts.push(l.meta()) }
  l.aim('BBB')
  await wait(400)
  let picture = await shot(l.view)
  for (let k = 0; k < 10; k++) { const next = await shot(l.view), still = !Object.keys(apart(picture, next)).length; picture = next; if (still) break }
  return { fronts, picture }
}
/** The hidden chart, every step but the last followed. */
async function prepared(c, fronts) {
  const l = layerOf(c, 'CCC')
  await wait(400)
  l.swap(false)
  l.aim('BBB')
  await wait(400)
  l.mirror(fronts[0])
  for (let k = 0; k < c.ops.length - 1; k++) { if (!c.ops[k].pan) l.to(c.ops[k]); await wait(200); l.mirror(fronts[k + 1]); await wait(40) }
  return l
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const r = { ok: true, status: 200, headers: { get: () => null }, json: async () => (/chart\/markers\//.test(String(url)) ? events(/BBB/.test(String(url)) ? 1 : 0) : {}), clone: () => r }
    return Promise.resolve(r)
  }))
})

describe('a ticker press in a date replay: the prepared chart is the picture of the full redraw (real chart, real library)', () => {
  it.each(CASES.map((c) => [c.name, c]))('%s', async (_, c) => {
    const { fronts, picture } = await redrawn(c)
    expect(picture.ink.filter((x) => x.includes('fillRect')).length, 'NON-VACUITY: candles are drawn').toBeGreaterThan(50)
    if (c.seen) expect(picture.ink.some((x) => c.seen.test(x)), `NON-VACUITY: ${c.seen} is drawn`).toBe(true)
    const l = await prepared(c, fronts), said = []
    l.to(c.ops.at(-1))
    for (let k = 0; k < 1500; k++) {
      const { flip, why } = l.ask(fronts.at(-1)), news = said.at(-1) !== why
      if (news) said.push(why)
      if (flip) break
      if (news && why.startsWith('view')) l.mirror(fronts.at(-1)); else await wait(2)
    }
    expect(said.at(-1), said.join(' > ')).toBe('flip')
    l.swap(true)
    expect(apart(picture, await shot(l.view))).toEqual({})
  }, 30000)

  it('CONTROL a prepared chart one candle behind: refused, and the comparison sees the candle', async () => {
    const c = CASES[0], { fronts, picture } = await redrawn(c), l = await prepared(c, fronts)
    l.to({ shown: d(-40) })
    await wait(300)
    l.mirror(fronts.at(-1))
    expect(l.ask(fronts.at(-1), d(-39))).toEqual({ flip: false, why: 'cutoff' })
    l.swap(true)
    expect(Object.keys(apart(picture, await shot(l.view)))).toEqual(expect.arrayContaining(['ink', 'held']))
  }, 30000)
})
