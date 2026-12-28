/**
 * ⚡ (2026-12-03, the owner's board on his own PC: 24 of 24 row clicks were full redraws, 'shadow-other-row', content
 * 33-66 ms warm) A MOUSE PRESS ON A ROW NAMES THAT ROW THE CHARTS' NEXT SYMBOL, so their hidden layer moves to it in the
 * press's own task (useDoubleBuffer's urgent typed path) and the click that follows flips to it.
 *   P1 a left mouse press on another row names it the next symbol of the symbol the charts show
 *   P2 a press on the row already shown, a touch press and a right press name nothing
 *   P3 (2026-12-04) the name is withdrawn once the charts leave the centre it was named from (the flip to it, or any
 *      other symbol): a stale name took the hidden layer to an old row in a click's own frame
 *   P4 ...not while the charts still show the centre (the press's click has not landed): only a change of symbol withdraws
 *   P5 ...and never a name someone else published since (a typed search renamed the centre)
 *   P6 the press names its row in a task of its own, never inside the pointerdown (Event Timing counts the press); a
 *      press whose click already switched the charts before that task names nothing
 * Mutation proof: the row's onPointerDown removed -> P1 red; its button/pointerType guard removed -> P2 red; the withdrawal
 * effect removed -> P3 red; its still-standing check removed -> P5 red; the naming back in the press's task -> P1 red; its centre re-check removed -> P6b red.
 * ⭐⭐ (2026-12-13, pressBoard stageRowPrep) ON A BIG BOARD (more than PRESS_RENDER_MAX_CHARTS linked charts):
 *   S1 a resting mouse STAGES its row (the charts prepare it one per task); CONTROL: on a board of 3 it is named unstaged
 *   S2 a press stages its row after its paint and draws ONE chart (runRowPrepStep); a press on the row a rest staged
 *      republishes nothing and still draws one
 *   S3 #5217's busy rule: a press right after a long frame names nothing and draws nothing
 * Mutation proof (remote runs): the rest's big-board branch removed -> S1 red; the press's big-board branch removed -> S2 red
 * (#5217's refusal: nothing named); its busy check removed -> S3 red.
 * ⭐⭐ (2026-12-14, the low-end rig at 4x: 19 of 20 clicks 'shadow-other-row', the pointer pressing 60 ms after it arrived, the
 * press drawing nothing for #5206's budget) A MEASURED SLOW DEVICE NAMES THE RESTING ROW SOONER (pressBoard.slowPressDevice):
 *   R1 on a slow device a mouse still on a row for ROW_HOVER_STILL_MS names it; CONTROL: a fast one waits ROW_HOVER_REST_MS
 *      (and an unmeasured page is a fast one)
 *   R2 ...a move of ROW_HOVER_STILL_PX or more starts the still rest again (a smaller one does not), and a pointer that keeps
 *      moving is named by the plain rest, ROW_HOVER_REST_MS from entering
 *   R3 ...its draw is rendered in its task and timed (the budget's sample); CONTROL: a fast page's rest is neither
 *   R4 (2026-12-20, linked8 row clicks: 2-3 of 8 charts prepared by the click) A BIG BOARD (more than PRESS_RENDER_MAX_CHARTS)
 *      stages a still row at ROW_HOVER_STILL_MS on a fast page too; CONTROL: a board of 3 waits the plain rest, and a pointer
 *      moving across the row stages nothing before it
 *   R5 (2026-12-21, linked8 row clicks 0% <=60 ms) ...AND ITS QUEUE RUNS AT ONCE (pressBoard `prompt`: the press scheduler, one
 *      chart per task), its bars asked at the rest (ROW_PRESS_INTENT); CONTROL: a measured slow device's still rest stages
 *      the row with the input-quiet steps
 *   C1 (the rig's profiles: the press's after-paint pre-render ran inside the click's window) a click that comes before the
 *      press's pre-render ran drops it, while the switch is still held (the centre not yet moved); CONTROL: a press alone
 *      names its row
 * Mutation proof (remote runs): the still rule's `h.slow` arm forced false -> R1, R2 red; the move's re-arm removed -> R2 red;
 * the move's still-px check removed -> R2 red; the slow rest's timePressRender/flushSync dropped -> R3 red; onRowSelect's
 * cancel removed -> C1 red. (2026-12-21) the rest's `prompt` dropped -> R5 red; its warm removed -> R5 red.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, waitFor, act, fireEvent } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { ChartsSymContext } from './charts/ChartsSymContext'

const BIG = 400          // > VIRTUALIZE_MIN_ROWS
const SMALL = 12         // < VIRTUALIZE_MIN_ROWS
const mkItems = (n, prefix) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, sym: `${prefix}${i}`, notes: '' }))
const WITH_GAP = { order: ['flag', 'sym', 'price', 'vol', 'chg', 'gap'] }   // Gap %: a LIVE column of the library

const hoisted = vi.hoisted(() => ({ prebuilt: [], renders: new Map(), prices: {}, named: [], typed: new Map(), flushed: 0, steps: 0, drawMs: 0, warms: [] }))
vi.mock('../components/chart/pressBoard', async (orig) => {
  const m = await orig()
  return { ...m, runRowPrepStep: () => { hoisted.steps += 1; return m.runRowPrepStep() } }
})
vi.mock('react-dom', async (orig) => { const m = await orig(); return { ...m, flushSync: (fn) => { hoisted.flushed += 1; return m.flushSync(fn) } } })

vi.mock('../components/chart/neighborFrames', async (orig) => ({
  ...(await orig()),
  publishTypedNext: (c, t, o) => {
    hoisted.named.push([c, t])
    ;(hoisted.opts ||= []).push(o ?? null)   // (2026-12-18) the publish's options: a row's name says `row`
    if (hoisted.drawMs > 0) { const t0 = performance.now(); while (performance.now() - t0 < hoisted.drawMs) { /* the draw */ } }
    const k = String(c || '').toUpperCase()
    if (t) hoisted.typed.set(k, String(t).toUpperCase()); else hoisted.typed.delete(k)
  },
  typedNextFor: (c) => hoisted.typed.get(String(c || '').toUpperCase()) ?? null,
}))

