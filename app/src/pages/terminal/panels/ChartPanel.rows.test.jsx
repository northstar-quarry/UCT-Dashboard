/**
 * A Terminal list's ticker is drawn ahead by the charts its click would switch (2026-12-28). A click there sends the ticker to the list's
 * group; the chart's hidden layer could be on it already only if somebody named it, and only the command line did. The lists' half is
 * components/terminal/useLoadingRows (one pair of ears on a panel's body), the chart's half ChartPanel's `rows` (chart/useRowPress), and
 * chart/soloPrime.js joins them. What is asserted is what the hidden layer reads: doubleBuffer.nextShadowSym of the ticker the chart is on.
 * (TerminalShell.realChart.test.jsx has the flip itself, with the real shell and chart.)
 *   P1 the ticker a mouse rests on is next, and its bars are asked for on every timeframe the group's charts show, once each
 *   P2 the press: next after its own paint; the click ends a drawing its press had asked for that has not begun
 *   P3 a mouse drawn across the list, a finger, a right press, a row a wheel turn left under a still pointer: nothing
 *   P4 a list of another group speaks to that group's charts alone, and one whose group no chart follows to none
 *   P5 a coin is next too, and its bars are not asked for the stocks' way
 *   P6 its switch off, or no chart left on the board: nothing
 *   P7 the name goes once the chart is on the ticker
 *   P9 the hidden chart is built in an idle moment, on a ticker nobody named, and the first ticker the mouse rests on only redraws it; not with the
 *      switch off, and never on the ticker shown
 *   P8 a list that draws its own button for a ticker says which one on it, as the shared cell does
 * Mutation proof: the handlers not spread -> P1 to P5 red; the lane not registered -> P1, P2 red; `asked` ignored -> P4 red; one lane's own
 * timeframe for all -> P1 red; clickCame not called -> P2 red; the coin's rule dropped -> P5 red; the switch ignored, the unregister
 * dropped -> P6 red; `shown` not handed on -> P7 red; `data-loads` off one list's button -> P8 red; the chart not built ahead -> P9 red;
 * its ticker left standing -> P9 red; the ticker shown not looked at -> P9 red.
 */
import fs from 'node:fs'
import path from 'node:path'
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const st = vi.hoisted(() => ({ warmed: [], built: 0 }))
const SETTINGS = vi.hoisted(() => ({ look: 1 }))
vi.mock('../../../lib/cryptoPairs', async (orig) => ({ ...(await orig()), useCryptoPair: () => null }))
vi.mock('./marketRead', async (orig) => ({ ...(await orig()), useMarketRead: () => ({ body: null }) }))
vi.mock('../../../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../../data/deviceStore/switch', async (orig) => ({ ...(await orig()), deviceStoreEnabled: () => true }))
vi.mock('../../../components/chart/paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../../data/barStore/prefetch', async (orig) => ({
  ...(await orig()),
  heldRows: () => 5000, deepPending: () => false, lakePending: () => false, deepUnavailable: () => false, historyComplete: () => true,
  deviceHold: () => null, savedHold: () => null, heldPaints: () => true, peekDisplayable: () => true, holdsBars: () => true,
  deepJoinedFor: () => Promise.resolve(), lakeJoined: () => Promise.resolve(),
  warmTypedSymbol: () => Promise.resolve('network'), prepareTypedDaily: () => Promise.resolve('current'),
  warmTypedCandidates: () => null, deviceWarm: () => Promise.resolve(false),
  prepareDailyForDisplay: () => Promise.resolve('current'), prepareForDisplay: () => Promise.resolve('current'), prefetchBarsToIDB: () => {},
}))
vi.mock('../../../utils/barsWarm', async (orig) => ({ ...(await orig()), prefetchBarOnIntent: (sym, tf) => { st.warmed.push(`${sym} ${tf}`) } }))
vi.mock('../../../components/chart/engine/serverCompute', () => ({ columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {} }))
vi.mock('../../../hooks/usePreferences', async (orig) => ({ ...(await orig()), default: () => ({ prefs: { chart_settings: SETTINGS } }) }))
vi.mock('../../../components/StockChart', async () => {
  const { useState } = await import('react')
  return { default: function Chart(p) { useState(() => { st.built += 1 }); return <div data-testid="chart">{p.sym}</div> } }
})

