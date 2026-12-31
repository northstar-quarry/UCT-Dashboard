// THE TOOLBAR'S ALERT FORM IS ONE TICKER'S (2026-12-29). It fills in the level of the ticker it opened on, and kept it when the
// chart moved: "Add" on BBB then sent AAA's 187.42. The real toolbar and the real form, over stand-in hooks; what is checked is
// what "Add" would SEND. All prices are synthetic.
//   F1  CONTROL opened on BBB: BBB's own value
//   F2  opened on AAA, the chart goes on to BBB (by an arrow key, by a click on a row): BBB's value, and never AAA's
//   F3  AAA's value still on its way when the chart goes on: it does not land in BBB's box
//   F4  the same ticker, the timeframe changed: what the member typed stays
//   F5  on a chart too small for it, the form hangs on the page, whole; a press inside keeps it, a press outside closes it
//   F6  CONTROL on a chart with room it stays under its bell
// Broken copies: tb1 no key (F2) · tb2 a new form on any change (F4)
import { useEffect, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const H = vi.hoisted(() => ({ created: [], now: {}, slow: null }))
vi.mock('../../hooks/useIndicatorAlerts', () => ({
  useIndicatorAlerts: () => ({ alerts: [], isLoading: false, refresh: () => {} }),
  useIndicatorAlertCatalog: () => ({
    catalog: [{ indicator: 'close', label: 'Price', conditions: [{ value: 'cross_above', label: 'Crosses above', needs_threshold: true }], default_threshold: null }],
    isLoading: false, error: null,
  }),
  createIndicatorAlert: (payload) => { H.created.push(payload); return Promise.resolve({ ok: true, id: 1 }) },
  deleteIndicatorAlert: () => {},
  toggleIndicatorAlert: () => {},
  fetchCurrentValue: ({ sym }) => (H.slow && H.slow.sym === sym ? new Promise((r) => { H.slow.land = () => r(H.now[sym]) }) : Promise.resolve(H.now[sym] ?? null)),
}))
import ChartToolbar from './ChartToolbar'
import { mergeChartSettings } from './chartDefaults'
import { AuthContext } from '../../context/AuthContext'

const LIST = ['AAA', 'BBB']
const SETTINGS = mergeChartSettings({})
const no = () => {}
/** A chart's toolbar beside the list that moves it. */
function Page({ first = 'AAA', chart = null }) {
  const [sym, setSym] = useState(first)
  const [tf, setTf] = useState('D')
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'ArrowDown') setSym((s) => LIST[LIST.indexOf(s) + 1] || s) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <AuthContext.Provider value={{ isPaid: true, user: null, loading: false }}>
      {LIST.map((s) => <button key={s} type="button" data-testid={`row-${s}`} onClick={() => setSym(s)}>row</button>)}
      <button type="button" data-testid="tf-W" onClick={() => setTf('W')}>week</button>
      <ChartToolbar activeTool="cursor" setActiveTool={no} color="#c9a84c" setColor={no} lineWidth={1} setLineWidth={no} hasSelection={false}
        onDelete={no} onClearAll={no} onUndo={no} onRedo={no} drawingCount={0} repeatMode={false} setRepeatMode={no}
        chartSettings={SETTINGS} onUpdateSettings={no} magnet={false} setMagnet={no} onReplayToggle={no} setLineStyle={no} setFontSize={no}
        currentSym={sym} tf={tf} anchorRef={chart} />
    </AuthContext.Provider>
  )
}
const openForm = () => fireEvent.click(document.querySelector('[data-guide="chart.alerts"]'))
const dialog = () => screen.getByTestId('indicator-alert-dialog')
const level = () => dialog().querySelector('input[type="number"], input[inputmode="decimal"]')
const add = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: /add alert/i })) })
const BY = {
  'an arrow key': () => act(async () => { fireEvent.keyDown(document.body, { key: 'ArrowDown' }) }),
  // (a click event alone: a real press also closes the form, by its mousedown outside)
  'a click on a row': () => act(async () => { fireEvent.click(screen.getByTestId('row-BBB')) }),
}

