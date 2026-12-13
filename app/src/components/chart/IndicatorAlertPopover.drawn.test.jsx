import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'

// ─── (2026-12-12) ALERTS THAT FIRE WHEN THE CHART SAYS — a script's marks, and an indicator's own levels ───
//
// BEFORE: a user formula's plot was offered the four LEVEL conditions and its
// empty threshold box was prefilled from the current value — on a 0/1 output,
// `1` — so the default submit was `cross_above 1`, which can never fire on a
// {0, 1} column. AFTER: a CONDITION / EVENTS output (typed by the ONE authority
// from the installed definition, else by the server's own derivation served on
// the catalog plot) is offered trigger policies instead; a numeric SERIES keeps
// the numeric conditions exactly as before.

const H = vi.hoisted(() => ({
  catalog: { catalog: [], isLoading: false, error: null, refusals: [] },
  alerts: [],
  created: [],
  valueCalls: [],
  defs: {},
}))

vi.mock('../../hooks/useIndicatorAlerts', () => ({
  useIndicatorAlerts: () => ({ alerts: H.alerts, isLoading: false, refresh: () => {} }),
  useIndicatorAlertCatalog: () => H.catalog,
  createIndicatorAlert: (payload) => { H.created.push(payload); return Promise.resolve({ ok: true, id: 1 }) },
  deleteIndicatorAlert: () => {},
  toggleIndicatorAlert: () => {},
  fetchCurrentValue: (args) => { H.valueCalls.push(args); return Promise.resolve(1) },
}))

vi.mock('./engine/nativeRegistry', async (orig) => {
  const real = await orig()
  return { ...real, getDefinition: (id) => H.defs[id] || null }
})

import IndicatorAlertPopover from './IndicatorAlertPopover'
import { parseFormula } from './engine/ast/parse'

const LEVEL = [
  { value: 'above', label: 'Above', needs_threshold: true },
  { value: 'cross_above', label: 'Crosses above', needs_threshold: true },
  { value: 'cross_below', label: 'Crosses below', needs_threshold: true },
  { value: 'below', label: 'Below', needs_threshold: true },
]
const userEntry = (id, outputType) => ({
  indicator: id, label: 'Mine', source: 'user', conditions: LEVEL, default_threshold: null,
  plots: [{ value: `${id}.value`, label: 'Mine', conditions: LEVEL, default_threshold: null,
    inputs: {}, output_type: outputType }],
})
const astDef = (id, src) => ({ id, name: id, version: 1, plots: [{ key: 'value', style: 'line' }],
  compute: { kind: 'ast', fn: id, ast: parseFormula(src).ast } })

const J1 = 'u_51a1000000d1'
const scriptDef = (id) => ({ id, name: id, version: 1,
  compute: { kind: 'script', fn: `script:${id}`, source: 'indicator({})' },
  plots: [{ key: 'dot', style: 'markers', marker: { shape: 'circle', position: 'aboveBar' } },
    { key: 'osc', style: 'line' }, { key: 'lv', style: 'hlines', levels: [70, 30] }] })
const withLevels = (entry, levels) => ({ ...entry, plots: entry.plots.map((p) => ({ ...p, levels })) })

beforeEach(() => {
  H.alerts = []
  H.created.length = 0
  H.valueCalls.length = 0
  H.defs = {}
})
afterEach(cleanup)

describe('a JavaScript or Pine script marker is offered as a signal', () => {
  it('the server types it from what the chart draws (events): trigger policies, even with the script installed', async () => {
    H.defs[J1] = scriptDef(J1)
    H.catalog = { catalog: [{ ...userEntry(J1, 'events'), plots: [{ ...userEntry(J1, 'events').plots[0], value: `${J1}.dot` }] }],
      isLoading: false, error: null, refusals: [] }
    render(<IndicatorAlertPopover sym="AAPL" onClose={() => {}} />)
    const sel = screen.getByLabelText('Trigger policy')
    expect([...sel.options].map((o) => o.value)).toEqual(['becomes_true', 'becomes_false', 'is_true'])
    expect(screen.queryByLabelText('Threshold')).toBeNull()
    expect(screen.queryByTestId('alert-signal-refused')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /add alert/i }))
    await waitFor(() => expect(H.created).toHaveLength(1))
    expect(H.created[0]).toMatchObject({ indicator: `${J1}.dot`, trigger_policy: 'becomes_true' })
  })

  it('CONTROL: a script LINE stays a number with a threshold', () => {
    H.defs[J1] = scriptDef(J1)
    H.catalog = { catalog: [{ ...userEntry(J1, null), plots: [{ ...userEntry(J1, null).plots[0], value: `${J1}.osc` }] }],
      isLoading: false, error: null, refusals: [] }
    render(<IndicatorAlertPopover sym="AAPL" onClose={() => {}} />)
    expect(screen.queryByLabelText('Trigger policy')).toBeNull()
    expect(screen.getByLabelText('Threshold')).toBeTruthy()
  })
})

describe('the levels an indicator draws are offered beside its line', () => {
  it('one tap on a guide level puts it in the box, and that level is what is submitted', async () => {
    H.catalog = { catalog: [withLevels(userEntry(J1, 'series'), [70, 30])], isLoading: false, error: null, refusals: [] }
    render(<IndicatorAlertPopover sym="AAPL" onClose={() => {}} />)
    const chips = screen.getByTestId('alert-guide-levels')
    fireEvent.click(within(chips).getByRole('button', { name: '30' }))
    expect(screen.getByLabelText('Threshold').value).toBe('30')
    fireEvent.click(screen.getByRole('button', { name: /add alert/i }))
    await waitFor(() => expect(H.created).toHaveLength(1))
    expect(H.created[0].threshold).toBe(30)
  })

  it('CONTROL: no guides, no chips', () => {
    H.catalog = { catalog: [userEntry(J1, 'series')], isLoading: false, error: null, refusals: [] }
    render(<IndicatorAlertPopover sym="AAPL" onClose={() => {}} />)
    expect(screen.queryByTestId('alert-guide-levels')).toBeNull()
  })
})
