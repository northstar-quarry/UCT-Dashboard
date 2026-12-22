// ⛔⛔ (2026-12-22, cloud A/B c-arw run 51137046932: arrow flips STAGED 13 against the base's 1, the flipped chart showing an
// OLDER forming bar first and painting it again 0.2-1 s later) THE ROW AHEAD'S DEVELOPING BAR AT ITS SHOW, ON A SESSION FLIP.
// The hidden layer drew the regular-session rows at t0 (the device's copy); at t1 the server's answer of both sessions joined
// the store (pre-market rows a regular-hours chart hides) and the forming bar moved; at t2 the press shows the layer
// (doubleBuffer drawnRowsProof `session`). The layer's rendered base and the store's differ in their whole arrays, so the
// developing-bar channel's show catch-up dropped the store's newest developing bar ("left to the render that brings its
// base"): the first frame held the t0 forming bar.
//   SD1 (red first) the show paints the store's t1 developing bar IN ITS OWN TASK (before any frame), and the next tick
//   SD2 CONTROL the bar forming at t0 CLOSED since and a new one forms: the channel takes nothing at the show (the render
//       brings it; the row ahead's press is refused on it: doubleBuffer drawnRowsProof, sessionView V9)
// The show is the double buffer's (`flip`: a QUIET show, its React readers told after the next paint); what the show's own
// task left is read by a listener subscribed after the chart's (`atShow`), before React renders anything.
//   SD3 devFlushTakes on the very snapshots: taken on the chart's regular-hours view; CONTROLS no view (the rule before)
//       and an extended view (it draws the hidden rows too) refuse
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { pinWallClock } from '../../testing/pinnedWallClock'
import { getBarStore, _resetBarStoreForTests } from '../../data/barStore/index'
import { keyOf } from '../../data/barStore/types'
import { legacyBars } from '../../data/barStore/adapter'
import { memClear } from '../../utils/barsMemCache'
import { BoardVisibilityContext, createBoardVisibility } from './boardVisibility'

vi.mock('../../data/barStore/useBarSnapshot', async (orig) => ({
  ...(await orig()),
  useBarSnapshot: (key, o) => (key ? o.store.getBaseSnapshot(key) : null),
}))
const { useBarSnapshotBars, devFlushTakes } = await import('./useBarSnapshotBars')

// Tue 2026-09-22 13:17 ET (EDT): mid-session
const clock = pinWallClock('2026-09-22T17:17:00Z')
afterAll(() => clock.restore())
const et = (h, m) => Math.floor(Date.UTC(2026, 8, 22, h + 4, m) / 1000)
const b = (t, c = 10.5, v = 100) => ({ t, o: 10, h: 11, l: 9, c, v })
const fiveMin = (fromH, fromM, toH, toM, c, v) => {
  const out = []
  for (let t = et(fromH, fromM); t <= et(toH, toM); t += 300) out.push(b(t, c, v))
  return out
}
const K = keyOf({ sym: 'SIMX', tf: '5' })
const frame = () => act(() => new Promise((r) => setTimeout(r, 60)))
const dispatch = (action) => {
  const st = getBarStore()
  st.registry.dispatch(K, { key: K, gen: st.getSnapshot(K).gen, ...action })
}
const push = (tMin, { h, l, c, v }, rev) => dispatch({
  type: 'push-bar', event: { sym: 'SIMX', bar: { t: tMin * 1000, o: 10, h, l, c, v }, rev },
})
const RTH = () => fiveMin(9, 30, 13, 15)
const PRE = () => fiveMin(7, 0, 9, 25, 10.2, 7)

function params(over = {}) {
  const ref = (v = null) => ({ current: v })
  return {
    sym: 'SIMX', resolvedTf: '5', _barsTf: '5', _econId: null, showExtended: false, isIntraday: true,
    breadthSeries: false, replayCutoff: null, compareSymbol: null, backgroundWarm: false, deepWarm: false,
    barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '', instFetcher: vi.fn(),
    _pinnedFull: false, _overlayActive: false, barCount: 600, _intradayDeepArmed: false,
    _setIntradayDeepArmed: () => {}, axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(),
    activeTfRef: ref('5'), _onScreenSrcRef: ref(), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
    _developingBarISO: () => null, _effLivePrice: () => null,
    _intradayDeepBackfillEnabled: () => false, _intradaySmoothSwitchEnabled: () => false,
    ...over,
  }
}

beforeEach(() => {
  _resetBarStoreForTests()
  memClear()
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
})

