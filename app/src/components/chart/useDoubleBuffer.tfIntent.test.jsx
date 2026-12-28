// ⚡ (2026-12-03, the owner's board: a list-linked chart's timeframe press was a full redraw, 45-60 ms) A MOUSE PRESS ON A
// TIMEFRAME BUTTON PREPARES THAT TIMEFRAME (useDoubleBuffer `prepareTf`, ChartTfBar `onTfIntent`):
//   I1 with a list (hidden layer on the row ahead): the press moves the hidden layer to the front's own symbol at the
//      pressed timeframe AT ONCE (no idle wait), and the click that follows FLIPS
//   I2 a press with no click: once TF_INTENT_MS has passed the hidden layer goes back to the row ahead
//   I3 a press of the front's own timeframe names nothing
//   I4 under a view lock (intraday), the pressed timeframe's layer is FRAMED as soon as it reports, though the press was
//      input a moment ago (not once the page is input-quiet), and the click flips
// Mutation proof: the named timeframe ignored in the retarget -> I1 red; the expiry re-plan removed -> I2 red; the
// pressed layer framed only when input-quiet (mirrorSoon) -> I4 red; the refused-by-design skip removed -> I5 red.
//   I5 under a view lock, a press INTO D/W/M names nothing (its flip is refused 'view-dwm': the preparation only
//      delayed the click), the hidden layer stays on the row ahead
//   I6 under a view lock, a press from D into an intraday timeframe IS prepared (doubleBuffer.lockedFlipPair, R8)
//   I7 (2026-12-04) the preparation runs in a task of its own, never in the press's (I1). Mutant: back in the press's
//      task -> I1 red.
//   I10 (2026-12-28, `uct.press.tfUnsplit`, ./tfUnsplit) the layer the button named is marked with the row it was sent to, for
//      PRESS_TARGET_MS, before it renders; a list row's layer never is; the switch off marks nothing
//   I11 the press-draw budget: with the page's median draw within TF_UNSPLIT_ROOM_MS of it the mark is not made (split again);
//      over it nothing is prepared at all, as before
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const FS = vi.hoisted(() => ({ n: 0 }))
vi.mock('react-dom', async (orig) => { const m = await orig(); return { ...m, flushSync: (fn) => { FS.n += 1; return m.flushSync(fn) } } })
// the paint is a zero timer here: what waits for it runs in a later task, never in the caller's
const AP = vi.hoisted(() => ({ n: 0 }))
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { AP.n += 1; let w = true; const t = setTimeout(() => { w = false; fn() }, 0); return () => { const was = w; w = false; clearTimeout(t); return was } } }))
const painted = vi.hoisted(() => [])
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: (...a) => { painted.push(a) } }))
const HC = vi.hoisted(() => ({ whole: false }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true, historyComplete: () => HC.whole }))

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests, TF_INTENT_MS, TYPED_EXPIRY_PAD_MS } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const { __resetTfHabitForTests, noteTfPress } = await import('./tfHabit')
const { __setPressSwitchForTests } = await import('./pressSwitch')
const { PRESS_RENDER_BUDGET_MS, notePressRenderCost, pressRenderStats, __resetPressRenderForTests } = await import('./boardVisibility')
const { TF_UNSPLIT_ROOM_MS } = await import('./tfUnsplit')

const BAR = ['60', 'D', 'W']
const keyOf = (sym, tf) => chartKeyFor({ sym, resolvedTf: tf, showExtended: false, replayCutoff: null, hasOverride: false })
const bars = new Map()
const fresh = (sym, tf) => { const b = Object.freeze([sym, tf, Math.random()]); bars.set(keyOf(sym, tf), b); return b }
const settings = { look: 1 }
let scope
const member = { m: 1 }
const idle = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(400) }) }
const meta = (width = 160) => { const toRight = -(width * 0.05); return { frame: { fromRight: toRight + width, toRight, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 } }
let panes
const base = () => ({ eligible: true, sym: 'AAA', tf: 'D', tfBar: BAR, settings, cutoff: null, scope, member, parentVis: null, panes: () => panes, layerEls: () => [] })
const mount = (over = {}) => renderHook((p) => useDoubleBuffer(p), { initialProps: { ...base(), ...over } })
const report = (h, i, sym, tf, cutoff = null) => act(() => { h.result.current.reporters[i]({ sym, tf, ext: false, bars: bars.get(keyOf(sym, tf)), cutoff }) })
const press = (h, over) => h.rerender({ ...base(), ...over })

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('requestIdleCallback', undefined)
  painted.length = 0
  scope = {}
  bars.clear()
  for (const s of ['AAA', 'BBB']) for (const tf of ['5', '15', '60', 'D', 'W']) fresh(s, tf)
  __setDoubleBufferBarsSourceForTests((k) => bars.get(k) ?? null)
  panes = [0, 1].map(() => { const p = { m: meta(), focus: vi.fn() }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests()
  __resetTfHabitForTests()
})
afterEach(() => { __setPressSwitchForTests('tfUnsplit', null); __resetPressRenderForTests(); vi.useRealTimers(); vi.unstubAllGlobals(); nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null) })


