// ⭐⭐ (2026-12-21) The indicator alert form: it starts on the CHART'S OWN timeframe (it started on Daily whatever the
// chart showed), it CONFIRMS what was set (what, which symbol, which timeframe), and it says in one plain sentence
// when an alert is checked. The real form over stood-in hooks (the neighbours' own stand-in), the words as a table,
// and a rail that holds the sentence to the server code it describes.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'

const H = vi.hoisted(() => ({
  catalog: { catalog: [], isLoading: false, error: null },
  created: [],
  createResult: { ok: true, id: 1 },
}))

vi.mock('../../hooks/useIndicatorAlerts', () => ({
  useIndicatorAlerts: () => ({ alerts: [], isLoading: false, refresh: () => {} }),
  useIndicatorAlertCatalog: () => H.catalog,
  createIndicatorAlert: (payload) => { H.created.push(payload); return Promise.resolve(H.createResult) },
  deleteIndicatorAlert: () => {},
  toggleIndicatorAlert: () => {},
  fetchCurrentValue: () => Promise.resolve(null),
}))

import IndicatorAlertPopover from './IndicatorAlertPopover'
import SaveReceipt from './builder/studio/SaveReceipt'
import { NATIVE_TFS, isNativeTf, tfLabel } from './timeframes'
import { ALERTS_RUN_LINE, startingAlertTf, chartTfNote, alertSetLine } from './alertFormWords'
import { receiptAlertTarget, SET_ALERT_LABEL } from './builder/studio/receiptAlert'

/** The repo root, found from wherever vitest was started (the neighbours' own probe). */
const ROOT = (() => {
  let dir = process.cwd()
  for (let i = 0; i < 6; i += 1) {
    if (fs.existsSync(path.join(dir, 'app', 'src', 'components', 'StockChart.jsx'))) return dir
    dir = path.dirname(dir)
  }
  throw new Error(`alert form rail: could not find the repo root from ${process.cwd()}`)
})()

const RSI = [{ indicator: 'rsi', label: 'RSI', conditions: [{ value: 'above', label: 'Above threshold', needs_threshold: true }], default_threshold: 70 }]
const mount = (props = {}) => render(<IndicatorAlertPopover sym="nvda" onClose={() => {}} {...props} />)
const add = () => fireEvent.click(screen.getByRole('button', { name: /add alert/i }))

