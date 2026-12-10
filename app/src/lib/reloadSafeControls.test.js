// ⭐ `data-reload-safe` (lib/reloadHolds.js): the generic unsaved-work hold records EVERY field that fires input or
// change, so an always-mounted control whose change is APPLIED AND SAVED AT ONCE (a toolbar select, a chart setting,
// a board arrangement) would hold the quiet reload (lib/quietReload.js) for the rest of the page's life once touched,
// although a reload loses nothing. Those controls carry `data-reload-safe`; a DRAFT (kept until a Save, Apply, Submit
// or Send) never does.
//
//   S1 a touched toolbar select marked safe does not hold; a draft form's select still does
//   S2 a real marked control (PositionPanel): the saved account fields do not hold; the unsaved entry price does
//   S3 a field that saves on commit (Chart IQ's risk) holds while typed, and stops once committed
//   S5 the chart's date box (like S3): a date typed and not yet gone to holds; Enter (Go) commits it and releases;
//      leaving the field without Enter drops the draft (the box shows the chart's date again) and releases too
//   S6 the mark is read when the hold is DECIDED, not when the field changed: a pick that turns the mark off on its
//      re-render (ScatterPanel: an unwritable pick) holds; turned back on, it releases
//   S4 THE CENSUS: every control marked on 2026-12-10 is still marked, and the drafts are not
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { render, fireEvent, cleanup, act } from '@testing-library/react'
import { watchFieldInput, reloadHolds, __resetReloadHoldsForTests } from './reloadHolds'
import PositionPanel from '../components/chart/PositionPanel'
import { ChartIqPlanCard } from '../components/chart/chartIq/ChartIqPlanCard'
import ChartDateNav from '../pages/charts/widgets/ChartDateNav'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(HERE, '..')
const HOLD = (n) => [`a field changed and not yet saved (${n} field${n === 1 ? '' : 's'})`]
const h = React.createElement

afterEach(() => { cleanup(); __resetReloadHoldsForTests(); window.localStorage.clear() })

