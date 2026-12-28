// ⚡ (2026-12-26, R4; review of #6571 F1/F4) A CHART AT A DATE ASKS ITS WINDOW BY THE DRAWN ROWS ITS VIEW NEEDS, raised by
// its studies' lookback (`_windowLookback`: historyLookbackOf through windowLookback trimLookback), and a window that already holds them
// stands for the read (`_subDepth`): the subscription keeps the view's own depth, never the held rows' shallower one
// (whose read would then land fewer drawn rows than the view draws).
//   W1 held rows that hold the view's drawn rows (a trimmed landing): the subscription's depth is the view's own read
//   W2 CONTROL held rows short of them: never more than they hold (as before)
//   W3 the drawn rows asked: the view's, raised past the 400 rows by a study that reads further, NO_TRIM unnamed
// (review of #6571 R2-1) a study added to a dated chart whose window landed trimmed:
//   H1 the landing's whole answer kept: it lands in a layout effect (before the frame is painted), and the hold ends
//   H2 not kept: the chart holds its studies, asks the read once the lookback is quiet (a dragged period asks once), and
//      the hold ends when the rows land; a lookback that falls asks nothing and never subscribes the key again
//   H3 heldStudies, and StockChart's wiring of it
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useBarSnapshotBars, STUDY_REREAD_QUIET_MS } from './useBarSnapshotBars'
import { heldStudies } from './studyHold'
import { getBarStore, _resetBarStoreForTests } from '../../data/barStore/index'
import { memClear } from '../../utils/barsMemCache'
import { windowReadRows, windowDrawnRows } from '../../data/barStore/coverRows'
import { NO_TRIM } from '../../data/barStore/windowLookback'
import { ERROR_RETRY_MS, ERROR_RETRY_MAX_MS } from '../../data/barStore/network'
import { rowsLeftOfDate } from './paintLog'
import { etMidnightEpoch } from '../../data/historyLake/adjust'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'

beforeEach(() => {
  _resetBarStoreForTests()
  memClear()
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
})

function params(over = {}) {
  const ref = (v = null) => ({ current: v })
  return {
    sym: 'CUTX', resolvedTf: '5', _barsTf: '5', _econId: null, showExtended: false, isIntraday: true,
    breadthSeries: false, replayCutoff: null, compareSymbol: null, backgroundWarm: true, deepWarm: false,
    barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '', instFetcher: vi.fn(),
    _pinnedFull: false, _overlayActive: false, barCount: 600,
    axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(),
    activeTfRef: ref('5'), _onScreenSrcRef: ref(), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
    _developingBarISO: () => null, _effLivePrice: () => null,
    _intradayDeepBackfillEnabled: () => true, _intradaySmoothSwitchEnabled: () => false,
    ...over,
  }
}
const WIDTH = 7019
const TO = Date.UTC(2024, 4, 28, 12) / 1000
const at = { anchorDate: '2024-05-28', anchorWidth: WIDTH, viewWindow: { to: TO } }
const KEY = 'CUTX_5@to=1716897600'
/** `n` regular-hours 5m rows ending 2024-05-28 (every row drawn) */
function rthRows(n) {
  const out = []
  for (let d = new Date('2024-05-28T12:00:00Z'); out.length < n; d.setUTCDate(d.getUTCDate() - 1)) {
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue
    const m0 = etMidnightEpoch(d.toISOString().slice(0, 10))
    const day = []
    for (let t = m0 + 9.5 * 3600; t < m0 + 16 * 3600; t += 300) day.push({ t, o: 10, h: 11, l: 9, c: 10.5, v: 100 })
    out.unshift(...day)
  }
  return out.slice(-n)
}
const hold = (n) => {
  const st = getBarStore()
  act(() => { st.registry.dispatch(KEY, { key: KEY, gen: st.getSnapshot(KEY).gen, type: 'rest-full', payload: { ticker: 'CUTX', tf: '5', bars: rthRows(n) } }) })
  return st.peek(KEY).bars.length
}
const asked = (over) => {
  const sub = vi.spyOn(getBarStore(), 'subscribe')
  renderHook((p) => useBarSnapshotBars(p), { initialProps: params({ ...at, ...over }) })
  const call = sub.mock.calls.find(([k]) => k === KEY)
  return { depth: call?.[2]?.depth, drawn: call?.[2]?.drawn }
}