vi.mock('../components/mobile/RowSpark', () => ({
  default: ({ sym }) => { hoisted.renders.set(sym, (hoisted.renders.get(sym) || 0) + 1); return null },
}))
vi.mock('swr', () => ({
  default: (key) => {
    const k = Array.isArray(key) ? key[0] : key
    const path = typeof k === 'string' ? k.split('?')[0] : null
    if (path === '/api/watchlists?include_prebuilt=0') return { data: [], mutate: () => {} }
    if (path === '/api/watchlists/public') return { data: [], mutate: () => {} }
    if (path === '/api/watchlists/prebuilt') return { data: hoisted.prebuilt, mutate: () => {} }
    return { data: undefined, mutate: () => {} }
  },
  SWRConfig: ({ children }) => children,
}))
vi.mock('react-router-dom', () => ({ useNavigate: () => () => {} }))
const MOCK_USER = { id: 'u1', role: 'user', display_name: 'Pat' }
vi.mock('../context/AuthContext', async () => {
  const { createContext } = await import('react')
  return { useAuth: () => ({ user: MOCK_USER }), AuthContext: createContext({ user: MOCK_USER }) }
})
vi.mock('../utils/prefetchBars', () => ({
  prefetchBars: () => {}, prefetchBarsToIDB: () => {}, prefetchAllTimeframes: () => {},
  prefetchBarOnIntent: (sym, tf, o) => { hoisted.warms.push([sym, tf, o ?? null]) }, prefetchListAllTimeframes: () => {}, warmMemFromIDB: () => {},
  prefetchVisibleList: () => {}, prewarmVisibleList: () => {},
}))
// A NEW prices object on every call, as a live feed hands one over on every tick: the rows' values must not
// depend on its identity.
vi.mock('../hooks/useRealtimePrices', () => ({
  default: () => ({ prices: { ...hoisted.prices }, staleSymbols: new Set(), isStreaming: false, status: 'idle' }),
}))
vi.mock('../hooks/useBulkQuotes', () => ({ default: () => ({}) }))

const { default: Watchlists } = await import('./Watchlists')
const pb = await import('../components/chart/pressBoard')
const bv = await import('../components/chart/boardVisibility')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const press = async () => {
  await act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
  await act(async () => { await sleep(30) })          // and whatever the press sets off
}
const mountedSyms = (container) => [...container.querySelectorAll('[data-watch-sym]')].map((el) => el.getAttribute('data-watch-sym'))
const rerendered = () => [...hoisted.renders.keys()].sort()

beforeEach(() => {
  try { localStorage.clear() } catch { /* private mode */ }
  hoisted.renders = new Map()
  hoisted.prices = {}
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })))
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, value: 30 })
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, value: 400 })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 600 })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 400 })
  HTMLElement.prototype.getBoundingClientRect = function () {
    return { top: 0, left: 0, bottom: 600, right: 400, width: 400, height: 600, x: 0, y: 0, toJSON() {} }
  }
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb) { this.cb = cb }
    observe(el) { this.cb([{ target: el, contentRect: el.getBoundingClientRect() }], this) }
    unobserve() {}
    disconnect() {}
  })
})
afterEach(() => { vi.unstubAllGlobals() })


