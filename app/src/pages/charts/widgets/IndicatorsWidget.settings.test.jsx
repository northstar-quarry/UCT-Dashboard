// ⭐ (2026-12-29) An indicator's settings on the board (`indicatorsWidgetSettings.js`): each indicator in a My
// Indicators widget at the member's own settings, its values and its table alike. The server's answers are stood in
// for; the widget, its models, the settings form and the two hooks' request shapes are real.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { useState } from 'react'
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react'
import { AuthContext } from '../../../context/AuthContext'

const io = vi.hoisted(() => ({ columns: null, answers: null, asked: [], askedTables: [], defs: [] }))
vi.mock('../../../hooks/useIndicatorColumns', () => ({
  default: (keys, syms, extra) => { io.asked.push(extra); return io.columns },
  useIndicatorColumnCatalog: () => io.catalog,
  useIndicatorColumnsFollow: () => {},
  definitionsSignature: () => '',
}))
vi.mock('../../../hooks/useIndicatorTables', async (load) => ({
  ...(await load()),
  default: (ids, sym, params) => { io.askedTables.push(params); return io.answers },
  useIndicatorTableCatalog: () => [{ def_id: 'u_ba9876543210', name: 'Stats' }],
  useIndicatorTablesFollow: () => {},
}))
vi.mock('../../../hooks/useUserDefinitions', () => ({ useUserDefinitions: () => ({ rows: io.defs }) }))
vi.mock('../WorkspaceContext', () => ({ useWorkspace: () => ({ setGroupSym: () => {} }), useLinkedSym: () => 'NVDA' }))
vi.mock('../../../components/chart/SymbolSearch', () => ({ default: () => <span /> }))
vi.mock('../density/BasicLookSettings', () => ({ default: () => null }))

import IndicatorsWidget from './IndicatorsWidget'
import { paramsOf, withParams, pruned, columnsExtra, settableDefs, paramsText, defIdOfKey } from './indicatorsWidgetSettings'
import { indicatorTablesKey, indicatorTablesFetcher } from '../../../hooks/useIndicatorTables'

const AVG = 'u_0123456789ab'
const STATS = 'u_ba9876543210'
const PLAIN = 'u_cccccccccccc'
const VALUE = `ind:${AVG}.value`
const SLOPE = `ind:${AVG}.slope`
const HOUSE = 'ind:h:rsi'
const DEF = { meta: { name: 'Average' }, inputs: [
  { key: 'length', label: 'Length', type: 'int', default: 20, min: 1, max: 200 },
  { key: 'on', label: 'Smooth', type: 'bool', default: true },
  { key: 'tint', label: 'Tint', type: 'color', default: '#ffffff' }] }
const cell = (value) => ({ cells: { NVDA: { state: 'value', value, t: '2026-12-24' } } })

/** The widget over options that are kept, as the board keeps them. */
function Kept({ first, seen }) {
  const [opts, setOpts] = useState(first)
  return <IndicatorsWidget color="A" opts={opts} onOptsChange={(o) => { seen.push(o); setOpts(o) }} />
}
const mount = (first) => {
  const seen = []
  render(<AuthContext.Provider value={{ user: { id: 7 } }}><Kept first={first} seen={seen} /></AuthContext.Provider>)
  return seen
}
const row = (key) => screen.getAllByTestId('indicators-widget-row').find((r) => r.getAttribute('data-key') === key)
const type = (box, v) => { fireEvent.change(box, { target: { value: v } }); fireEvent.blur(box) }

beforeEach(() => {
  io.asked.length = 0; io.askedTables.length = 0
  io.catalog = [{ key: VALUE, indicator: 'Average', output: 'Value' }, { key: SLOPE, indicator: 'Average', output: 'Slope' }, { key: HOUSE, label: 'RSI' }]
  io.columns = { [VALUE]: cell(1), [SLOPE]: cell(2), [HOUSE]: cell(3) }
  io.answers = { [STATS]: { state: 'empty', name: 'Stats', t: '2026-12-24', why: 'nothing' } }
  io.defs = [{ def_id: AVG, version: 1, definition: DEF }, { def_id: STATS, version: 1, definition: { ...DEF, meta: { name: 'Stats' } } },
    { def_id: PLAIN, version: 1, definition: { meta: { name: 'Plain' }, inputs: [] } }]
})
afterEach(() => { cleanup() })