describe('a dated window held as the drawn rows its view needs', () => {
  const need = rowsLeftOfDate(WIDTH)
  const view = windowReadRows(need)
  const drawn = windowDrawnRows(need)
  it('W1 held rows holding the view\'s drawn rows: the view\'s own depth', () => {
    const held = hold(drawn + 600)   // (the store drops a holiday's rows: Memorial Day)
    expect(held, 'NON-VACUITY: it holds the drawn rows').toBeGreaterThanOrEqual(drawn)
    expect(held, 'NON-VACUITY: a trimmed landing, under the view\'s read').toBeLessThan(view)
    expect(Math.floor(held / 1000) * 1000, 'NON-VACUITY: the held rows\' step is shallower').toBeLessThan(view)
    expect(asked({ _windowLookback: 200 }).depth).toBe(view)
  })
  it('W2 CONTROL held rows short of them: never more than they hold', () => {
    const held = hold(drawn - 1500)
    expect(asked({ _windowLookback: 200 }).depth).toBe(Math.floor(held / 1000) * 1000)
  })
  it('W1b a chart whose studies read further (drawn raised past what is held): as W2', () => {
    const held = hold(drawn + 600)
    expect(held).toBeGreaterThanOrEqual(drawn)
    expect(asked({ _windowLookback: 1800 }).depth).toBe(Math.floor(held / 1000) * 1000)
  })
  it('W3 the drawn rows asked: the view\'s, raised by a study reading past the 400 rows; unnamed: NO_TRIM', () => {
    expect(asked({ _windowLookback: 200 }).drawn).toBe(drawn)
    _resetBarStoreForTests()
    expect(asked({ _windowLookback: 1800 }).drawn).toBe(drawn + 1400)
    _resetBarStoreForTests()
    expect(asked({}).drawn).toBe(NO_TRIM)
  })
})

