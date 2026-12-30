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
 *   P9 the hidden chart is built on a ticker nobody named, once this chart has reported drawing its bars and the browser has been idle after that, not
 *      before; the first ticker the mouse rests on only redraws it; not with the switch off, and never on the ticker shown
 *   P11 a chart that draws nothing is waited for LAYER_WAIT_MAX_MS and no longer; a new security waits for its own idle moment
 *   P10 two charts on one security: neither is built before both have drawn, then both are; one that leaves is not waited for, and one with no
 *      hidden layer to spare is not either
 *   P8 a list that draws its own button for a ticker says which one on it, as the shared cell does
 * Mutation proof: the handlers not spread -> P1 to P5 red; the lane not registered -> P1, P2 red; `asked` ignored -> P4 red; one lane's own
 * timeframe for all -> P1 red; clickCame not called -> P2 red; the coin's rule dropped -> P5 red; the switch ignored, the unregister
 * dropped -> P6 red; `shown` not handed on -> P7 red; `data-loads` off one list's button -> P8 red; the chart not built ahead -> P9 red;
 * its ticker left standing -> P9 red; the ticker shown not looked at -> P9 red; built without waiting for the report, or on a report with no bars ->
 * P9 red; a report in the first commit lost -> P9 red; the ticker gone
 * with the first chart built, given once one has drawn, or a chart with no layer waited for -> P10 red.
 */
import fs from 'node:fs'
import path from 'node:path'
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const st = vi.hoisted(() => ({ warmed: [], built: 0, drew: [], atOnce: false }))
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
  const { useContext, useLayoutEffect, useState } = await import('react')
  const { LayerPaintContext } = await import('../../../components/chart/layerPaint')
  // (it reports a pass when a test says so: `drew`, or `atOnce`, in its first commit)
  return { default: function Chart(p) {
    const report = useContext(LayerPaintContext)
    useState(() => { st.built += 1 })
    useLayoutEffect(() => { if (st.atOnce) report?.({ sym: p.sym, tf: p.tf, bars: [{ t: 1 }] }) }, [])
    st.drew = st.drew.filter((c) => c.report !== report).concat({ sym: p.sym, tf: p.tf, report })
    return <div data-testid="chart">{p.sym}</div>
  } }
})