describe('useDoubleBuffer: a pressed timeframe button prepares its timeframe', () => {
  async function listed() {
    nf.publishScanNeighbors('AAA', ['BBB'], [])
    const h = mount()
    report(h, 0, 'AAA', 'D')
    await idle()
    report(h, 1, 'BBB', 'D')
    expect(h.result.current.syms).toEqual(['AAA', 'BBB'])
    expect(h.result.current.tfs).toEqual(['D', 'D'])
    return h
  }

  it('I1 with a list: the press moves the hidden layer to the front symbol at that timeframe at once, and the click flips', async () => {
    const h = await listed()
    act(() => { h.result.current.prepareTf('60') })
    // I7: never inside the press's own task: its own task, right after
    expect(h.result.current.tfs, 'not in the press task').toEqual(['D', 'D'])
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(h.result.current.syms).toEqual(['AAA', 'AAA'])
    expect(h.result.current.tfs).toEqual(['D', '60'])
    report(h, 1, 'AAA', '60')
    press(h, { tf: '60' })
    expect(h.result.current.front).toBe(1)
    expect(h.result.current.tfs[1]).toBe('60')
    expect(db.doubleBufferStats().log.at(-1)).toMatchObject({ sym: 'AAA@60', why: 'flip', press: 'tf' })
  })

  it('I9 (2026-12-04) the preparation waits for the paint of the press (afterPaint), not a zero timer in front of it', async () => {
    const h = await listed()
    await idle()
    const before = AP.n
    act(() => { h.result.current.prepareTf('60') })
    expect(AP.n - before, 'asked the paint').toBe(1)
    expect(h.result.current.tfs).toEqual(['D', 'D'])
    // a second press before the paint replaces the first: one preparation, for the last timeframe named
    act(() => { h.result.current.prepareTf('5') })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(h.result.current.tfs).toEqual(['D', '5'])
  })

  it('I8 (review of #3842) the preparation runs inside flushSync: rendered in its task, not left at default priority', async () => {
    const h = await listed()
    act(() => { h.result.current.prepareTf('60') })
    const before = FS.n
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(h.result.current.tfs).toEqual(['D', '60'])
    expect(FS.n - before, 'the re-target ran in flushSync').toBeGreaterThan(0)
  })

  it('I9 (2026-12-04) the press aims the hidden layer: its pressUntil is set for PRESS_TARGET_MS', async () => {
    const { PRESS_TARGET_MS } = await import('./useDoubleBuffer')
    const h = await listed()
    act(() => { h.result.current.prepareTf('60') })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const hid = h.result.current.handles[1 - h.result.current.front]
    expect(hid.pressUntil, 'aimed').toBeGreaterThan(performance.now())
    expect(hid.pressUntil - performance.now()).toBeLessThanOrEqual(PRESS_TARGET_MS + 5)
  })

  const prepare = async (h, tf) => { act(() => { h.result.current.prepareTf(tf) }); await act(async () => { await vi.advanceTimersByTimeAsync(0) }) }

  it('I10 (red first) the layer the button named is marked with its row; a list row layer is not; the switch off marks nothing', async () => {
    const { PRESS_TARGET_MS } = await import('./useDoubleBuffer')
    __setPressSwitchForTests('tfUnsplit', true)
    const h = await listed()
    const hid = h.result.current.handles[1]
    expect(hid.tfAim ?? null, 'a list row marked the layer').toBe(null)
    await prepare(h, '60')
    expect(h.result.current.tfs, 'SCENE: the layer took the timeframe').toEqual(['D', '60'])
    expect(hid.tfAim).toMatchObject({ sym: 'AAA', tf: '60' })
    expect(hid.tfAim.until - performance.now()).toBeGreaterThan(0)
    expect(hid.tfAim.until - performance.now()).toBeLessThanOrEqual(PRESS_TARGET_MS + 5)
    expect(h.result.current.handles[0].tfAim ?? null, 'the chart on screen was marked').toBe(null)
    h.unmount()
    __setPressSwitchForTests('tfUnsplit', false)
    const off = await listed()
    await prepare(off, '60')
    expect(off.result.current.tfs, 'SCENE').toEqual(['D', '60'])
    expect(off.result.current.handles[1].tfAim ?? null, 'the switch off marked the layer').toBe(null)
  })

  it('I11 the press-draw budget: no mark within its last ms, and nothing prepared over it', async () => {
    __setPressSwitchForTests('tfUnsplit', true)
    const h = await listed()
    const median = (ms) => { __resetPressRenderForTests(); for (let i = 0; i < 5; i++) notePressRenderCost(ms) }
    median(PRESS_RENDER_BUDGET_MS - TF_UNSPLIT_ROOM_MS)
    await prepare(h, '60')
    expect(h.result.current.handles[1].tfAim, 'CONTROL: room under the budget').toMatchObject({ tf: '60' })
    median(PRESS_RENDER_BUDGET_MS - TF_UNSPLIT_ROOM_MS + 1)
    await prepare(h, 'W')
    expect(h.result.current.tfs, 'still prepared, split').toEqual(['D', 'W'])
    expect(h.result.current.handles[1].tfAim, 'the mark of the last button stood, or a new one was made').toBe(null)
    median(PRESS_RENDER_BUDGET_MS + 1)
    const skipped = pressRenderStats().skipped
    await prepare(h, '60')
    expect(h.result.current.tfs, 'an over-budget page prepared a timeframe').toEqual(['D', 'W'])
    expect(pressRenderStats().skipped - skipped).toBe(1)
  })

  it('I2 a press with no click: after TF_INTENT_MS the hidden layer goes back to the row ahead', async () => {
    const h = await listed()
    act(() => { h.result.current.prepareTf('60') })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(h.result.current.tfs).toEqual(['D', '60'])
    await act(async () => { await vi.advanceTimersByTimeAsync(TF_INTENT_MS + TYPED_EXPIRY_PAD_MS + 50) })
    await idle()
    expect(h.result.current.syms).toEqual(['AAA', 'BBB'])
    expect(h.result.current.tfs).toEqual(['D', 'D'])
  })

  it('I3 a press of the front own timeframe names nothing', async () => {
    const h = await listed()
    act(() => { h.result.current.prepareTf('D') })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    await idle()
    expect(h.result.current.syms).toEqual(['AAA', 'BBB'])
    expect(h.result.current.tfs).toEqual(['D', 'D'])
  })

  it('I4 under a view lock, the pressed timeframe layer is framed as soon as it reports (the press was input), and the click flips', async () => {
    const PW = 1000
    const pinOf = (w) => { const g = Math.min(0.16, Math.max(0.05, 34 / PW)); const toRight = -(w * g); return { fromRight: toRight + Math.min(w, PW / 0.1 - 1), toRight } }
    const lock = { anchorFrac: 0.95, width: 160, tf: '5', top: null, bottom: null }
    for (const p of panes) {
      p.m = { ...meta(), plotWidthPx: PW, pinReserve: 0, rows: 100000 }
      p.viewDo = (op, f) => { if (op !== 'restoreView') return; p.restored = (p.restored || 0) + 1; p.m = { ...p.m, frame: { fromRight: f.fromRight, toRight: f.toRight, locked: !!f.locked, lock: f.lock ? { ...f.lock } : null }, replayLock: f.replayLock ?? null } }
    }
    panes[0].m = { frame: { ...pinOf(160), locked: true, lock }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: PW, pinReserve: 0, rows: 100000 }
    nf.publishScanNeighbors('AAA', ['BBB'], [])
    const h = mount({ tf: '5', tfBar: ['5', '15', '60'] })
    report(h, 0, 'AAA', '5')
    await idle()
    report(h, 1, 'BBB', '5')
    await idle()
    panes[1].restored = 0
    // the press: input NOW (the page's input clock), then the press names the timeframe
    act(() => { window.dispatchEvent(new Event('pointerdown')); h.result.current.prepareTf('15') })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })   // (I7) the preparation's own task
    expect(h.result.current.tfs).toEqual(['5', '15'])
    // the layer's chart at the new timeframe draws at its own fresh frame, unlocked (what a new chart shows)
    panes[1].m = { ...meta(), plotWidthPx: PW, pinReserve: 0, rows: 100000 }
    report(h, 1, 'AAA', '15')
    await act(async () => { await vi.advanceTimersByTimeAsync(5) })
    expect(panes[1].restored, 'framed within the press').toBeGreaterThan(0)
    press(h, { tf: '15', tfBar: ['5', '15', '60'] })
    expect(h.result.current.front).toBe(1)
    expect(db.doubleBufferStats().log.at(-1)).toMatchObject({ sym: 'AAA@15', why: 'flip', press: 'tf' })
  })

  it('I5 under a view lock, a press INTO D/W/M names nothing: the hidden layer stays on the row ahead', async () => {
    const h = await listed()
    panes[0].m = { ...panes[0].m, frame: { ...panes[0].m.frame, locked: true, lock: { anchorFrac: 0.95, width: 160, tf: 'D', top: null, bottom: null } } }
    act(() => { h.result.current.prepareTf('W') })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    await idle()
    expect(h.result.current.syms).toEqual(['AAA', 'BBB'])
    expect(h.result.current.tfs).toEqual(['D', 'D'])
  })

  it('I6 under a view lock, a press from D into an intraday timeframe is prepared', async () => {
    const h = await listed()
    panes[0].m = { ...panes[0].m, frame: { ...panes[0].m.frame, locked: true, lock: { anchorFrac: 0.95, width: 160, tf: 'D', top: null, bottom: null } } }
    act(() => { h.result.current.prepareTf('60') })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(h.result.current.syms).toEqual(['AAA', 'AAA'])
    expect(h.result.current.tfs).toEqual(['D', '60'])
  })
})