/** t0: the layer, shown, renders the regular-session rows with the 13:20 bucket forming (close 11.1); then it is hidden. */
function prepared(vis) {
  const painted = []
  const devRef = { current: null }
  const paintRef = { current: vi.fn(() => painted.push(devRef.current)) }
  const p = params({ _storeDevRef: devRef, _storeDevPaintRef: paintRef })
  dispatch({ type: 'rest-full', payload: { ticker: 'SIMX', tf: '5', bars: RTH() } })
  const wrapper = ({ children }) => <BoardVisibilityContext.Provider value={vis}>{children}</BoardVisibilityContext.Provider>
  const view = renderHook(() => useBarSnapshotBars(p), { wrapper })
  push(et(13, 20), { h: 10.2, l: 10.1, c: 10.15, v: 5 }, Date.now())   // a NEW bucket: a base change, rendered
  view.rerender()
  return { view, painted, devRef }
}
/** What the developing bar was when the show's own listeners had run (subscribed after the chart's feeds). */
function watchShow(vis, devRef) {
  const atShow = []
  vis.subscribe(() => { if (vis.state === 'visible') atShow.push(devRef.current ? { ...devRef.current } : null) })
  return atShow
}
/** t1, while hidden: the server's answer of both sessions (pre-market rows in front, `rth` as the regular rows), then the
 *  13:20 bucket forming at close 11.3. */
async function joinBothSessions(rth = RTH()) {
  dispatch({ type: 'rest-full', payload: { ticker: 'SIMX', tf: '5', bars: [...PRE(), ...rth] } })
  push(et(13, 20), { h: 11.4, l: 9, c: 11.3, v: 140 }, Date.now() + 10)
  await frame()
}

describe('a session flip: the developing bar the show paints', () => {
  it('SD1 (red first) the show paints the store\'s t1 developing bar in its own task', async () => {
    const vis = createBoardVisibility({ layer: true })
    const { painted, devRef } = prepared(vis)
    push(et(13, 20), { h: 11.2, l: 9, c: 11.1, v: 120 }, Date.now() + 1)
    await frame()
    expect(devRef.current, 'NON-VACUITY: the shown layer is handed the developing bar').toMatchObject({ c: 11.1 })
    act(() => { vis.set('hidden') })
    const before = painted.length
    await joinBothSessions()
    const st = getBarStore()
    expect(st.getBaseSnapshot(K).bars.length, 'NON-VACUITY: the store holds the hidden rows too').toBeGreaterThan(RTH().length)
    expect(painted.length - before, 'NON-VACUITY: the hidden layer painted nothing').toBe(0)
    expect(devRef.current.c, 'NON-VACUITY: the hidden layer still holds its t0 forming bar').toBe(11.1)
    const atShow = watchShow(vis, devRef)
    act(() => { vis.flip('visible') })
    expect(atShow.length, 'NON-VACUITY: the show was seen').toBe(1)
    expect(atShow[0], 'the first frame after the show holds the t0 forming bar').toMatchObject({ t: et(13, 20), c: 11.3, v: 140 })
    expect(painted.length - before, 'the show painted the developing bar in its own task').toBeGreaterThan(0)
    push(et(13, 20), { h: 11.5, l: 9, c: 11.45, v: 150 }, Date.now() + 20)
    await frame()
    expect(devRef.current, 'the next tick is painted').toMatchObject({ c: 11.45 })
  })

  it('SD2 CONTROL: the drawn forming bar closed since, a new one forms: nothing is taken at the show', async () => {
    const vis = createBoardVisibility({ layer: true })
    const { devRef } = prepared(vis)
    push(et(13, 20), { h: 11.2, l: 9, c: 11.1, v: 120 }, Date.now() + 1)
    await frame()
    act(() => { vis.set('hidden') })
    await joinBothSessions()
    push(et(13, 25), { h: 11.7, l: 9, c: 11.6, v: 9 }, Date.now() + 30)   // 13:20 closed, 13:25 forms: a base change
    await frame()
    const rows = legacyBars(getBarStore().getBaseSnapshot(K))
    expect(rows[rows.length - 1], 'NON-VACUITY: the store\'s newest is the new bucket').toMatchObject({ t: et(13, 25) })
    expect(devRef.current.c, 'NON-VACUITY: the hidden layer still holds its t0 forming bar').toBe(11.1)
    const atShow = watchShow(vis, devRef)
    act(() => { vis.flip('visible') })
    expect(atShow.length, 'NON-VACUITY: the show was seen').toBe(1)
    expect(atShow[0].c, 'a base that draws other closed candles is left to the render that brings it').toBe(11.1)
  })

  it('SD3 devFlushTakes on the snapshots: the regular-hours view takes; no view, an extended view refuse', async () => {
    const vis = createBoardVisibility({ layer: true })
    prepared(vis)
    const st = getBarStore()
    const base0 = st.getBaseSnapshot(K)
    act(() => { vis.set('hidden') })
    await joinBothSessions()
    const s = st.getSnapshot(K)
    expect(s.baseRev, 'NON-VACUITY: the flush belongs to another base').not.toBe(base0.baseRev)
    expect(devFlushTakes(base0, s, K, st, { tf: '5', ext: false, spec: null, frozen: false })).toBe(true)
    expect(devFlushTakes(base0, s, K, st)).toBe(false)
    expect(devFlushTakes(base0, s, K, st, { tf: '5', ext: true, spec: null, frozen: false })).toBe(false)
  })
})