beforeEach(() => { H.created.length = 0; H.now = { AAA: 187.42, BBB: 912.5 }; H.slow = null })
afterEach(cleanup)

describe('the level is the ticker\'s own', () => {
  it('F1 CONTROL opened on BBB: BBB\'s value is sent', async () => {
    render(<Page first="BBB" />)
    openForm()
    await waitFor(() => expect(level().value).toBe('912.5'))
    await add()
    expect(H.created[0]).toMatchObject({ sym: 'BBB', threshold: 912.5 })
  })

  it.each(Object.keys(BY))('F2 opened on AAA, on to BBB by %s: "Add" sends BBB at BBB\'s level', async (by) => {
    render(<Page />)
    openForm()
    await waitFor(() => expect(level().value, 'NON-VACUITY: AAA\'s value was filled in').toBe('187.42'))
    await BY[by]()
    expect(dialog().getAttribute('aria-label')).toBe('Indicator alerts for BBB')
    await waitFor(() => expect(level().value).toBe('912.5'))
    await add()
    expect(H.created).toHaveLength(1)
    expect(H.created[0]).toMatchObject({ sym: 'BBB', threshold: 912.5 })
  })

  it('F3 AAA\'s value on its way when the chart goes on: not in BBB\'s box', async () => {
    H.slow = { sym: 'AAA', land: null }
    H.now.BBB = null                       // the server has no number for BBB: the box stays empty
    render(<Page />)
    openForm()
    await waitFor(() => expect(H.slow.land).toBeTypeOf('function'))
    await BY['an arrow key']()
    await act(async () => { H.slow.land() })
    expect(level().value).toBe('')
  })

  it('F4 the same ticker on another timeframe: the level the member typed stays', async () => {
    render(<Page />)
    openForm()
    await waitFor(() => expect(level().value).toBe('187.42'))
    fireEvent.change(level(), { target: { value: '200' } })
    await act(async () => { fireEvent.click(screen.getByTestId('tf-W')) })
    expect(level().value).toBe('200')
    await add()
    expect(H.created[0]).toMatchObject({ sym: 'AAA', threshold: 200 })
  })
})

describe('on a chart too small for the form', () => {
  const box = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top })
  const chartOf = (r) => ({ current: { getBoundingClientRect: () => r } })
  beforeEach(() => {
    vi.stubGlobal('innerWidth', 1550); vi.stubGlobal('innerHeight', 800)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => box(500, 464, 24, 24))
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })
  const bell = () => document.querySelector('[data-guide="chart.alerts"]')

  it('F5 it hangs on the page, whole; a press inside keeps it, a press outside closes it', async () => {
    render(<Page first="BBB" chart={chartOf(box(67, 456, 733, 337))} />)
    openForm()
    await waitFor(() => expect(level().value).toBe('912.5'))
    expect(bell().parentElement.contains(dialog())).toBe(false)
    expect(dialog().style.position).toBe('fixed')
    expect(parseFloat(dialog().style.top) + parseFloat(dialog().style.maxHeight)).toBe(792)
    fireEvent.mouseDown(level())
    fireEvent.change(level(), { target: { value: '900' } })
    await add()
    expect(H.created[0]).toMatchObject({ sym: 'BBB', threshold: 900 })
    fireEvent.mouseDown(screen.getByTestId('row-AAA'))
    expect(screen.queryByTestId('indicator-alert-dialog')).toBeNull()
  })

  it('F6 CONTROL a chart with room: under its bell, placed by its own styles', async () => {
    render(<Page first="BBB" chart={chartOf(box(67, 77, 1476, 1200))} />)
    openForm()
    await waitFor(() => expect(level().value).toBe('912.5'))
    expect(bell().parentElement.contains(dialog())).toBe(true)
    expect(dialog().style.position).toBe('')
  })
})