function makeStore(v) {
  const subs = new Set()
  return { get: () => v, set: (x) => { v = x; for (const f of subs) f() }, sub: (f) => { subs.add(f); return () => subs.delete(f) } }
}
function Host({ store }) {
  const sym = useSyncExternalStore(store.sub, store.get)
  const ctx = React.useMemo(() => ({ sym, setSym: store.set }), [sym, store])
  return (
    <ChartsSymContext.Provider value={ctx}>
      <Watchlists embedded pickList="community:small" pickName="small" />
    </ChartsSymContext.Provider>
  )
}
const row = (container, s) => container.querySelector(`[data-watch-sym="${s}"]`)
// (C1) the charts' switch is held, as the handoff holds a row for its layer's report: the centre moves later
function HeldHost({ store }) {
  const sym = useSyncExternalStore(store.sub, store.get)
  const ctx = React.useMemo(() => ({ sym, setSym: (s) => { setTimeout(() => store.set(s), 300) } }), [sym, store])
  return (
    <ChartsSymContext.Provider value={ctx}>
      <Watchlists embedded pickList="community:small" pickName="small" />
    </ChartsSymContext.Provider>
  )
}
const pointer = (el, init) => fireEvent.pointerDown(el, { bubbles: true, ...init })

describe('a press on a watchlist row', () => {
  beforeEach(() => {
    hoisted.prebuilt = [{ id: 'small', name: 'Small', items: mkItems(SMALL, 'D') }]
    hoisted.named = []
    hoisted.typed = new Map()
    // jsdom without PointerEvent: React reads pointerType/button off the native event
    if (typeof window.PointerEvent !== 'function') {
      vi.stubGlobal('PointerEvent', class extends MouseEvent {
        constructor(type, init = {}) { super(type, init); this.pointerType = init.pointerType || '' }
      })
    }
  })

  const mount = async () => {
    const store = makeStore('D0')
    const view = render(<Host store={store} />)
    await waitFor(() => expect(view.container.querySelectorAll('[data-watch-sym]').length).toBe(SMALL))
    await act(async () => { await sleep(30) })
    hoisted.named.length = 0
    view.store = store
    return view
  }

  it('P3 the name is withdrawn once the charts leave the centre it was named from', async () => {
    const view = await mount()
    await act(async () => { pointer(row(view.container, 'D3'), { pointerType: 'mouse', button: 0 }) })
    await act(async () => { await sleep(60) })
    await act(async () => { view.store.set('D3') })     // the click flipped to it
    expect(hoisted.named).toEqual([['D0', 'D3'], ['D0', null]])
    hoisted.named.length = 0
    await act(async () => { pointer(row(view.container, 'D5'), { pointerType: 'mouse', button: 0 }) })
    await act(async () => { await sleep(60) })
    await act(async () => { view.store.set('D8') })     // the charts went elsewhere (an arrow, another list)
    expect(hoisted.named).toEqual([['D3', 'D5'], ['D3', null]])
  })

  it('P4 not while the charts still show the centre', async () => {
    const view = await mount()
    await act(async () => { pointer(row(view.container, 'D3'), { pointerType: 'mouse', button: 0 }) })
    await act(async () => { await sleep(60) })
    expect(hoisted.named).toEqual([['D0', 'D3']])
    expect(hoisted.typed.get('D0')).toBe('D3')
  })

  it('P5 never a name someone else published since', async () => {
    const view = await mount()
    await act(async () => { pointer(row(view.container, 'D3'), { pointerType: 'mouse', button: 0 }) })
    await act(async () => { await sleep(60) })
    hoisted.typed.set('D0', 'ZZZ')                      // a typed search named the centre's next since
    await act(async () => { view.store.set('D3') })
    expect(hoisted.named).toEqual([['D0', 'D3']])
    expect(hoisted.typed.get('D0')).toBe('ZZZ')
  })

  it('P1 a left mouse press on another row names it the next symbol of the symbol the charts show', async () => {
    const view = await mount()
    // P6: never inside the press's own task (Event Timing counts the press): in a task of its own.
    // ⛔ read SYNCHRONOUSLY after the press: an async act() may let a 0 ms timer run before it returns (it did in CI), so
    // the check would read the name the press's own task never published, and fail on correct code
    act(() => { pointer(row(view.container, 'D3'), { pointerType: 'mouse', button: 0 }) })
    expect(hoisted.named, 'not in the pointerdown task').toEqual([])
    // (2026-12-06) nor in a zero timer ahead of the press's own frame: after that frame (utils/afterPaint)
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(hoisted.named, 'not before the press has painted').toEqual([])
    await act(async () => { await sleep(60) })
    expect(hoisted.named).toEqual([['D0', 'D3']])
    expect(hoisted.opts.at(-1), 'a row names it (useDoubleBuffer rowAimUntil: its pass is not split)').toEqual({ row: true })
  })

  it('P7 (review of #3842) the press names its row inside flushSync: rendered in its own task, not left at default priority', async () => {
    const view = await mount()
    act(() => { pointer(row(view.container, 'D4'), { pointerType: 'mouse', button: 0 }) })
    const before = hoisted.flushed
    await act(async () => { await sleep(60) })
    expect(hoisted.named).toEqual([['D0', 'D4']])
    expect(hoisted.flushed - before, 'the naming ran in flushSync').toBeGreaterThan(0)
  })

  it('P6b a press whose click switched the charts before its task names nothing', async () => {
    const view = await mount()
    await act(async () => { pointer(row(view.container, 'D3'), { pointerType: 'mouse', button: 0 }); view.store.set('D3') })
    await act(async () => { await sleep(60) })
    expect(hoisted.named).toEqual([])
  })

  it('P2 a press on the shown row, a touch press and a right press name nothing', async () => {
    const view = await mount()
    await act(async () => {
      pointer(row(view.container, 'D0'), { pointerType: 'mouse', button: 0 })
      pointer(row(view.container, 'D4'), { pointerType: 'touch', button: 0 })
      pointer(row(view.container, 'D5'), { pointerType: 'mouse', button: 2 })
    })
    await act(async () => { await sleep(60) })   // (2026-12-28: a press names its row after its paint; read before it, this could not fail)
    expect(hoisted.named).toEqual([])
  })
})