describe('an indicator’s settings in the widget', () => {
  it('a changed setting goes with the request for every value of that indicator, is kept with the board, and is said on the row', () => {
    const seen = mount({ keys: [VALUE, SLOPE, HOUSE] })
    expect(io.asked.at(-1)).toBe(null)
    fireEvent.click(within(row(VALUE)).getByTestId('indicators-widget-settings'))
    type(within(row(VALUE)).getByLabelText('Length'), '50')
    expect(seen.at(-1)).toEqual({ keys: [VALUE, SLOPE, HOUSE], params: { [AVG]: { length: 50 } } })
    expect(io.asked.at(-1)).toEqual({ settings: { [VALUE]: { length: 50 }, [SLOPE]: { length: 50 } } })
    for (const k of [VALUE, SLOPE]) expect(within(row(k)).getByTestId('indicators-widget-params').textContent).toBe(' · Length 50')
    // only what the indicator reads is offered: a colour changes how a line looks
    expect(within(row(VALUE)).queryByLabelText('Tint')).toBeNull()
  })

  it('"Use its own settings" goes back to the indicator’s defaults and leaves nothing behind; so does typing the default', () => {
    const seen = mount({ keys: [VALUE], params: { [AVG]: { length: 50 } } })
    fireEvent.click(within(row(VALUE)).getByTestId('indicators-widget-settings'))
    fireEvent.click(screen.getByTestId('indicators-widget-defaults'))
    expect(seen.at(-1)).toEqual({ keys: [VALUE] })
    expect(screen.getByTestId('indicators-widget-defaults').disabled).toBe(true)
    expect(screen.queryByTestId('indicators-widget-params')).toBeNull()
    type(screen.getByLabelText('Length'), '30')
    type(screen.getByLabelText('Length'), '20')
    expect(seen.at(-1)).toEqual({ keys: [VALUE] })
    fireEvent.click(screen.getByTestId('indicators-widget-done'))
    expect(screen.queryByTestId('indicators-widget-form')).toBeNull()
  })

  it('a table takes them too, and one indicator’s settings never reach another', () => {
    const seen = mount({ keys: [VALUE], tables: [STATS], params: { [AVG]: { length: 50 } } })
    const block = screen.getByTestId('indicators-widget-table-block')
    fireEvent.click(within(block).getByTestId('indicators-widget-settings'))
    type(within(block).getByLabelText('Length'), '9')
    expect(seen.at(-1).params).toEqual({ [AVG]: { length: 50 }, [STATS]: { length: 9 } })
    expect(io.askedTables.at(-1)[STATS]).toEqual({ length: 9 })
    expect(io.asked.at(-1)).toEqual({ settings: { [VALUE]: { length: 50 } } })
  })

  it('removing an indicator’s last row forgets its settings; removing one of two does not', () => {
    const seen = mount({ keys: [VALUE, SLOPE], params: { [AVG]: { length: 50 } } })
    fireEvent.click(within(row(SLOPE)).getByTestId('indicators-widget-remove'))
    expect(seen.at(-1)).toEqual({ keys: [VALUE], params: { [AVG]: { length: 50 } } })
    fireEvent.click(within(row(VALUE)).getByTestId('indicators-widget-remove'))
    expect(seen.at(-1)).toEqual({ keys: [] })
  })

  it('⛔ CONTROL: no gear on a UCT indicator, on one with nothing to set, or on a board that cannot be changed', () => {
    mount({ keys: [HOUSE, `ind:${PLAIN}.value`, VALUE] })
    expect(within(row(HOUSE)).queryByTestId('indicators-widget-settings')).toBeNull()
    expect(within(row(`ind:${PLAIN}.value`)).queryByTestId('indicators-widget-settings')).toBeNull()
    expect(within(row(VALUE)).getByTestId('indicators-widget-settings')).toBeTruthy()
    cleanup()
    render(<AuthContext.Provider value={{ user: { id: 7 } }}><IndicatorsWidget color="A" opts={{ keys: [VALUE], params: { [AVG]: { length: 50 } } }} /></AuthContext.Provider>)
    expect(screen.queryByTestId('indicators-widget-settings')).toBeNull()
    expect(screen.getByTestId('indicators-widget-params').textContent).toBe(' · Length 50')
  })
})

describe('the kept settings', () => {
  it('⛔ a hand-edited board never reaches the server: only an indicator shown, only plain values', () => {
    const kept = paramsOf({ keys: [VALUE, HOUSE], params: { [AVG]: { length: 5, bad: { a: 1 }, inf: Infinity }, [STATS]: { length: 9 }, nope: { x: 1 } } })
    expect(kept).toEqual({ [AVG]: { length: 5 } })
    for (const p of [null, [], 'x', { [AVG]: [1] }, { [AVG]: null }]) expect(paramsOf({ keys: [VALUE], params: p })).toEqual({})
    expect(columnsExtra([VALUE, HOUSE], {})).toBe(null)
  })
  it('the widget’s look and its lists are never touched, and nothing to forget is the same object', () => {
    const opts = { keys: [VALUE], settings: { density: 'compact' }, other: 1 }
    expect(withParams(opts, AVG, { length: 7 }, DEF)).toEqual({ ...opts, params: { [AVG]: { length: 7 } } })
    expect(pruned(opts)).toBe(opts)
    const held = { ...opts, params: { [AVG]: { length: 7 } } }
    expect(pruned(held)).toBe(held)
  })
  it('settings in words, a switch as on or off', () => {
    const def = settableDefs(io.defs)[AVG]
    expect(paramsText(def, { on: false, length: 5 })).toBe('Length 5, Smooth off')
    expect(Object.keys(settableDefs(io.defs))).toEqual([AVG, STATS])
    expect([VALUE, HOUSE, null].map(defIdOfKey)).toEqual([AVG, null, null])
  })
})

describe('the table request', () => {
  it('carries each indicator’s own settings, and none when there are none', async () => {
    expect(indicatorTablesKey([STATS], 'NVDA', { [AVG]: { length: 5 } })).toEqual(indicatorTablesKey([STATS], 'NVDA'))
    const sent = []
    vi.stubGlobal('fetch', async (_u, init) => { sent.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({}) } })
    try { await indicatorTablesFetcher(indicatorTablesKey([STATS, AVG], 'NVDA', { [STATS]: { length: 9 } })) } finally { vi.unstubAllGlobals() }
    expect(sent).toEqual([{ def_id: STATS, sym: 'NVDA', params: { length: 9 } }, { def_id: AVG, sym: 'NVDA' }])
  })
})
