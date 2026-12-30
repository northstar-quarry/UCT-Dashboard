// app/src/components/chart/IndicatorAlertPopover.chartSettings.test.jsx
//
// (2026-12-30) An alert on a member's own indicator watches it at the settings THIS chart draws it with. The form sent the
// numeric boxes at the author's defaults, so a moved date, symbol, choice or placed price was dropped without a word.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

const H = vi.hoisted(() => ({ catalog: null, created: [], asked: [], defs: {} }))
vi.mock('../../hooks/useIndicatorAlerts', () => ({
  useIndicatorAlerts: () => ({ alerts: [], isLoading: false, refresh: () => {} }),
  useIndicatorAlertCatalog: () => H.catalog,
  createIndicatorAlert: (payload) => { H.created.push(payload); return Promise.resolve({ ok: true, id: 1 }) },
  deleteIndicatorAlert: () => {},
  toggleIndicatorAlert: () => {},
  fetchCurrentValue: (args) => { H.asked.push(args); return Promise.resolve(null) },
}))
vi.mock('./engine/nativeRegistry', async (orig) => ({ ...(await orig()), getDefinition: (id) => H.defs[id] || null }))

import IndicatorAlertPopover from './IndicatorAlertPopover'
import { chartSettingsForAlert, pricesNotSet } from './engine/alertSets'

const ID = 'u_51a1000000d1'
const DEF = {
  id: ID, version: 1, meta: { name: 'Plan' }, plots: [{ key: 'gap', style: 'line' }], compute: { kind: 'script', source: '' },
  inputs: [
    { key: 'length', label: 'Length', type: 'int', default: 20 },
    { key: 'mode', label: 'Mode', type: 'enum', default: 'fast', options: ['fast', 'slow'] },
    { key: 'start', label: 'Start', type: 'string', default: '2000-01-01' },
    { key: 'log', label: 'Log scale', type: 'bool', default: false },
    { key: 'up', label: 'Up', type: 'color', default: '#26a69a' },
    { key: 'entry', label: 'Entry', type: 'float', pick: 'price' },
    { key: 'stop', label: 'Stop', type: 'float', pick: 'price' },
  ],
}
const LEVEL = [{ value: 'above', label: 'Above', needs_threshold: true }]
const inst = (instanceId, inputs) => ({ instanceId, defId: ID, inputs, hidden: false })
const mount = (chartInstances, extra = {}) => render(<IndicatorAlertPopover sym="AAPL" onClose={() => {}} chartInstances={chartInstances} {...extra} />)
const add = async () => {
  fireEvent.change(screen.getByLabelText('Threshold'), { target: { value: '5' } })
  fireEvent.click(screen.getByText('Add Alert'))
  await waitFor(() => expect(H.created).toHaveLength(1))
  return H.created[0]
}

beforeEach(() => {
  H.created.length = 0; H.asked.length = 0; H.defs = { [ID]: DEF }
  H.catalog = { isLoading: false, error: null, refusals: [], catalog: [{ indicator: ID, label: 'Plan', source: 'user', conditions: LEVEL,
    default_threshold: null, plots: [{ value: `${ID}.gap`, label: 'Plan', conditions: LEVEL, default_threshold: null,
      inputs: { length: 20, mode: 0 }, input_labels: { length: 'Length', mode: 'Mode' } }] }] }
})
afterEach(cleanup)