describe('a mouse resting on a watchlist row (ROW_HOVER_REST_MS)', () => {
  beforeEach(() => {
    hoisted.prebuilt = [{ id: 'small', name: 'Small', items: mkItems(SMALL, 'D') }]
    hoisted.named = []
    if (typeof window.PointerEvent !== 'function') {
      vi.stubGlobal('PointerEvent', class extends MouseEvent {
        constructor(type, init = {}) { super(type, init); this.pointerType = init.pointerType || '' }
      })
    }
  })
  const mount = async () => {
    const store = makeStore('D0')
    const view = render(<Host store={store} />)
    await waitFor(() => expect(view.container.querySelectorAll('[data-watch-sym]').length).toBe(SMALL))
    await act(async () => { await sleep(1100) })        // (past ROW_HOVER_KEY_QUIET_MS of any earlier key)
    hoisted.named.length = 0
    return view
  }
  const enter = (el, pointerType = 'mouse', at = null) => fireEvent.pointerOver(el, { bubbles: true, pointerType, ...(at ? { clientX: at[0], clientY: at[1] } : {}) })
  const leave = (el, pointerType = 'mouse') => fireEvent.pointerOut(el, { bubbles: true, pointerType })

  it('V1 a mouse resting on another row past the rest names it the next symbol', async () => {
    const { ROW_HOVER_REST_MS } = await import('./Watchlists')
    const view = await mount()
    await act(async () => { enter(row(view.container, 'D3')) })
    await act(async () => { await sleep(ROW_HOVER_REST_MS - 40) })
    expect(hoisted.named, 'not before the rest').toEqual([])
    await act(async () => { await sleep(80) })
    expect(hoisted.named).toEqual([['D0', 'D3']])
    expect(hoisted.opts.at(-1), 'a row names it').toEqual({ row: true })
  })

  it('V2 leaving before the rest, a touch pointer, and a key within the quiet window name nothing', async () => {
    const view = await mount()
    await act(async () => { enter(row(view.container, 'D3')); leave(row(view.container, 'D3')) })
    await act(async () => { enter(row(view.container, 'D4'), 'touch') })
    await act(async () => { await sleep(150) })
    expect(hoisted.named).toEqual([])
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    await act(async () => { enter(row(view.container, 'D6')) })
    await act(async () => { await sleep(150) })
    expect(hoisted.named.filter(([, t]) => t === 'D6'), 'an arrow walk keeps the row ahead').toEqual([])
  })

  // (2026-12-17) the quiet rule is for rows a scroll moves under a STILL pointer; a pointer that moved onto the row since the
  // key, the wheel or the press names it
  it('V3 a pointer that moved onto a row since a wheel or a key names it; CONTROL: a row scrolled under the still pointer does not', async () => {
    const view = await mount()
    const quiet0 = pb.pressBoardStats().restQuiet, moved0 = pb.pressBoardStats().restMoved
    await act(async () => { enter(row(view.container, 'D2'), 'mouse', [40, 75]) })
    await act(async () => { await sleep(150) })
    expect(hoisted.named).toEqual([['D0', 'D2']])
    hoisted.named.length = 0
    // a key (an arrow walk's, whose scroll brings D5 under the pointer: here a key that moves nothing) and the pointer has not moved
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true })) })
    await act(async () => { leave(row(view.container, 'D2')); enter(row(view.container, 'D5'), 'mouse', [40, 75]) })
    await act(async () => { await sleep(150) })
    expect(hoisted.named, 'CONTROL: a row under the still pointer').toEqual([])
    expect(pb.pressBoardStats().restQuiet - quiet0).toBe(1)
    // a wheel turn, then the pointer moves onto D7: named within the quiet window
    await act(async () => { window.dispatchEvent(new Event('wheel')) })
    await act(async () => { leave(row(view.container, 'D5')); enter(row(view.container, 'D7'), 'mouse', [40, 165]) })
    await act(async () => { await sleep(150) })
    expect(hoisted.named, 'a pointer that moved onto the row').toEqual([['D0', 'D7']])
    expect(pb.pressBoardStats().restMoved - moved0).toBe(1)
    expect(pb.pressBoardStats().rests.slice(-2).map((r) => [r.k, r.sym])).toEqual([['moved', 'D7'], ['named', 'D7']])
  })

  // (2026-12-17) a busy page runs the press (an input) before a due rest's queued timer: the press names the rest's row itself
  it('V5 a rest still due when the pointer goes down is named by the press, in its task; CONTROL: a press before the rest was due names nothing there', async () => {
    const view = await mount()
    const real = Date.now
    let skew = 0
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => real() + skew)
    try {
      const o0 = pb.pressBoardStats().restOverdue
      act(() => { enter(row(view.container, 'D4'), 'mouse', [40, 135]) })
      act(() => { pointer(row(view.container, 'D4'), { pointerType: 'mouse', button: 0 }) })
      expect(hoisted.named, 'CONTROL: a rest not yet due names nothing in the press').toEqual([])
      await act(async () => { await sleep(150) })   // (the press's own naming, after its paint)
      hoisted.named.length = 0
      act(() => { enter(row(view.container, 'D6'), 'mouse', [40, 195]) })
      skew += 200                                    // the rest's timer is due, still queued behind a long task
      act(() => { pointer(row(view.container, 'D6'), { pointerType: 'mouse', button: 0 }) })
      expect(hoisted.named, 'the press names the overdue rest in its own task').toEqual([['D0', 'D6']])
      expect(pb.pressBoardStats().restOverdue - o0).toBe(1)
    } finally { spy.mockRestore() }
  })

  it('V4 a row first seen under the pointer after a key is no move: it names nothing (a list scrolled under a pointer it never saw)', async () => {
    const view = await mount()
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true })) })
    await act(async () => { enter(row(view.container, 'D4'), 'mouse', [40, 120]) })
    await act(async () => { await sleep(150) })
    expect(hoisted.named).toEqual([])
  })
})