import ChartPanel, { TERMINAL_SHADOW_SCOPE } from './ChartPanel'
import PanelSymbol from '../../../components/terminal/PanelSymbol'
import useLoadingRows from '../../../components/terminal/useLoadingRows'
import { PanelLinkContext, PanelListContext } from '../../../components/terminal/terminalPanel'
import { soloRowClicked } from '../../../components/chart/soloPrime'
import { __setListPressForTests } from '../../../components/chart/listPressSwitch'
import { LAYER_WAIT_MAX_MS } from '../../../components/chart/layerAhead'
import { nextShadowSym, shadowsHeld, __setDoubleBufferForTests } from '../../../components/chart/doubleBuffer'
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
  st.warmed.length = 0; st.drew = []; st.atOnce = false; localStorage.clear()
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

  describe('the chart ahead, before anything is named', () => {
    const idle = []
    beforeEach(() => { idle.length = 0; st.built = 0; window.requestIdleCallback = (fn) => idle.push(fn); window.cancelIdleCallback = () => {} })
    afterEach(() => { delete window.requestIdleCallback; delete window.cancelIdleCallback })
    const rests = async (ms = 400) => { await act(async () => { for (const fn of idle.splice(0)) fn() }); await settle(ms) }
    const drew = async (sym, tf = 'D', bars = [{ t: 1 }]) => {
      const c = st.drew.find((x) => x.sym === sym && x.tf === tf)
      await act(async () => { c.report({ sym, tf, bars }) })
    }
    const drawn = () => screen.getAllByTestId('chart').map((c) => c.textContent).sort()

    test('P9 it is built once this chart has drawn and the browser is idle', async () => {
      await board()
      await rests(); await rests()
      expect(drawn(), 'idle, and this chart has drawn nothing').toEqual(['NVDA'])
      await drew('NVDA', 'D', [])
      await rests()
      expect(drawn(), 'a pass with no bars is no paint').toEqual(['NVDA'])
      await drew('NVDA')
      await settle(300)
      expect(drawn(), 'drawn, and not idle since').toEqual(['NVDA'])
      await rests()
      expect(drawn(), 'two charts, and nobody named the second').toEqual(['NVDA', 'SPY'])
      expect([nextShadowSym('NVDA'), st.built], 'its ticker is gone again').toEqual([null, 2])
      await rest(row('a', 'ARM'))
      await settle(200)
      expect(drawn()).toEqual(['ARM', 'NVDA'])
      expect(st.built, 'redrawn, not built').toBe(2)
    })

    test('P9 not on the ticker shown, and not with its switch off', async () => {
      st.atOnce = true // (its bars in memory: drawn in its first commit)
      render(<ChartPanel sym="SPY" tf="D" />)
      await settle(30); await rests()
      expect(drawn()).toEqual(['QQQ', 'SPY'])
      cleanup(); st.drew = []; st.atOnce = false
      __setListPressForTests('terminal', false)
      await board(); await drew('NVDA'); await rests()
      expect(drawn()).toEqual(['NVDA'])
    })

    test('P10 two charts on one security, and a third with no hidden layer to spare', async () => {
      await board(<><ChartPanel sym="NVDA" tf="W" /><ChartPanel sym="NVDA" tf="M" /></>)
      expect([drawn().length, shadowsHeld(TERMINAL_SHADOW_SCOPE)], 'NON-VACUITY: three charts, two layers').toEqual([3, 2])
      await drew('NVDA', 'D')
      await rests()
      expect(drawn(), 'the other has drawn nothing yet').toEqual(['NVDA', 'NVDA', 'NVDA'])
      await drew('NVDA', 'W')
      await rests(1200)
      expect(drawn(), 'both, one after the other').toEqual(['NVDA', 'NVDA', 'NVDA', 'SPY', 'SPY'])
      expect(nextShadowSym('NVDA'), 'its ticker is gone again').toBe(null)
    })

    test('P11 a chart that draws nothing holds the other back for a while only', async () => {
      render(<><ChartPanel sym="NVDA" tf="D" /><ChartPanel sym="NVDA" tf="W" /></>)
      await settle(30); await drew('NVDA', 'D'); await rests()
      await settle(LAYER_WAIT_MAX_MS - 2500)
      expect(drawn(), 'waited for').toEqual(['NVDA', 'NVDA'])
      await settle(3500); await settle(1200) // (what a timer sets inside one `act` is rendered when that `act` ends)
      expect(drawn().filter((t) => t === 'SPY').length, 'and no longer').toBeGreaterThan(0)
    }, 30_000)

    test('P11 a new security waits for an idle moment of its own', async () => {
      const at = (sym, two) => <><ChartPanel sym={sym} tf="D" />{two ? <ChartPanel sym={sym} tf="W" /> : null}</>
      const { rerender } = render(at('NVDA', true))
      await settle(30); await drew('NVDA', 'D'); await rests()
      rerender(at('AMD', false))
      await settle(100); await drew('AMD', 'D'); await settle(400)
      expect(drawn(), 'drawn, and not idle since').toEqual(['AMD'])
      await rests()
      expect(drawn()).toEqual(['AMD', 'SPY'])
    })

    test('P10 a chart that leaves before it has drawn is not waited for', async () => {
      const both = (two) => <><ChartPanel sym="NVDA" tf="D" />{two ? <ChartPanel sym="NVDA" tf="W" /> : null}</>
      const { rerender } = render(both(true))
      await settle(30); await drew('NVDA', 'D'); await rests()
      expect(drawn()).toEqual(['NVDA', 'NVDA'])
      rerender(both(false))
      await settle(400)
      expect(drawn()).toEqual(['NVDA', 'SPY'])
    })
  })

  test('P8 every list with a button of its own says which ticker it loads', () => {
    const dir = path.join(process.cwd(), 'src/pages/terminal/panels')
    const buttons = fs.readdirSync(dir).filter((f) => f.endsWith('.jsx') && !f.includes('.test.'))
      .flatMap((f) => (fs.readFileSync(path.join(dir, f), 'utf8').match(/<button\b[^\n]*(?:\b(?:load|onLoad)\(r\.sym\)|onRun\?\.\(`\$\$\{r\.sym\}`)[^\n]*/g) || []).map((b) => [f, b]))
    expect(buttons.length, 'NON-VACUITY: movers, watchlist, alerts, RRG, IMOV').toBeGreaterThanOrEqual(5)
    expect(buttons.filter(([, b]) => !b.includes('data-loads={r.sym}')).map(([f]) => f)).toEqual([])
  })
})
