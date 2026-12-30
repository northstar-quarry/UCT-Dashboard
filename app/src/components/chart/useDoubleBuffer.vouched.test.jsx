// (2026-12-29) A CHART SHOWN ON A WITNESS'S WORD (`uct.press.vouch`, data/barStore/heldVouch.js) IS THE SAME CHART WHATEVER THE OTHER
// PRESS SWITCHES ARE: `uct.press.samePicture`, `uct.press.samePictureWide` (chart/samePicture) and `uct.press.ownDraw`
// (chart/pressBoard). They say WHICH chart shows the store's rows: the hidden one, although the store holds other rows by now,
// or the shown one, drawn again. The witness says WHETHER those rows may be shown at all before the server is asked.
// The real handoff, double buffer, store, facade and rule; the server and the device are one market told twice
// (data/barStore/testing/quietMarket). The layers' charts are a stand-in that draws what the store's hook hands it.
// THE PRESS: 10:46, a name that last traded at 10:21, so the page's copy lacks the candle now forming. A resting mouse named the
// row and its hidden chart drew the device's copy; then the server's answer to a list's warm landed: the same candles in
// view and other rows elsewhere (regular hours: the pre- and post-market; extended hours: one a thousand rows back).
//   VB1 each switch by itself, all of them, and the click before and after the hidden chart drew the answer: shown in the click,
//       with the answer's candles in view, and none of them changes after it. CONTROL: how each click showed it
//   VB2 all on, the hidden chart drew an older candle otherwise: the click shows the store's candles, never the hidden chart's
//   VB3 all on and no hidden chart: with a witness's word the copy is shown in the click; one nobody vouches for is held for the
//       answer, and so is one the device knows a later trade of
import React from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const S = vi.hoisted(() => ({ store: null, pf: null, frames: [] }))
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { S.frames.push(fn); return () => { const i = S.frames.indexOf(fn); if (i >= 0) S.frames.splice(i, 1); return true } } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('./engine/serverCompute', () => ({ columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {} }))
vi.mock('../../data/barStore/index', async (orig) => ({ ...(await orig()), getBarStore: () => S.store }))
vi.mock('../../data/barStore/prefetch', async (orig) => {
  const m = await orig()
  const mine = {}   // (every door of the facade, over THIS test's store, switch and device)
  for (const [k, f] of Object.entries(m)) if (typeof f === 'function' && !k.startsWith('create')) mine[k] = (...a) => (typeof S.pf?.[k] === 'function' ? S.pf[k](...a) : f(...a))
  return { ...m, ...mine }
})