describe('a big linked board (pressBoard stageRowPrep)', () => {
  let offs = []
  const charts = (n) => { for (let i = 0; i < n; i++) offs.push(pb.registerPressChart(() => 'D0')) }
  beforeEach(() => {
    hoisted.prebuilt = [{ id: 'small', name: 'Small', items: mkItems(SMALL, 'D') }]
    hoisted.named = []
    hoisted.typed = new Map()
    hoisted.steps = 0
    pb.__resetPressBoardForTests()
    if (typeof window.PointerEvent !== 'function') {
      vi.stubGlobal('PointerEvent', class extends MouseEvent {
        constructor(type, init = {}) { super(type, init); this.pointerType = init.pointerType || '' }
      })
    }
  })
  afterEach(() => { for (const off of offs) off(); offs = []; pb.__resetPressBoardForTests() })
  const mount = async (quietMs = 30) => {
    const store = makeStore('D0')
    const view = render(<Host store={store} />)
    await waitFor(() => expect(view.container.querySelectorAll('[data-watch-sym]').length).toBe(SMALL))
    await act(async () => { await sleep(quietMs) })
    hoisted.named.length = 0
    view.store = store
    return view
  }
  const enter = (el) => fireEvent.pointerOver(el, { bubbles: true, pointerType: 'mouse' })

  it('S1 a resting mouse stages its row on a big board; CONTROL: a board of 3 names it unstaged', async () => {
    const { ROW_HOVER_REST_MS } = await import('./Watchlists')
    charts(pb.PRESS_RENDER_MAX_CHARTS)
    const view = await mount(1100)
    await act(async () => { enter(row(view.container, 'D3')) })
    await act(async () => { await sleep(ROW_HOVER_REST_MS + 60) })
    expect(hoisted.named).toEqual([['D0', 'D3']])
    expect(pb.stagedRowFor('D0'), 'CONTROL: a board of 3 is not staged').toBe(null)
    charts(1)
    await act(async () => { enter(row(view.container, 'D5')) })
    await act(async () => { await sleep(ROW_HOVER_REST_MS + 60) })
    expect(hoisted.named).toEqual([['D0', 'D3'], ['D0', 'D5']])
    expect(pb.stagedRowFor('D0'), 'a board of 4 prepares the row one chart per task').toBe('D5')
    expect(hoisted.steps, 'a rest draws nothing in its own task').toBe(0)
  })

  it('S2 a press stages its row after its paint and draws one chart; on the rested row it republishes nothing', async () => {
    charts(4)
    const view = await mount(1100)
    act(() => { pointer(row(view.container, 'D4'), { pointerType: 'mouse', button: 0 }) })
    expect(hoisted.named, 'not in the pointerdown task').toEqual([])
    await act(async () => { await sleep(60) })
    expect(hoisted.named).toEqual([['D0', 'D4']])
    expect(pb.stagedRowFor('D0')).toBe('D4')
    expect(hoisted.steps, 'the press draws one chart').toBe(1)
    const { ROW_HOVER_REST_MS } = await import('./Watchlists')
    await act(async () => { await sleep(1100) })
    await act(async () => { enter(row(view.container, 'D6')) })
    await act(async () => { await sleep(ROW_HOVER_REST_MS + 60) })
    expect(pb.stagedRowFor('D0')).toBe('D6')
    hoisted.named.length = 0
    await act(async () => { pointer(row(view.container, 'D6'), { pointerType: 'mouse', button: 0 }) })
    await act(async () => { await sleep(60) })
    expect(hoisted.named, 'the rested row is not published again').toEqual([])
    expect(pb.stagedRowFor('D0'), 'its queue stands').toBe('D6')
    expect(hoisted.steps).toBe(2)
  })

  it('S3 a press right after a long frame names nothing and draws nothing', async () => {
    charts(4)
    const view = await mount()
    pb.noteLongFrame(performance.now())
    await act(async () => { pointer(row(view.container, 'D4'), { pointerType: 'mouse', button: 0 }) })
    await act(async () => { await sleep(60) })
    expect(hoisted.named).toEqual([])
    expect(hoisted.steps).toBe(0)
    expect(pb.pressBoardStats().busy).toBe(1)
  })
})