describe('wiring (review of #6571, F1): every asker raises the drawn rows by the lookback', () => {
  const src = (rel) => readFileSync(join(process.cwd(), rel), 'utf8')
  it('StockChart hands its own studies\' lookback to the hook, and registers it for the page while mounted', () => {
    const s = src('src/components/StockChart.jsx')
    // (review of #6578, F3: the page asks each chart at the read's timeframe and session, so it registers a function of them)
    expect(s).toContain('(tf, extended) => trimLookback(replayCutoff || barsOverrideProp != null ? null')
    expect(s).toMatch(/historyLookbackOf\(\{\s*cs: csView, overlays: resolvedOverlays, volumeMa: volMaPeriodEff, compare: compareSymbol \|\| indexPaneSymbol \|\| null,\s*tf, session: _pairId \? 'allDay' : extended \? 'extended' : 'rth',/)
    expect(s).toContain('const _windowLookback = useMemo(() => _lookbackAt(resolvedTf, showExtended), [_lookbackAt, resolvedTf, showExtended])')
    expect(s).toContain('useEffect(() => setChartLookback(_lookbackId, _lookbackAt), [_lookbackId, _lookbackAt])')
    expect(s).toMatch(/\} = useChartBars\(\{[^}]*?\r?\n {4}_windowLookback,\r?\n/)
  })
  it('the switch\'s prepare uses the page\'s', () => {
    expect(src('src/data/barStore/prefetch.js')).toContain('drawnWithLookback(windowDrawnRows(need, extOf(showExtended)), pageWindowLookback(tf, extOf(showExtended)))')
  })
})

describe('a study added after a trimmed landing (review of #6571 R2-1)', () => {
  const need = rowsLeftOfDate(WIDTH)
  const drawn = windowDrawnRows(need)
  const drawnAsks = (ensure) => ensure.mock.calls.filter(([k, o]) => k === KEY && o?.drawn > 0)
  /** the hook over a store whose window `short` is a trimmed landing short of any view needing more than `drawn` */
  function mount({ kept }) {
    const st = getBarStore()
    hold(drawn + 600)
    const state = { short: true, renders: [] }
    vi.spyOn(st, 'windowShort').mockImplementation((k, d) => k === KEY && state.short && d > drawn)
    const widen = vi.spyOn(st, 'widenWindow').mockImplementation(() => {
      if (!kept) return false
      state.short = false
      hold(drawn + 3000)          // the whole answer, landed in this task
      return true
    })
    const ensure = vi.spyOn(st, 'ensure').mockImplementation(() => Promise.resolve(st.peek(KEY)))
    const sub = vi.spyOn(st, 'subscribe')
    const view = renderHook((p) => { const r = useBarSnapshotBars(p); state.renders.push(r._studyHold); return r },
      { initialProps: params({ ...at, _windowLookback: 200 }) })
    return { st, state, widen, ensure, sub, view }
  }
  it('H1 kept: the whole answer lands in the layout effect (no read), and the hold ends', async () => {
    const { state, widen, ensure, view } = mount({ kept: true })
    expect(view.result.current._studyHold, 'NON-VACUITY: the default chart holds nothing').toBe(false)
    state.renders.length = 0
    view.rerender(params({ ...at, _windowLookback: NO_TRIM }))      // a year AVWAP added
    expect(widen).toHaveBeenCalledWith(KEY, NO_TRIM)
    expect(state.renders[0], 'the render that met the short rows held its studies').toBe(true)
    await act(async () => { await new Promise((res) => setTimeout(res, 50)) })   // (the registry's notify: next frame)
    expect(view.result.current._studyHold).toBe(false)
    expect(state.renders.filter((h) => h === false).length, 'NON-VACUITY: rendered again').toBeGreaterThan(0)
    expect(drawnAsks(ensure)).toEqual([])
  })
  it('H2 not kept: held, one read once the lookback is quiet, and released when the rows land', async () => {
    vi.useFakeTimers()
    const { state, ensure, sub, view } = mount({ kept: false })
    const subs = sub.mock.calls.length
    for (const lb of [1800, 1900, 2000]) {                          // a dragged period: three rises in 300 ms
      view.rerender(params({ ...at, _windowLookback: lb }))
      expect(view.result.current._studyHold).toBe(true)
      await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    }
    expect(drawnAsks(ensure), 'nothing asked while the period moves').toEqual([])
    await act(async () => { await vi.advanceTimersByTimeAsync(STUDY_REREAD_QUIET_MS) })
    expect(drawnAsks(ensure).length).toBe(1)
    expect(drawnAsks(ensure)[0][1]).toMatchObject({ drawn: drawn + 1600 })
    state.short = false
    hold(drawn + 3000)                                               // the read lands
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    expect(view.result.current._studyHold).toBe(false)
    // a lookback that falls asks nothing, and the key is never subscribed again
    view.rerender(params({ ...at, _windowLookback: 100 }))
    await act(async () => { await vi.advanceTimersByTimeAsync(STUDY_REREAD_QUIET_MS * 2) })
    expect(drawnAsks(ensure).length).toBe(1)
    expect(sub.mock.calls.length, 'no re-subscription on a study edit').toBe(subs)
    vi.useRealTimers()
  })
  // ⛔ (review of #6571 R3-1) the hold never outlives a failed read: asked again with the network's backoff while short
  it('H4 a read that fails twice (an error, a 503 shed) is asked again with backoff; the third lands and the study is drawn', async () => {
    vi.useFakeTimers()
    const { st, state, ensure, view } = mount({ kept: false })
    let n = 0
    ensure.mockImplementation((k, o) => {
      if (!(k === KEY && o?.drawn > 0)) return Promise.resolve(st.peek(k))   // (the page's warms: not the hold's read)
      n++
      if (n === 1) return Promise.reject(new Error('HTTP 500'))
      if (n === 2) return Promise.reject(Object.assign(new Error('HTTP 503'), { status: 503 }))
      state.short = false
      hold(drawn + 3000)                                             // the third read lands
      return Promise.resolve(st.peek(KEY))
    })
    view.rerender(params({ ...at, _windowLookback: 2000 }))
    expect(view.result.current._studyHold).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(STUDY_REREAD_QUIET_MS) })
    expect(drawnAsks(ensure).length, 'the first read').toBe(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(ERROR_RETRY_MS - 1) })
    expect(drawnAsks(ensure).length, 'not before the backoff').toBe(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(drawnAsks(ensure).length, 'asked again after ERROR_RETRY_MS').toBe(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(ERROR_RETRY_MS * 2 - 1) })
    expect(drawnAsks(ensure).length, 'the backoff doubles').toBe(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(drawnAsks(ensure).length, 'and again after twice that').toBe(3)
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    expect(view.result.current._studyHold, 'the rows landed: the study is drawn').toBe(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(ERROR_RETRY_MAX_MS * 2) })
    expect(drawnAsks(ensure).length, 'nothing more once drawn').toBe(3)
    vi.useRealTimers()
  })
  it('H5 a hook that goes away mid-wait leaves no timer: nothing is asked after it, before or during the backoff', async () => {
    vi.useFakeTimers()
    const { st, ensure, view } = mount({ kept: false })
    ensure.mockImplementation((k, o) => (k === KEY && o?.drawn > 0 ? Promise.reject(new Error('aborted')) : Promise.resolve(st.peek(k))))
    // (review R4 nit: THIS effect's own backoff timer, not a count other timers move) the one armed at ERROR_RETRY_MS
    const set = vi.spyOn(globalThis, 'setTimeout')
    const cleared = vi.spyOn(globalThis, 'clearTimeout')
    view.rerender(params({ ...at, _windowLookback: 2000 }))
    await act(async () => { await vi.advanceTimersByTimeAsync(STUDY_REREAD_QUIET_MS) })
    expect(drawnAsks(ensure).length).toBe(1)
    const own = set.mock.results.filter((r, i) => set.mock.calls[i][1] === ERROR_RETRY_MS).map((r) => r.value)
    set.mockRestore()
    expect(own.length, 'NON-VACUITY: the backoff timer was armed').toBeGreaterThan(0)
    view.unmount()
    expect(cleared.mock.calls.map((c) => c[0]), 'the backoff timer itself was cleared').toContain(own[own.length - 1])
    cleared.mockRestore()
    await act(async () => { await vi.advanceTimersByTimeAsync(ERROR_RETRY_MAX_MS * 4) })
    expect(drawnAsks(ensure).length, 'no read after the hook went away').toBe(1)
    vi.useRealTimers()
  })
  // (review R4, the reviewer's probes adopted) the loop holds one read in flight, and any landing ends it
  it('H6 a read that never settles: exactly one read is asked, however long (never a second on top of it)', async () => {
    vi.useFakeTimers()
    const { st, ensure, view } = mount({ kept: false })
    ensure.mockImplementation((k, o) => (k === KEY && o?.drawn > 0 ? new Promise(() => {}) : Promise.resolve(st.peek(k))))
    view.rerender(params({ ...at, _windowLookback: 2000 }))
    await act(async () => { await vi.advanceTimersByTimeAsync(2 * 60_000) })
    expect(drawnAsks(ensure).length).toBe(1)
    expect(view.result.current._studyHold, 'still held: the rows never landed').toBe(true)
    view.unmount()
    vi.useRealTimers()
  })
  it('H7 rows landed by ANOTHER read during the backoff end the hold and the loop: nothing more is asked', async () => {
    vi.useFakeTimers()
    const { st, state, ensure, view } = mount({ kept: false })
    ensure.mockImplementation((k, o) => (k === KEY && o?.drawn > 0 ? Promise.reject(Object.assign(new Error('HTTP 503'), { status: 503 })) : Promise.resolve(st.peek(k))))
    view.rerender(params({ ...at, _windowLookback: 2000 }))
    await act(async () => { await vi.advanceTimersByTimeAsync(STUDY_REREAD_QUIET_MS) })
    expect(drawnAsks(ensure).length, 'the first read, shed').toBe(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(ERROR_RETRY_MS / 2) })   // inside the backoff
    state.short = false
    hold(drawn + 3000)                                               // a scroll-back / fill lands the rows
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    expect(view.result.current._studyHold).toBe(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(4 * ERROR_RETRY_MAX_MS) })
    expect(drawnAsks(ensure).length, 'no read after the rows landed').toBe(1)
    view.unmount()
    vi.useRealTimers()
  })
  it('H5c a hook that goes away while its read is in flight: the read failing after it asks nothing more', async () => {
    vi.useFakeTimers()
    const { st, ensure, view } = mount({ kept: false })
    let fail = null
    ensure.mockImplementation((k, o) => (k === KEY && o?.drawn > 0 ? new Promise((_, rej) => { fail = rej }) : Promise.resolve(st.peek(k))))
    view.rerender(params({ ...at, _windowLookback: 2000 }))
    await act(async () => { await vi.advanceTimersByTimeAsync(STUDY_REREAD_QUIET_MS) })
    expect(drawnAsks(ensure).length).toBe(1)
    view.unmount()
    await act(async () => { fail(new Error('aborted')); await vi.advanceTimersByTimeAsync(ERROR_RETRY_MAX_MS * 4) })
    expect(drawnAsks(ensure).length).toBe(1)
    expect(vi.getTimerCount(), 'no timer left behind').toBe(0)
    vi.useRealTimers()
  })
  it('H5b a hook that goes away inside the quiet window never asks the first read', async () => {
    vi.useFakeTimers()
    const { ensure, view } = mount({ kept: false })
    view.rerender(params({ ...at, _windowLookback: 2000 }))
    expect(view.result.current._studyHold).toBe(true)
    view.unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(STUDY_REREAD_QUIET_MS * 2) })
    expect(drawnAsks(ensure).length).toBe(0)
    vi.useRealTimers()
  })
  it('H3 heldStudies: live without a hold; the last drawn under one; none when a chart first draws under one', () => {
    const live = { view: { indicatorInstances: [{ instanceId: 'n' }] }, overlays: [{ type: 'SMA', period: 450 }] }
    const prev = { view: { indicatorInstances: [] }, overlays: [] }
    expect(heldStudies(prev, false, live.view, live.overlays)).toEqual(live)
    expect(heldStudies(prev, true, live.view, live.overlays)).toBe(prev)
    const first = heldStudies(null, true, live.view, live.overlays)
    expect(first.view.indicatorInstances).toEqual([])
    expect(first.overlays).toEqual([])
  })
  it('H3 StockChart draws the held studies: the engine\'s instances and the overlay lines', () => {
    const s = readFileSync(join(process.cwd(), 'src/components/StockChart.jsx'), 'utf8')
    expect(s).toContain('const _studyDraw = heldStudies(_studyDrawRef.current, !!_studyHold, csView, resolvedOverlays)')
    expect(s).toContain('? migrateLegacyToInstances(_drawView, engineRegistry)')
    expect(s).toContain(': _drawView.indicatorInstances')
    expect(s).toContain('return _drawOverlays.map(ov => {')
  })
})