beforeEach(() => {
  H.catalog = { catalog: RSI, isLoading: false, error: null }
  H.created.length = 0
  H.createResult = { ok: true, id: 1 }
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('the timeframe the form starts on', () => {
  it.each(NATIVE_TFS.map((tf) => [tf]))('on a %s chart it starts on %s, and the alert is set on it', async (tf) => {
    mount({ chartTf: tf })
    expect(screen.getByLabelText('Timeframe').value).toBe(tf)
    expect(screen.queryByTestId('alert-chart-tf-note')).toBeNull()
    add()
    await waitFor(() => expect(H.created).toHaveLength(1))
    expect(H.created[0].tf).toBe(tf)
  })

  it('the member can still pick another one', async () => {
    mount({ chartTf: '5' })
    fireEvent.change(screen.getByLabelText('Timeframe'), { target: { value: 'W' } })
    add()
    await waitFor(() => expect(H.created).toHaveLength(1))
    expect(H.created[0].tf).toBe('W')
  })

  it.each([['2', '2m'], ['45', '45m'], ['240', '4h'], ['3D', '3D']])(
    'CONTROL: a chart timeframe alerts cannot be checked on (%s) starts on Daily and says so', (tf, label) => {
      expect(isNativeTf(tf)).toBe(false)
      mount({ chartTf: tf })
      expect(screen.getByLabelText('Timeframe').value).toBe('D')
      expect(screen.getByTestId('alert-chart-tf-note').textContent)
        .toBe(`This chart is on ${label}, which alerts cannot be checked on, so this starts on Daily. Pick the timeframe to check.`)
    })

  it.each([[undefined], [null], [''], [5]])('CONTROL: a host that names no chart timeframe (%s) starts on Daily, with no note, as before', (tf) => {
    mount(tf === undefined ? {} : { chartTf: tf })
    expect(screen.getByLabelText('Timeframe').value).toBe('D')
    expect(screen.queryByTestId('alert-chart-tf-note')).toBeNull()
  })

  it('the rule, as a table', () => {
    expect(NATIVE_TFS.map((t) => startingAlertTf(t, isNativeTf))).toEqual(NATIVE_TFS)
    expect(['2', '45', '', null, undefined, 5, 'x'].map((t) => startingAlertTf(t, isNativeTf))).toEqual(Array(7).fill('D'))
    expect(NATIVE_TFS.map((t) => chartTfNote(t, isNativeTf, tfLabel))).toEqual(NATIVE_TFS.map(() => null))
  })
})

describe('the confirmation after an alert is set', () => {
  it('says what was set, on which symbol and which timeframe, in place', async () => {
    mount({ chartTf: '5' })
    expect(screen.queryByTestId('alert-set-confirmation')).toBeNull()
    add()
    const said = await screen.findByTestId('alert-set-confirmation')
    expect(said.textContent).toBe('Alert set: RSI Above threshold 70 on NVDA, 5m bars.')
    expect(said.getAttribute('role')).toBe('status')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('names the timeframe the member picked, not the chart’s', async () => {
    mount({ chartTf: '5' })
    fireEvent.change(screen.getByLabelText('Timeframe'), { target: { value: 'D' } })
    fireEvent.change(screen.getByLabelText('Threshold'), { target: { value: '30.5' } })
    add()
    expect((await screen.findByTestId('alert-set-confirmation')).textContent).toBe('Alert set: RSI Above threshold 30.5 on NVDA, 1D bars.')
  })

  it('CONTROL: an alert the server refused is not confirmed; its reason is shown instead', async () => {
    H.createResult = { ok: false, error: 'This could never fire.' }
    mount({ chartTf: '5' })
    add()
    expect((await screen.findByRole('alert')).textContent).toBe('This could never fire.')
    expect(screen.queryByTestId('alert-set-confirmation')).toBeNull()
  })

  it('CONTROL: a refusal after a success takes the earlier confirmation away', async () => {
    mount({ chartTf: '5' })
    add()
    await screen.findByTestId('alert-set-confirmation')
    H.createResult = { ok: false, error: 'This could never fire.' }
    add()
    await screen.findByRole('alert')
    expect(screen.queryByTestId('alert-set-confirmation')).toBeNull()
  })

  it('the words, as a table', () => {
    expect(alertSetLine({ name: 'RSI', condition: 'Crosses above', threshold: 70, sym: 'NVDA', tf: '5m' })).toBe('Alert set: RSI Crosses above 70 on NVDA, 5m bars.')
    expect(alertSetLine({ name: 'Tight pullback', condition: 'Becomes true', threshold: null, sym: 'AAPL', tf: '1D' })).toBe('Alert set: Tight pullback Becomes true on AAPL, 1D bars.')
    expect(alertSetLine({ name: 'RSI', condition: 'Above threshold', threshold: 0, sym: 'AAPL', tf: '1W' })).toBe('Alert set: RSI Above threshold 0 on AAPL, 1W bars.')
  })
})

describe('the sentence about when an alert is checked', () => {
  it('is always on the form, once, in plain words', () => {
    mount()
    expect(screen.getByTestId('alert-runs-note').textContent).toBe(
      'Alerts are checked on UCT’s servers about once a minute, so they keep working with this page closed. A triggered alert shows in Notifications.')
    expect(ALERTS_RUN_LINE).not.toMatch(/email|push|text message|discord|instantly|real.?time/i)
  })

  it('RAIL: it says what the server code does (a server loop every 60 seconds; an in-app notification that is never optional)', () => {
    const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
    // "on UCT's servers about once a minute": the web process starts the evaluator at boot, every 60 seconds
    expect(read('api/main.py')).toMatch(/indicator_alert_evaluator\.start_evaluator\(interval_sec=60\)/)
    expect(read('api/services/indicator_alert_evaluator.py')).toMatch(/def start_evaluator\(interval_sec: int = 60\)/)
    // "shows in Notifications": the in-app write is the one delivery leg a routing rule cannot turn off
    expect(read('api/services/watchlist_alert_service.py')).toMatch(/The in-app write\s+is never optional here/)
    // and the bell is called Notifications
    expect(read('app/src/components/AlertBell.jsx')).toMatch(/aria-label="Notifications"/)
  })
})

describe('"Set an alert" on the save receipt', () => {
  const ID = 'u_0123456789ab'
  const receipt = { status: 'complete', title: 'Saved', items: [{ kind: 'definition', ok: true, text: 'Saved.' }], insight: { defId: ID, defHash: null, column: null } }
  const onChart = [{ instanceId: 'i1', defId: 'rsi' }, { instanceId: 'i2', defId: ID }, { instanceId: 'i3', defId: ID }]

  it('opens the alert form on the saved indicator’s newest instance on this chart, and the receipt gives way', () => {
    expect(receiptAlertTarget(receipt, onChart, 'NVDA')).toEqual({ instanceId: 'i3' })
    const onSetAlert = vi.fn()
    const onDismiss = vi.fn()
    render(<SaveReceipt receipt={receipt} onDismiss={onDismiss} onSetAlert={onSetAlert} />)
    const btn = screen.getByTestId('save-receipt-alert')
    expect(btn.textContent).toBe(SET_ALERT_LABEL)
    expect(SET_ALERT_LABEL).toBe('Set an alert')
    fireEvent.click(btn)
    expect(onSetAlert).toHaveBeenCalledTimes(1)
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['the indicator is not on this chart', receipt, [{ instanceId: 'i1', defId: 'rsi' }], 'NVDA'],
    ['the chart has no symbol', receipt, onChart, null],
    ['the receipt names no saved indicator', { ...receipt, insight: null }, onChart, 'NVDA'],
    ['there is no receipt', null, onChart, 'NVDA'],
    ['the chart lists nothing', receipt, null, 'NVDA'],
  ])('CONTROL: no target when %s', (_, r, instances, sym) => {
    expect(receiptAlertTarget(r, instances, sym)).toBeNull()
  })

  it('CONTROL: a host with no alert form to open, or a receipt with no saved indicator, shows no button', () => {
    render(<SaveReceipt receipt={receipt} onDismiss={() => {}} />)
    expect(screen.queryByTestId('save-receipt-alert')).toBeNull()
    cleanup()
    render(<SaveReceipt receipt={{ ...receipt, insight: null }} onDismiss={() => {}} onSetAlert={() => {}} />)
    expect(screen.queryByTestId('save-receipt-alert')).toBeNull()
  })

  it('the toolbar hands the form the chart’s timeframe and offers the receipt’s door only with a target', () => {
    const src = fs.readFileSync(path.join(ROOT, 'app/src/components/chart/ChartToolbar.jsx'), 'utf8')
    expect(src).toMatch(/<IndicatorAlertPopover[\s\S]{0,400}chartTf=\{tf\}/)
    expect(src).toMatch(/onSetAlert=\{receiptAlertTarget\(saveReceipt, chartInstances, currentSym\)\s*\? \(\) => \{ setAlertInitial\(receiptAlertTarget\(saveReceipt, chartInstances, currentSym\)\); setAlertPopoverOpen\(true\) \} : null\}/)
  })
})