const { createBarStore } = await import('../../data/barStore/index')
const { createPrefetch } = await import('../../data/barStore/prefetch')
const { createHeldVouch } = await import('../../data/barStore/heldVouch')
const { useBarSnapshot } = await import('../../data/barStore/useBarSnapshot')
const { legacyBars } = await import('../../data/barStore/adapter')
const { ACTION } = await import('../../data/barStore/types')
const { fakeCandle, fakePrices } = await import('../../data/barStore/testing/fakeFeeds')
const { et, steady, answerOf, wordOf, rowsOf } = await import('../../data/barStore/testing/quietMarket')
const { default: useSymbolHandoff } = await import('../../hooks/useSymbolHandoff')
const { useDoubleBuffer, __endProofTaskForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const { BoardVisibilityContext, noteBoardInput, hasPendingCurrent, __resetHiddenFeedForTests, __resetPressRenderForTests } = await import('./boardVisibility')
const { noteMemberView } = await import('./paintLog')
const { isRthBar } = await import('./barTime')
const { samePictureStats, samePictureWhy } = await import('./samePicture')
const sw = await import('./pressSwitch')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const pb = await import('./pressBoard')
const { memClear } = await import('../../utils/barsMemCache')
const { setViewShowExtended } = await import('../../utils/viewSession')
const { _resetExtHours } = await import('../../data/deviceStore/extHours')

const FRI = '2026-11-20'
const DAYS = []   // the ten sessions up to FRI
for (let ms = Date.UTC(2026, 10, 20); DAYS.length < 10; ms -= 86_400_000) { const d = new Date(ms); if (d.getUTCDay() % 6) DAYS.unshift(d.toISOString().slice(0, 10)) }
/** A trade every five minutes of every day's extended hours; FRI's end at `last`. */
const quietSince = (...last) => DAYS.flatMap((d) => steady(et(d, 4, 1), d === FRI ? et(FRI, ...last) : et(d, 19, 56), 5))
const FAR_BACK = 1000
const ANSWERED = et(FRI, 10, 46, 15)
const HOVERED = ANSWERED - 0.2   // (within PRESS_BUSY_WINDOW_MS)

let page = null
const settings = { look: 1 }
const Layer = React.memo(function Layer({ i, sym, report }) {
  const key = chartKeyFor({ sym, resolvedTf: '5', showExtended: page.ext, replayCutoff: null, hasOverride: false })
  const snap = useBarSnapshot(key, { store: S.store, session: page.ext ? 'eth' : 'rth', wake: 'base' })
  const bars = snap?.bars?.length ? legacyBars(snap, '5') : null
  React.useLayoutEffect(() => {
    page.drawn[i] = { sym, bars }
    if (sym && bars) report({ sym, tf: '5', ext: page.ext, bars, cutoff: null, rowsBack: 200, drawingsFrom: () => Infinity, labelRows: () => 12, heldRows: () => Infinity, panesStand: () => true, prevDayStands: () => true })
  })
  return null
})
const SCOPE = {}
function Widget({ want }) {
  const sym = useSymbolHandoff(want, '5', { showExtended: page.ext, member: page.member })
  const v = useDoubleBuffer({ eligible: true, sym, tf: '5', settings, cutoff: null, scope: SCOPE, member: page.member, parentVis: null, panes: () => page.panes, layerEls: () => [] })
  React.useLayoutEffect(() => { page.v = v })
  return <>{v.syms.map((s, i) => (s == null ? null : (
    <BoardVisibilityContext.Provider key={i} value={v.handles[i]}><Layer i={i} sym={s} report={v.reporters[i]} /></BoardVisibilityContext.Provider>
  )))}</>
}

const go = (to) => act(async () => { await vi.advanceTimersByTimeAsync(Math.max(0, to * 1000 - Date.now())) })
const paint = () => act(() => { for (const f of S.frames.splice(0)) f() })
const cells = (rows) => rows.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v])
/** What the member sees of `rows`: the newest 300 of the view's session. */
const inView = (rows) => cells(rows.filter((b) => page.ext || isRthBar(b.t)).slice(-300))
const shown = () => page.drawn[page.v.front]
const hiddenOn = (sym) => [0, 1, 2].find((i) => i !== page.v.front && page.v.syms[i] === sym)

/** One page with AAA on screen. `mode`: the vouch's switch (null: off); `heard`: trades of QQ the device alone knows. The server keeps
 *  QQ's requests until `page.server.open()`. */