describe('a click that comes before the press pre-render ran', () => {
  beforeEach(() => {
    hoisted.prebuilt = [{ id: 'small', name: 'Small', items: mkItems(SMALL, 'D') }]
    hoisted.named = []
    hoisted.typed = new Map()
    pb.__resetPressBoardForTests(); bv.__resetPressRenderForTests()
    if (typeof window.PointerEvent !== 'function') {
      vi.stubGlobal('PointerEvent', class extends MouseEvent {
        constructor(type, init = {}) { super(type, init); this.pointerType = init.pointerType || '' }
      })
    }
  })
  afterEach(() => { pb.__resetPressBoardForTests(); bv.__resetPressRenderForTests() })

  it('C1 drops it while the switch is still held; CONTROL: a press alone names its row', async () => {
    const store = makeStore('D0')
    const view = render(<HeldHost store={store} />)
    await waitFor(() => expect(view.container.querySelectorAll('[data-watch-sym]').length).toBe(SMALL))
    await act(async () => { await sleep(30) })
    hoisted.named.length = 0
    act(() => { pointer(row(view.container, 'D4'), { pointerType: 'mouse', button: 0 }) })
    await act(async () => { await sleep(60) })
    expect(hoisted.named, 'CONTROL: the press named its row after its paint').toEqual([['D0', 'D4']])
    hoisted.named.length = 0
    act(() => {
      pointer(row(view.container, 'D3'), { pointerType: 'mouse', button: 0 })
      fireEvent.click(row(view.container, 'D3'))
    })
    await act(async () => { await sleep(60) })
    expect(store.get(), 'NON-VACUITY: the switch is still held (the centre has not moved)').toBe('D0')
    expect(hoisted.named, 'the press drew its row after the click had come').toEqual([])
    expect(pb.pressBoardStats().clickDrop).toBe(1)
  })
})