import ChartPanel from './ChartPanel'
import PanelSymbol from '../../../components/terminal/PanelSymbol'
import useLoadingRows from '../../../components/terminal/useLoadingRows'
import { PanelLinkContext, PanelListContext } from '../../../components/terminal/terminalPanel'
import { soloRowClicked } from '../../../components/chart/soloPrime'
import { __setListPressForTests } from '../../../components/chart/listPressSwitch'
import { nextShadowSym, __setDoubleBufferForTests } from '../../../components/chart/doubleBuffer'
import { __resetScanForTests, __setNeighborFramesForTests, typedNextFor } from '../../../components/chart/neighborFrames'
import { __resetPressBoardForTests, pressBoardStats } from '../../../components/chart/pressBoard'
import { __resetPressRenderForTests } from '../../../components/chart/boardVisibility'
import { __resetPressClockForTests } from '../../../lib/pressClock'
import { ROW_HOVER_WARM_MS } from '../../../components/chart/useRowAsk'

const LIST = Object.freeze({ run: () => soloRowClicked() })
function List({ id, on, tickers = ['AMD', 'ARM', 'AVGO', 'BTCUSD'] }) {
  const ears = useLoadingRows(on)
  return <div data-testid={id} {...ears}><PanelListContext.Provider value={LIST}><PanelLinkContext.Provider value={on}>{tickers.map((t) => <PanelSymbol key={t} sym={t} />)}</PanelLinkContext.Provider></PanelListContext.Provider></div>
}
const settle = (ms) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const row = (list, t) => screen.getByTestId(list).querySelector(`[data-testid="panel-symbol-${t}"]`)
const pointer = (type, el, init = {}) => {   // (jsdom's pointer events may carry no type of pointer of their own)
  const e = createEvent[type](el, { bubbles: true, button: 0, clientX: 40, clientY: 40, ...init })
  for (const [k, v] of Object.entries({ pointerType: 'mouse', button: 0, ...init })) if (e[k] !== v) Object.defineProperty(e, k, { value: v })
  act(() => { fireEvent(el, e) })
}
const rest = async (el, init) => { pointer('pointerOver', el, init); await settle(ROW_HOVER_WARM_MS + 60) }

beforeEach(() => {
  st.warmed.length = 0; localStorage.clear()
  __setNeighborFramesForTests(true); __resetScanForTests(); __setDoubleBufferForTests(true); __resetPressBoardForTests(); __resetPressRenderForTests(); __resetPressClockForTests()
  __setListPressForTests('terminal', null)
})
afterEach(async () => { await settle(20); cleanup(); __setNeighborFramesForTests(null); __setDoubleBufferForTests(null); __setListPressForTests('terminal', null) })

const board = async (rest) => { const r = render(<><ChartPanel sym="NVDA" tf="D" /><List id="a" on="NVDA" />{rest}</>); await settle(30); return r }