describe('an alert starts from the chart’s own settings', () => {
  const MOVED = { length: 50, mode: 'slow', start: '2026-10-16', log: true, up: '#ffffff', entry: 714.16 }

  it('AC1 every setting moved on this chart goes with the alert, and with the question for its value now', async () => {
    mount([inst('a', MOVED)])
    expect((await screen.findByLabelText('Length input')).value).toBe('50')
    expect(screen.getByLabelText('Mode input').value).toBe('slow')
    expect(H.asked[H.asked.length - 1].params).toEqual(MOVED)
    expect(await add()).toMatchObject({ indicator: `${ID}.gap`, instance_id: 'a', params: MOVED })
  })

  it('AC2 a box the member changes is the alert’s own; the rest stays the chart’s', async () => {
    mount([inst('a', MOVED)])
    fireEvent.change(await screen.findByLabelText('Length input'), { target: { value: '9' } })
    fireEvent.change(screen.getByLabelText('Mode input'), { target: { value: 'fast' } })
    expect((await add()).params).toEqual({ ...MOVED, length: 9, mode: 'fast' })
  })

  it('AC3 the form says so, names what has no box, and says when a price it asks for is not set', async () => {
    mount([inst('a', MOVED)], { initial: { instanceId: 'a', plotKey: 'gap' } })
    const said = (await screen.findByTestId('alert-params-from-chart')).textContent
    expect(said).toBe('Starts from this chart\'s settings, with Start: 2026-10-16, Log scale: on, Entry: 714.16. Changing them on the chart later does not change this alert.')
    expect(screen.queryByTestId('alert-params-separate')).toBeNull()
    expect(screen.getByTestId('alert-price-not-set').textContent).toMatch(/^Stop is not set on this chart\. .*set it first/)
  })

  it('AC4 two copies on one chart: the alert takes the settings of the copy that is chosen', async () => {
    mount([inst('a', { length: 50 }), inst('b', { length: 9, entry: 10 })])
    fireEvent.change(await screen.findByLabelText('Instance'), { target: { value: 'b' } })
    expect(screen.getByLabelText('Length input').value).toBe('9')
    expect(await add()).toMatchObject({ instance_id: 'b', params: { length: 9, mode: 'fast', entry: 10 } })
  })

  it('AC5 a copy at the author’s settings sends what the form always sent, with a choice by its name', async () => {
    mount([inst('a', {})])
    await screen.findByLabelText('Length input')
    expect((await add()).params).toEqual({ length: 20, mode: 'fast' })
  })

  it('AC8 a copy calculated on weekly bars is watched on weekly bars, and another choice is said to be another line', async () => {
    mount([{ ...inst('a', {}), calculationTimeframe: 'W' }], { chartTf: 'D' })
    expect((await screen.findByLabelText('Timeframe')).value).toBe('W')
    expect(screen.getByTestId('alert-calc-tf-note').textContent).toMatch(/calculated on .* bars here, so the alert is too/)
    fireEvent.change(screen.getByLabelText('Timeframe'), { target: { value: 'D' } })
    expect(screen.getByTestId('alert-calc-tf-note').textContent).toMatch(/watches a different line/)
    expect((await add()).tf).toBe('D')
  })

  it('AC9 a script\'s own messages: the one rule they have, ready to add; another output keeps its three', async () => {
    const at = `${ID}.__alert`
    const both = [{ value: at, label: 'messages', output_type: 'events', conditions: [], default_threshold: null, inputs: {} },
      { value: `${ID}.gap`, label: 'Plan', output_type: 'events', conditions: [], default_threshold: null, inputs: {} }]
    H.catalog.catalog[0].plots = both
    mount([inst('a', { entry: 7 })])
    const words = () => [...screen.getByLabelText('Trigger policy').options].map((o) => o.textContent)
    await screen.findByLabelText('Trigger policy')
    expect(words()).toEqual(['It sends a message'])
    fireEvent.change(screen.getByLabelText('Plot'), { target: { value: `${ID}.gap` } })
    expect(words()).toEqual(['Becomes true', 'Becomes false', 'Is true'])
    fireEvent.change(screen.getByLabelText('Plot'), { target: { value: at } })
    fireEvent.click(screen.getByText('Add Alert'))
    await waitFor(() => expect(H.created).toHaveLength(1))
    expect(H.created[0]).toMatchObject({ indicator: at, trigger_policy: 'is_true', condition: 'above', threshold: 0.5, params: { entry: 7 } })
    expect(await screen.findByText('Alert set: messages on AAPL, 1D bars.')).toBeTruthy()
  })

  it('AC6 an indicator that is not on this chart keeps the served settings', async () => {
    mount([])
    await screen.findByLabelText('Length input')
    expect(screen.queryByTestId('alert-params-from-chart')).toBeNull()
    expect((await add()).params).toEqual({ length: 20, mode: 0 })
  })
})

describe('what is taken', () => {
  it('AC7 declared settings held at another value, on a member’s own indicator only', () => {
    expect(chartSettingsForAlert(DEF, inst('a', { length: 20, entry: 7, gone: 1, stop: null }))).toEqual({ entry: 7 })
    expect(chartSettingsForAlert({ ...DEF, id: 'rsi' }, inst('a', { length: 7 }))).toEqual({})
    expect(chartSettingsForAlert(null, inst('a', { length: 7 }))).toEqual({})
    expect(pricesNotSet(DEF, inst('a', { entry: 7 }))).toEqual(['Stop'])
    expect(pricesNotSet({ ...DEF, id: 'rsi' }, inst('a', {}))).toEqual([])
  })
})