describe('a slow device names a resting row sooner (pressBoard.slowPressDevice, ROW_HOVER_STILL_MS)', () => {
  beforeEach(() => {
    hoisted.prebuilt = [{ id: 'small', name: 'Small', items: mkItems(SMALL, 'D') }]
    hoisted.named = []
    hoisted.typed = new Map()
    hoisted.drawMs = 0
    pb.__resetPressBoardForTests(); bv.__resetPressRenderForTests()
    if (typeof window.PointerEvent !== 'function') {
      vi.stubGlobal('PointerEvent', class extends MouseEvent {
        constructor(type, init = {}) { super(type, init); this.pointerType = init.pointerType || '' }
      })
    }
  })
  afterEach(() => { vi.useRealTimers(); hoisted.drawMs = 0; pb.__resetPressBoardForTests(); bv.__resetPressRenderForTests() })
  // (real timers to mount; then the rest's clock is driven by hand: setTimeout and Date only, performance.now stays real)
  const mount = async () => {
    const store = makeStore('D0')
    const view = render(<Host store={store} />)
    await waitFor(() => expect(view.container.querySelectorAll('[data-watch-sym]').length).toBe(SMALL))
    await act(async () => { await sleep(1100) })        // (past ROW_HOVER_KEY_QUIET_MS of any earlier key)
    hoisted.named.length = 0
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    return view
  }
  const measured = (ms) => { bv.__resetPressRenderForTests(); for (let i = 0; i < bv.PRESS_RENDER_SAMPLES; i++) bv.notePressRenderCost(ms) }
  const enter = (el, x = 10, y = 10) => fireEvent.pointerOver(el, { bubbles: true, pointerType: 'mouse', clientX: x, clientY: y })
  const move = (el, x, y = 10) => fireEvent.pointerMove(el, { bubbles: true, pointerType: 'mouse', clientX: x, clientY: y })
  const tick = (ms) => act(() => { vi.advanceTimersByTime(ms) })

  it('R1 a mouse still on a row for ROW_HOVER_STILL_MS names it; CONTROL: a fast page (or an unmeasured one) waits the plain rest', async () => {
    const { ROW_HOVER_REST_MS, ROW_HOVER_STILL_MS } = await import('./Watchlists')
    expect(ROW_HOVER_STILL_MS).toBeLessThan(ROW_HOVER_REST_MS)
    const view = await mount()
    expect(pb.slowPressDevice(), 'an unmeasured page').toBe(false)
    act(() => { enter(row(view.container, 'D2')) })
    tick(ROW_HOVER_STILL_MS + 5)
    expect(hoisted.named, 'CONTROL: an unmeasured page waits the plain rest').toEqual([])
    tick(ROW_HOVER_REST_MS)
    expect(hoisted.named).toEqual([['D0', 'D2']])
    hoisted.named.length = 0
    measured(30)
    expect(pb.slowPressDevice()).toBe(false)
    act(() => { enter(row(view.container, 'D3')) })
    tick(ROW_HOVER_STILL_MS + 5)
    expect(hoisted.named, 'CONTROL: a fast page waits the plain rest').toEqual([])
    tick(ROW_HOVER_REST_MS)
    expect(hoisted.named).toEqual([['D0', 'D3']])
    hoisted.named.length = 0
    measured(pb.PRESS_RENDER_SLOW_MS + 30)
    expect(pb.slowPressDevice()).toBe(true)
    act(() => { enter(row(view.container, 'D5')) })
    tick(ROW_HOVER_STILL_MS - 5)
    expect(hoisted.named, 'not before the still rest').toEqual([])
    tick(10)
    expect(hoisted.named, 'a slow device names the still row before the plain rest').toEqual([['D0', 'D5']])
    expect(pb.pressBoardStats().restStill).toBe(1)
    expect(pb.pressBoardStats().restSlow).toBe(1)
  })

  it('R2 a move starts the still rest again (a jitter does not); a pointer that keeps moving takes the plain rest', async () => {
    const { ROW_HOVER_REST_MS, ROW_HOVER_STILL_MS, ROW_HOVER_STILL_PX } = await import('./Watchlists')
    const view = await mount()
    measured(pb.PRESS_RENDER_SLOW_MS + 30)
    const a = row(view.container, 'D3')
    act(() => { enter(a, 10) })
    tick(15)
    act(() => { move(a, 10 + ROW_HOVER_STILL_PX) })      // a real move: the still rest starts again
    tick(ROW_HOVER_STILL_MS - 5)
    expect(hoisted.named, 'the still rest counted from entering, not from the last move').toEqual([])
    act(() => { move(a, 10 + ROW_HOVER_STILL_PX + ROW_HOVER_STILL_PX - 1) })   // a jitter: no new start
    tick(10)
    expect(hoisted.named, 'a jitter started the still rest again').toEqual([['D0', 'D3']])
    hoisted.named.length = 0
    const b = row(view.container, 'D6')
    act(() => { enter(b, 10) })
    let t = 0, x = 10
    while (t + 10 < ROW_HOVER_REST_MS) { tick(10); t += 10; x += ROW_HOVER_STILL_PX * 2; act(() => { move(b, x) }) }
    expect(hoisted.named, 'a pointer moving across the row is not still').toEqual([])
    tick(ROW_HOVER_REST_MS - t + 1)
    expect(hoisted.named, 'the plain rest stands behind the still one').toEqual([['D0', 'D6']])
  })

  it('R3 the slow rest is rendered in its task and timed; CONTROL: a fast page rest is neither', async () => {
    const { ROW_HOVER_REST_MS } = await import('./Watchlists')
    const view = await mount()
    hoisted.drawMs = 8   // (the mocked name "draws" for 8 ms: a sample over PRESS_RENDER_NOOP_MS)
    measured(30)
    const f0 = hoisted.flushed
    act(() => { enter(row(view.container, 'D3')) })
    tick(ROW_HOVER_REST_MS + 5)
    expect(hoisted.named).toEqual([['D0', 'D3']])
    expect(hoisted.flushed - f0, 'CONTROL: a fast page rest is left at the timer priority').toBe(0)
    expect(bv.pressRenderStats().samples, 'CONTROL: and is no sample').toEqual(Array.from({ length: bv.PRESS_RENDER_SAMPLES }, () => 30))
    hoisted.named.length = 0
    measured(pb.PRESS_RENDER_SLOW_MS + 30)
    act(() => { enter(row(view.container, 'D5')) })
    tick(ROW_HOVER_REST_MS + 5)
    expect(hoisted.named).toEqual([['D0', 'D5']])
    expect(hoisted.flushed - f0, 'the slow rest rendered in its task (flushSync)').toBeGreaterThan(0)
    const s = bv.pressRenderStats().samples
    expect(s.length, 'the slow rest is a sample of the budget').toBe(bv.PRESS_RENDER_SAMPLES)
    expect(s[s.length - 1]).toBeGreaterThanOrEqual(hoisted.drawMs)
  })

  it('R4 a big board stages a still row at ROW_HOVER_STILL_MS on a fast page; CONTROL: a board of 3 waits the plain rest, and a moving pointer stages nothing early', async () => {
    const { ROW_HOVER_REST_MS, ROW_HOVER_STILL_MS, ROW_HOVER_STILL_PX } = await import('./Watchlists')
    const offs = []
    const charts = (n) => { for (let i = 0; i < n; i++) offs.push(pb.registerPressChart(() => 'D0')) }
    try {
      const view = await mount()
      measured(30)
      expect(pb.slowPressDevice(), 'a fast page').toBe(false)
      charts(pb.PRESS_RENDER_MAX_CHARTS)
      act(() => { enter(row(view.container, 'D2')) })
      tick(ROW_HOVER_STILL_MS + 5)
      expect(hoisted.named, 'CONTROL: a board of 3 waits the plain rest').toEqual([])
      tick(ROW_HOVER_REST_MS)
      expect(hoisted.named).toEqual([['D0', 'D2']])
      hoisted.named.length = 0
      charts(5)   // a board of 8
      act(() => { enter(row(view.container, 'D3')) })
      tick(ROW_HOVER_STILL_MS - 5)
      expect(hoisted.named, 'not before the still rest').toEqual([])
      tick(10)
      expect(hoisted.named, 'a big board stages the still row before the plain rest').toEqual([['D0', 'D3']])
      expect(pb.stagedRowFor('D0')).toBe('D3')
      expect(hoisted.steps, 'the rest draws nothing in its own task').toBe(0)
      hoisted.named.length = 0
      const b = row(view.container, 'D6')
      act(() => { enter(b, 10) })
      let t = 0, x = 10
      while (t + 10 < ROW_HOVER_REST_MS) { tick(10); t += 10; x += ROW_HOVER_STILL_PX * 2; act(() => { move(b, x) }) }
      expect(hoisted.named, 'a pointer moving across the row stages nothing early').toEqual([])
      tick(ROW_HOVER_REST_MS - t + 1)
      expect(hoisted.named, 'the plain rest stands behind the still one').toEqual([['D0', 'D6']])
    } finally { for (const off of offs) off() }
  })

  it('R5 a big board\'s still row is prepared at once and its bars asked at the rest; CONTROL: a slow device keeps the quiet steps', async () => {
    const { ROW_HOVER_STILL_MS, ROW_PRESS_INTENT } = await import('./Watchlists')
    const offs = []
    const charts = (n) => { for (let i = 0; i < n; i++) offs.push(pb.registerPressChart(() => 'D0')) }
    try {
      const view = await mount()
      measured(30)
      charts(8)
      hoisted.warms.length = 0
      act(() => { enter(row(view.container, 'D3')) })
      tick(ROW_HOVER_STILL_MS + 5)
      expect(pb.stagedRowFor('D0')).toBe('D3')
      expect(pb.rowPrepPrompt(), 'the still row\'s queue runs at once, one chart per task').toBe(true)
      expect(hoisted.warms.filter(([s, , o]) => s === 'D3' && o === ROW_PRESS_INTENT).length, 'its bars are asked at the rest, undebounced').toBeGreaterThan(0)
      expect(hoisted.steps, 'the rest draws nothing in its own task').toBe(0)
      // CONTROL: a measured slow device stages the row on its still rest, with the input-quiet steps
      pb.cancelRowPrep()
      measured(pb.PRESS_RENDER_SLOW_MS + 40)
      expect(pb.slowPressDevice()).toBe(true)
      act(() => { enter(row(view.container, 'D5')) })
      tick(ROW_HOVER_STILL_MS + 5)
      expect(pb.stagedRowFor('D0'), 'NON-VACUITY: the slow rest staged its row').toBe('D5')
      expect(pb.rowPrepPrompt(), 'a slow device keeps the input-quiet steps').toBe(false)
    } finally { for (const off of offs) off() }
  })
})