describe('data-reload-safe', () => {
  it('S1 a touched toolbar select marked safe does not hold; a draft form select still does', () => {
    watchFieldInput(document)
    function Page() {
      const [tf, setTf] = React.useState('D')
      const [kind, setKind] = React.useState('price')
      return h('div', null,
        // a toolbar: the pick is applied and saved at once
        h('div', { role: 'toolbar', 'data-reload-safe': '' },
          h('select', { 'aria-label': 'timeframe', value: tf, onChange: (e) => setTf(e.target.value) },
            h('option', { value: 'D' }, 'D'), h('option', { value: 'W' }, 'W'))),
        // a draft: nothing is kept until Create
        h('form', { onSubmit: (e) => e.preventDefault() },
          h('select', { 'aria-label': 'new alert kind', value: kind, onChange: (e) => setKind(e.target.value) },
            h('option', { value: 'price' }, 'Price'), h('option', { value: 'volume' }, 'Volume')),
          h('button', { type: 'submit' }, 'Create')))
    }
    const r = render(h(Page))
    fireEvent.change(r.getByLabelText('timeframe'), { target: { value: 'W' } })
    expect(reloadHolds()).toEqual([])
    fireEvent.change(r.getByLabelText('new alert kind'), { target: { value: 'volume' } })
    expect(reloadHolds()).toEqual(HOLD(1))
  })

  it('S2 PositionPanel: the saved account fields do not hold; the unsaved entry price does', () => {
    watchFieldInput(document)
    const noop = () => {}
    function Host() {                                                     // StockChart's role: it keeps both halves
      const [px, setPx] = React.useState({ entry: '', stop: '', target: '' })
      const [cfg, setCfg] = React.useState({ accountSize: '10000', riskPct: '1' })
      return h(PositionPanel, { ...px, ...cfg, onChange: setPx, onConfigChange: setCfg, onClear: noop, onClose: noop })
    }
    const { container } = render(h(Host))
    const inputs = container.querySelectorAll('input[type="number"]')
    const [entry, , , account, risk] = inputs
    fireEvent.input(account, { target: { value: '25000' } })
    fireEvent.input(risk, { target: { value: '0.5' } })
    expect(reloadHolds()).toEqual([])
    fireEvent.input(entry, { target: { value: '101.5' } })
    expect(reloadHolds()).toEqual(HOLD(1))
  })

  it('S3 Chart IQ risk: held while typed, released once committed (blur or Enter)', () => {
    watchFieldInput(document)
    window.localStorage.setItem('uct.chartIq.planCardOpen', '1')
    const PLAN = {
      side: 'long', status: 'trigger', note: null, risk_pct: 1, max_risk_pct: 2, max_position_pct: 25, close: 107.7, atr: 2,
      atr_pct: 1.9, adr_pct: 2.1, education: 'Education only, not advice.',
      trigger: { price: 110, source: 'pivot', label: 'Flat base pivot', state: 'waiting', d: '2026-11-23' },
      fails_below: { price: 101.2, why: 'the base fails on a close under it' },
      stops: [{ kind: 'tight', price: 106.7, why: "the day's low", pct: 3.0, atr: 1.65, over_atr: true, position_pct: 25, capped: true }],
      structure_note: null, room: null, room_note: null, anatomy: null,
    }
    const r = render(h(ChartIqPlanCard, { plan: PLAN }))
    const input = r.getByTestId('chart-iq-plan-risk')
    fireEvent.change(input, { target: { value: '0.75' } })
    expect(reloadHolds()).toEqual(HOLD(1))
    fireEvent.blur(input)
    expect(reloadHolds()).toEqual([])
    fireEvent.change(input, { target: { value: '0.5' } })
    expect(reloadHolds()).toEqual(HOLD(1))
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(reloadHolds()).toEqual([])
  })

  it('S5 the date box: held while a date is typed, released once it is gone to (Enter) or the draft is dropped', () => {
    watchFieldInput(document)
    const went = []
    const RIGHT = Date.UTC(2026, 11, 8)
    const paneRef = { current: {
      getDateMeta: () => ({ rightMs: RIGHT, firstYear: 2000, lastYear: 2026, fullyLoaded: true, loading: false }),
      goToDate: (ms) => { went.push(ms) },
    } }
    const r = render(h(ChartDateNav, { paneRef }))
    const input = r.getByPlaceholderText('M/D/YYYY')
    // typed, not committed: holds (and keeps holding while the member stays in the field)
    act(() => { input.focus() })
    fireEvent.change(input, { target: { value: '3/2/2026' } })
    expect(reloadHolds()).toEqual(HOLD(1))
    expect(reloadHolds()).toEqual(HOLD(1))
    // Enter = Go: the chart goes to the date (its committed view date, which the reload carries) and the hold ends
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(went).toEqual([Date.UTC(2026, 2, 2)])
    expect(reloadHolds()).toEqual([])
    // a draft left without Enter: the box drops it (shows the chart's date again), so nothing is left to lose
    act(() => { input.focus() })
    fireEvent.change(input, { target: { value: '1/5/2024' } })
    expect(reloadHolds()).toEqual(HOLD(1))
    act(() => { input.blur() })
    expect(input.value).toBe('12/8/2026')
    expect(went).toHaveLength(1)
    expect(reloadHolds()).toEqual([])
  })

  it('S6 a mark removed after the event holds; put back, it releases', () => {
    watchFieldInput(document)
    // the ScatterPanel shape: marked only while the pick can be saved, the mark set on the re-render AFTER the change
    function Picker() {
      const [v, setV] = React.useState('saved')
      return h('select', { 'aria-label': 'axis', value: v, onChange: (e) => setV(e.target.value), 'data-reload-safe': v === 'local' ? undefined : '' },
        h('option', { value: 'saved' }, 'Saved'), h('option', { value: 'local' }, 'This device only'))
    }
    const r = render(h(Picker))
    const sel = r.getByLabelText('axis')
    fireEvent.change(sel, { target: { value: 'local' } })      // marked when the event fired, unmarked by its re-render
    expect(sel.hasAttribute('data-reload-safe')).toBe(false)
    expect(reloadHolds()).toEqual(HOLD(1))
    fireEvent.change(sel, { target: { value: 'saved' } })
    expect(sel.hasAttribute('data-reload-safe')).toBe(true)
    expect(reloadHolds()).toEqual([])
    // plain DOM: an ancestor's mark taken away after the input
    const box = document.createElement('div'); box.setAttribute('data-reload-safe', '')
    const field = document.createElement('input'); box.appendChild(field); document.body.appendChild(box)
    field.value = 'x'; fireEvent.input(field)
    expect(reloadHolds()).toEqual([])
    box.removeAttribute('data-reload-safe')
    expect(reloadHolds()).toEqual(HOLD(1))
    box.remove()
  })

  it('S4 the census: every control marked on 2026-12-10 is still marked, and the drafts are not', () => {
    const count = (rel) => (fs.readFileSync(path.join(SRC, rel), 'utf8').match(/data-reload-safe/g) || []).length
    const MARKED = {
      'components/chart/UctIntelligencePanel.jsx': 1, 'components/chart/PositionPanel.jsx': 2,
      'pages/charts/widgets/TradeExchangeNewsSaved.jsx': 2, 'pages/charts/widgets/TradeExchangeNewsWidget.jsx': 1,
      'pages/BreadthCharts.jsx': 2, 'pages/breadth/lab/PrecedentsMode.jsx': 3,
      'pages/calendar/CalendarHeader.jsx': 7, 'pages/calendar/MyStocksHub.jsx': 1,
      'pages/terminal/TerminalShell.jsx': 1, 'pages/terminal/BoardTabsChrome.jsx': 1, 'pages/LiveFlowMassive.jsx': 7,
      'pages/terminal/panels/AnaloguesPanel.jsx': 1, 'pages/terminal/panels/CotPanel.jsx': 1,
      'pages/terminal/panels/EconSeriesPanel.jsx': 2, 'pages/terminal/panels/FtdMarketPanel.jsx': 1,
      'pages/terminal/panels/FundMetricsPanel.jsx': 1, 'pages/terminal/panels/GroupTablePanel.jsx': 2,
      'pages/terminal/panels/ImovPanel.jsx': 1, 'pages/terminal/panels/InsiderPanel.jsx': 2,
      'pages/terminal/panels/MarketHistoryPanel.jsx': 1, 'pages/terminal/panels/MoversPanel.jsx': 2,
      'pages/terminal/panels/MyHistoryPanel.jsx': 1, 'pages/terminal/panels/NewsPanel.jsx': 1,
      'pages/terminal/panels/OiMarketPanel.jsx': 2, 'pages/terminal/panels/PerformancePanel.jsx': 1,
      'pages/terminal/panels/RevisionBreadthPanel.jsx': 2, 'pages/terminal/panels/SeasonalityBoardPanel.jsx': 1,
      'pages/terminal/panels/SectorEarningsPanel.jsx': 2, 'pages/terminal/panels/UpgradesPanel.jsx': 1,
      'pages/terminal/panels/CryptoBoardPanel.jsx': 1, 'pages/terminal/panels/DelistedPanel.jsx': 1,
      'pages/terminal/panels/UctNewsPanel.jsx': 1, 'pages/terminal/panels/ScatterPanel.jsx': 1,
      'pages/terminal/panels/SizePanel.jsx': 1,
    }
    for (const [rel, n] of Object.entries(MARKED)) expect(count(rel), rel).toBeGreaterThanOrEqual(n)
    // drafts (a Save, Create, Track, Submit or Send makes them real) and view state a reload does not restore
    const NEVER = [
      'pages/charts/widgets/WatchlistPicker.jsx', 'pages/charts/widgets/AlertsWidget.jsx',
      'pages/charts/widgets/ListSubscription.jsx', 'pages/screener/ScreensManager.jsx',
      'pages/screener/shell/FilterControl.jsx', 'pages/charts/widgets/NotebookWidget.jsx',
      'pages/charts/widgets/ChartDateNav.jsx', 'components/chart/chartIq/ChartIqPlanCard.jsx',
    ]
    for (const rel of NEVER) expect(count(rel), rel).toBe(0)
  })
})