async function start({ ext, mode = 'device', same = true, wide = true, own = true, trades = quietSince(10, 21), heard = [] }) {
  vi.setSystemTime(et(FRI, 10, 45, 30) * 1000)
  _resetExtHours({ on: ext, account: ext })
  setViewShowExtended(ext)
  sw.__setPressSamePictureForTests(same); sw.__setPressSamePictureWideForTests(wide); sw.__setPressOwnDrawForTests(own)
  const market = { AAA: quietSince(10, 41), QQ: trades }
  const server = {}   // (it keeps QQ's requests while shut)
  server.shut = () => { server.gate = new Promise((resolve) => { server.open = resolve }) }
  server.shut()
  const meta = { frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000, rows: 1000 }
  page = { ext, member: {}, drawn: [], v: null, server, trades, panes: [0, 1, 2].map(() => ({ focus: () => {}, viewDo: () => {}, getDateMeta: () => meta })) }
  noteMemberView(page.member, 80, { tf: '5' })
  S.store = createBarStore({
    request: async (url) => {
      const sym = /^\/api\/bars\/(\w+)/.exec(String(url))?.[1]
      if (!sym) throw new Error('not in this rail')
      if (sym === 'QQ') await server.gate
      return answerOf(sym, market[sym], '5', Math.floor(Date.now() / 1000))
    },
    history: null, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => false, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
    io: { memPeekEntry: () => null, idbGet: async () => null, idbGetHistoryEntry: async () => null, memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {} },
  })
  S.pf = createPrefetch({
    store: S.store, tickerMeta: () => {}, extended: () => ext,
    heldVouch: (deps) => (mode ? createHeldVouch({ ...deps, mode, source: () => ({ tails: async (syms, slot) => syms.map((s) => wordOf([...market[s], ...(s === 'QQ' ? heard : [])], slot, et(FRI, 10, 46))) }), makeChannel: () => null }) : null),
  })
  page.key = chartKeyFor({ sym: 'QQ', resolvedTf: '5', showExtended: ext, replayCutoff: null, hasOverride: false })
  nf.publishScanNeighbors('AAA', ['CCC'], [])
  page.h = render(<Widget want="AAA" />)
  await go(HOVERED)
  paint()
  expect(shown()?.sym, 'NON-VACUITY: AAA is drawn').toBe('AAA')
}
/** The device's copy of QQ (`rows`) is in the store. */
function deviceCopy(rows) {
  S.store.registry.acquire(page.key)
  act(() => { S.store.registry.dispatch(page.key, { type: ACTION.DEVICE_HIT, key: page.key, gen: S.store.registry.getSnapshot(page.key).gen, payload: { sym: 'QQ', bars: rows, saved_at: Date.now() - 60_000, through: et(FRI, 10, 46), eth: page.ext } }) })
}
/** A resting mouse names QQ: its hidden chart draws the device's copy, all in one long frame of the page. */
function hover() {
  act(() => { nf.publishTypedNext('AAA', 'QQ', { row: true }) })
  const s = hiddenOn('QQ')
  expect(page.drawn[s]?.sym, 'NON-VACUITY: a hidden chart drew QQ').toBe('QQ')
  const end = performance.now() + 1
  pb.__takeLongFramesForTests([{ startTime: end - 60, duration: 60, scripts: [{ startTime: end - 30, duration: 30 }] }])
  return s
}
/** The server's answer to a list's warm of QQ lands, while the mouse moves; the device is asked about the copy right then. */
async function answered() {
  await go(ANSWERED)
  act(() => { noteBoardInput(); S.pf.prefetch([page.key], { priority: 'urgent' }); page.server.open() })
  await go(ANSWERED + 0.02)
  expect(S.store.peek(page.key)?.restSeen, 'NON-VACUITY: the server answered').toBe(true)
  page.server.shut()
}
const who = () => S.pf.vouchedBy('QQ', '5', { showExtended: page.ext, ending: true })
const click = () => act(() => { __endProofTaskForTests(); page.h.rerender(<Widget want="QQ" />) })
const how = () => ({ ...db.doubleBufferStats().why, same: samePictureStats().let, ownDraw: db.doubleBufferStats().ownDraw.ready })

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', () => new Promise(() => {}))
  memClear()
  S.frames.length = 0
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests(); pb.__resetPressBoardForTests(); __resetHiddenFeedForTests(); __resetPressRenderForTests(); __endProofTaskForTests()
})
afterEach(() => {
  cleanup()
  S.store?.dispose()
  S.store = null; S.pf = null; page = null
  nf.__setNeighborFramesForTests(null)
  sw.__setPressSamePictureForTests(null); sw.__setPressSamePictureWideForTests(null); sw.__setPressOwnDrawForTests(null)
  pb.__resetPressBoardForTests(); __endProofTaskForTests(); _resetExtHours(); setViewShowExtended(false)
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const VIEWS = [['regular hours', false], ['extended hours', true]]
/** What the device holds: the regular hours alone, or (extended hours) every row but one, FAR_BACK rows from the newest. */
const devicePack = (ext) => (ext ? rowsOf(page.trades, '5').filter((_, i, a) => i !== a.length - FAR_BACK) : rowsOf(page.trades, '5', { rth: true }))

describe.each(VIEWS)('a chart shown on the device\'s word, %s', (_, ext) => {
  it.each([
    ['no other switch', { same: false, wide: false, own: false }, true, { stale: 1, same: 0, ownDraw: 0 }],
    ['the same picture', { same: !ext, wide: ext, own: false }, true, { flip: 1, same: 1, ownDraw: 0 }],
    ['a hover\'s own drawing', { same: false, wide: false }, true, { flip: 1, same: 0, ownDraw: 1 }],
    ['all of them', {}, true, { flip: 1, same: 0, ownDraw: 1 }],
    ['all of them, the click before the next frame', {}, false, { flip: 1, same: 1, ownDraw: 0 }],
  ])('VB1 %s: in the click, with the answer\'s candles, and none changes after', async (_name, on, frame, by) => {
    await start({ ext, ...on })
    deviceCopy(devicePack(ext))
    const s = hover()
    await answered()
    if (frame) paint()
    expect(hasPendingCurrent(page.v.handles[s]), 'does the hidden chart still wait to draw the answer').toBe(!frame || on.own === false)
    expect(who(), 'NON-VACUITY: the copy lacks a candle, and only the witness says that none is missing').toBe('device')
    const answer = answerOf('QQ', page.trades, '5', Math.floor(ANSWERED)).bars
    click()
    const first = shown()
    expect(first.sym, 'the click waited').toBe('QQ')
    expect(inView(first.bars)).toEqual(inView(answer))
    expect(how()).toEqual(by)
    paint()
    await go(ANSWERED + 2)
    paint()
    expect(shown().sym).toBe('QQ')
    expect(cells(shown().bars), 'the whole answer is drawn soon after, with no other answer').toEqual(cells(answer))
    page.server.open()
    await go(ANSWERED + 10)
    paint()
    expect(inView(shown().bars), 'a candle changed after the first picture').toEqual(inView(first.bars))
    expect(cells(shown().bars)).toEqual(cells(answer))
  })

  it('VB2 the hidden chart drew an older candle otherwise: the store\'s candles, not its', async () => {
    await start({ ext })
    const rows = devicePack(ext)
    const k = rows.length - 1 - 4
    deviceCopy(rows.map((b, i) => (i === k ? { ...b, h: b.h + 0.5, c: b.c + 0.5 } : b)))
    hover()
    await answered()
    expect(who(), 'NON-VACUITY: the newest candles agree, so the witness speaks').toBe('device')
    click()
    const answer = answerOf('QQ', page.trades, '5', Math.floor(ANSWERED)).bars
    expect(shown().sym, 'the click waited').toBe('QQ')
    expect(inView(shown().bars)).toEqual(inView(answer))
    expect(how()).toEqual({ stale: 1, same: 0, ownDraw: 0 })
    expect(samePictureWhy()).toEqual({ price: 1 })
  })
})

describe.each(VIEWS)('VB3 all switches on and no hidden chart of the row, %s', (_, ext) => {
  it.each([
    ['the device\'s word: shown', { mode: 'device' }, 'QQ', 'device'],
    ['the server\'s own proof: shown', { mode: 'server' }, 'QQ', 'server'],
    ['the vouch is off: held', { mode: null }, 'AAA', null],
    ['the device knows a later trade, whatever the server\'s proof says: held', { mode: '1', heard: [[et(FRI, 10, 42), 12.5]] }, 'AAA', null],
  ])('%s', async (_name, given, on, word) => {
    await start({ ext, ...given })
    await answered()
    expect(who()).toBe(word)
    click()
    expect(shown().sym).toBe(on)
  })
})