describe("a Terminal list's ticker, before its click", () => {
  test('P1 the one a mouse rests on is what the chart draws ahead', async () => {
    await board(<ChartPanel sym="NVDA" tf="W" />)
    await rest(row('a', 'ARM'))
    expect(nextShadowSym('NVDA')).toBe('ARM')
    expect(st.warmed.sort(), 'both charts are on it').toEqual(['ARM D', 'ARM W'])
  })

  test('P2 the one a press goes down on, once that press has painted; a click that comes first ends it', async () => {
    await board()
    pointer('pointerDown', row('a', 'AVGO'))
    expect(typedNextFor('NVDA'), 'never in the press itself').toBe(null)
    await settle(60)
    expect(nextShadowSym('NVDA')).toBe('AVGO')
    pointer('pointerDown', row('a', 'AMD'))
    act(() => { fireEvent.click(row('a', 'AMD')) })
    expect(pressBoardStats().clickDrop).toBe(1)
  })

  test('P3 not one a mouse crosses, a finger or a right press is on, or a wheel turn left under a still pointer', async () => {
    await board()
    for (const t of ['AMD', 'ARM']) { pointer('pointerOver', row('a', t)); await settle(20) }
    pointer('pointerOut', row('a', 'ARM'), { relatedTarget: document.body })
    await settle(ROW_HOVER_WARM_MS + 60)
    await rest(row('a', 'AVGO'), { pointerType: 'touch' })
    pointer('pointerDown', row('a', 'AVGO'), { pointerType: 'touch' })
    pointer('pointerDown', row('a', 'AVGO'), { button: 2 })
    await settle(60)
    pointer('pointerOut', row('a', 'AVGO'), { relatedTarget: document.body })
    act(() => { window.dispatchEvent(new Event('wheel')) })
    await rest(row('a', 'AMD'))
    expect([typedNextFor('NVDA'), st.warmed]).toEqual([null, []])
    await rest(row('a', 'ARM'), { clientY: 90 })   // CONTROL: the pointer moved onto this one
    expect([typedNextFor('NVDA'), st.warmed]).toEqual(['ARM', ['ARM D']])
  })

  test("P4 a list speaks to its own group's charts", async () => {
    await board(<><ChartPanel sym="SPY" tf="60" /><List id="b" on="SPY" /><List id="c" on="QQQ" /></>)
    await rest(row('b', 'ARM'))
    expect([nextShadowSym('SPY'), nextShadowSym('NVDA'), st.warmed]).toEqual(['ARM', null, ['ARM 60']])
    st.warmed.length = 0
    await rest(row('c', 'AMD'))
    pointer('pointerDown', row('c', 'AMD'))
    await settle(60)
    expect([typedNextFor('QQQ'), typedNextFor('NVDA'), st.warmed], 'no chart is on that group').toEqual([null, null, []])
  })

  test('P5 a coin too, its bars left to its own way of asking', async () => {
    await board()
    await rest(row('a', 'BTCUSD'))
    expect([nextShadowSym('NVDA'), st.warmed]).toEqual(['BTCUSD', []])
  })

  test('P6 with its switch off, or no chart left on the board, none', async () => {
    __setListPressForTests('terminal', false)
    const { rerender } = await board()
    await rest(row('a', 'ARM'))
    pointer('pointerDown', row('a', 'ARM'))
    await settle(60)
    expect([typedNextFor('NVDA'), st.warmed]).toEqual([null, []])
    cleanup(); __setListPressForTests('terminal', null); __resetPressClockForTests()
    const on = await board()
    on.rerender(<><List id="a" on="NVDA" /></>)
    await settle(20)
    await rest(row('a', 'ARM'))
    expect([typedNextFor('NVDA'), st.warmed]).toEqual([null, []])
    expect(rerender).toBeTruthy()
  })

  test('P7 the name goes once the chart is on it', async () => {
    const { rerender } = await board()
    await rest(row('a', 'ARM'))
    expect(typedNextFor('NVDA')).toBe('ARM')
    rerender(<><ChartPanel sym="ARM" tf="D" /><List id="a" on="ARM" /></>)
    await settle(60)
    expect(screen.getAllByTestId('chart').some((c) => c.textContent === 'ARM')).toBe(true)
    expect(typedNextFor('NVDA')).toBe(null)
  })

  test('P9 the chart ahead is built before anything is named', async () => {
    const idle = []
    window.requestIdleCallback = (fn) => { idle.push(fn); return 1 }
    window.cancelIdleCallback = () => {}
    const rests = async () => { await act(async () => { for (const fn of idle.splice(0)) fn() }); await settle(400) }
    const drawn = () => screen.getAllByTestId('chart').map((c) => c.textContent)
    try {
      st.built = 0
      await board()
      await settle(300)
      expect(drawn(), 'the browser has not been idle').toEqual(['NVDA'])
      await rests()
      expect(drawn().sort(), 'two charts, and nobody named the second').toEqual(['NVDA', 'SPY'])
      expect([nextShadowSym('NVDA'), st.built], 'its ticker is gone again').toEqual([null, 2])
      await rest(row('a', 'ARM'))
      await settle(200)
      expect(drawn().sort()).toEqual(['ARM', 'NVDA'])
      expect(st.built, 'redrawn, not built').toBe(2)
      cleanup(); idle.length = 0
      render(<ChartPanel sym="SPY" tf="D" />)
      await settle(30); await rests()
      expect(drawn().sort()).toEqual(['QQQ', 'SPY'])
      cleanup(); idle.length = 0
      __setListPressForTests('terminal', false)
      await board(); await rests()
      expect(drawn()).toEqual(['NVDA'])
    } finally { delete window.requestIdleCallback; delete window.cancelIdleCallback }
  })

  test('P8 every list with a button of its own says which ticker it loads', () => {
    const dir = path.join(process.cwd(), 'src/pages/terminal/panels')
    const buttons = fs.readdirSync(dir).filter((f) => f.endsWith('.jsx') && !f.includes('.test.'))
      .flatMap((f) => (fs.readFileSync(path.join(dir, f), 'utf8').match(/<button\b[^\n]*(?:\b(?:load|onLoad)\(r\.sym\)|onRun\?\.\(`\$\$\{r\.sym\}`)[^\n]*/g) || []).map((b) => [f, b]))
    expect(buttons.length, 'NON-VACUITY: movers, watchlist, alerts, RRG, IMOV').toBeGreaterThanOrEqual(5)
    expect(buttons.filter(([, b]) => !b.includes('data-loads={r.sym}')).map(([f]) => f)).toEqual([])
  })
})
