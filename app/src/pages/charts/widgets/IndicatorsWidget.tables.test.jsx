// (2026-12-28) The My Indicators widget's TABLES: a saved JavaScript indicator's table for the board's symbol. The
// server's answers and the board's symbol are stood in for; the component, its model and the chart's table builder
// are real.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import { AuthContext } from '../../../context/AuthContext'

const io = vi.hoisted(() => ({ sym: 'NVDA', answers: null, tableCatalog: [], asked: [], catalogOn: [], followed: [], defs: [] }))
vi.mock('../../../hooks/useIndicatorColumns', () => ({
  default: () => null,
  useIndicatorColumnCatalog: () => [],
  useIndicatorColumnsFollow: () => {},
  definitionsSignature: (rows) => rows.map((r) => `${r.def_id}:${r.version}`).join(','),
}))
vi.mock('../../../hooks/useIndicatorTables', () => ({
  default: (ids, sym) => { io.asked.push({ ids: [...ids], sym }); return io.answers },
  useIndicatorTableCatalog: (enabled) => { io.catalogOn.push(enabled); return io.tableCatalog },
  useIndicatorTablesFollow: (sig) => { io.followed.push(sig) },
}))
vi.mock('../../../hooks/useUserDefinitions', () => ({ useUserDefinitions: () => ({ rows: io.defs }) }))
vi.mock('../WorkspaceContext', () => ({ useWorkspace: () => ({ setGroupSym: () => {} }), useLinkedSym: () => io.sym }))
vi.mock('../../../components/chart/SymbolSearch', () => ({ default: ({ sym }) => <span data-testid="sym">{sym}</span> }))
vi.mock('../density/BasicLookSettings', () => ({ default: () => null }))

import IndicatorsWidget, { INDICATORS_WIDGET_WORDS as W } from './IndicatorsWidget'
import { TABLE_WORDS } from './indicatorTablesModel'

const STATS = 'u_0123456789ab'
const DASH = 'u_ba9876543210'
const THIRD = 'u_aaaaaaaaaaaa'
const FOURTH = 'u_bbbbbbbbbbbb'
const CATALOG = [{ def_id: STATS, name: 'Stats' }, { def_id: DASH, name: 'Dashboard' }]
const cell = (row, col, text) => ({ row, col, props: { text } })
const OK = { state: 'ok', name: 'Stats', t: '2026-12-24', bars: 400,
  tables: [{ id: 'stats', kind: 'table', born: 0, at: 399, props: { position: 'top_right' }, cells: [cell(0, 0, 'Close'), cell(0, 1, '129.00')] }] }
const mount = (opts, onOptsChange = vi.fn(), user = { id: 7 }) => {
  const view = render(<AuthContext.Provider value={{ user }}><IndicatorsWidget color="A" opts={opts} onOptsChange={onOptsChange} /></AuthContext.Provider>)
  return { onOptsChange, ...view }
}
const blocks = () => screen.queryAllByTestId('indicators-widget-table-block')

beforeEach(() => { io.sym = 'NVDA'; io.answers = { [STATS]: OK }; io.tableCatalog = CATALOG; io.asked.length = 0; io.catalogOn.length = 0; io.followed.length = 0; io.defs = [] })
afterEach(() => { cleanup() })

describe('a table in the widget', () => {
  it('asks the server for exactly the widget’s tables on the board’s symbol, and draws the run’s cells', () => {
    mount({ tables: [STATS] })
    expect(io.asked.at(-1)).toEqual({ ids: [STATS], sym: 'NVDA' })
    expect(blocks().map((b) => [b.getAttribute('data-def'), b.getAttribute('data-state')])).toEqual([[STATS, 'ok']])
    expect(blocks()[0].textContent).toContain('Stats')
    const drawn = screen.getByTestId('indicators-widget-table').querySelector('table')
    expect([...drawn.querySelectorAll('td')].map((td) => td.textContent)).toEqual(['Close', '129.00'])
    expect(screen.getByTestId('indicators-widget-asof').textContent).toBe(`${W.asOf} 2026-12-24`)
    // a widget holding only a table is not "empty"
    expect(screen.queryByTestId('indicators-widget-empty')).toBeNull()
  })

  it('⛔ a table the server refused says WHY in the table’s place', () => {
    io.answers = { [STATS]: { state: 'refused', word: 'Refused', name: 'Stats', why: 'the program stopped: boom' } }
    mount({ tables: [STATS] })
    expect(blocks()[0].getAttribute('data-state')).toBe('refused')
    expect(screen.getByTestId('indicators-widget-table-why').textContent).toBe('The program stopped: boom.')
    expect(screen.queryByTestId('indicators-widget-table')).toBeNull()
  })

  it('a program that drew no table on this symbol says so', () => {
    io.answers = { [STATS]: { state: 'empty', name: 'Stats', t: '2026-12-24', why: "it drew no table on NVDA's bars through 2026-12-24" } }
    mount({ tables: [STATS] })
    expect(screen.getByTestId('indicators-widget-table-why').textContent).toBe("It drew no table on NVDA's bars through 2026-12-24.")
  })

  it('⛔ before the first answer it is waiting; with no symbol it asks for one', () => {
    io.answers = null
    mount({ tables: [STATS] })
    expect(blocks()[0].getAttribute('data-state')).toBe('pending')
    expect(screen.getByTestId('indicators-widget-table-why').textContent).toBe(TABLE_WORDS.pending)
    cleanup()
    io.sym = null
    mount({ tables: [STATS] })
    expect(io.asked.at(-1)).toEqual({ ids: [STATS], sym: null })
    expect(screen.getByTestId('indicators-widget-table-why').textContent).toBe(TABLE_WORDS.noSymbol)
  })

  it('records that draw nothing say so, never an empty box', () => {
    io.answers = { [STATS]: { ...OK, tables: [{ id: 't', kind: 'table', born: 0, at: 0, props: {}, cells: [cell(0, 0, '')] }] } }
    mount({ tables: [STATS] })
    expect(screen.getByTestId('indicators-widget-table-blank').textContent).toBe(TABLE_WORDS.blank)
  })
})

describe('adding and removing a table', () => {
  it('the picker offers the table-drawing indicators not shown yet, and adding writes the layout once', () => {
    const { onOptsChange } = mount({ keys: ['ind:h:rsi'], tables: [STATS] })
    const add = screen.getByTestId('indicators-widget-add-table')
    expect([...add.querySelectorAll('option')].map((o) => [o.value, o.textContent])).toEqual([['', W.addTable], [DASH, 'Dashboard']])
    fireEvent.change(add, { target: { value: DASH } })
    expect(onOptsChange).toHaveBeenCalledTimes(1)
    expect(onOptsChange).toHaveBeenCalledWith({ keys: ['ind:h:rsi'], tables: [STATS, DASH] })
  })

  it('the × on a table removes that table and nothing else', () => {
    const { onOptsChange } = mount({ keys: ['ind:h:rsi'], tables: [STATS, DASH] })
    fireEvent.click(screen.getAllByTestId('indicators-widget-table-remove')[0])
    expect(onOptsChange).toHaveBeenCalledWith({ keys: ['ind:h:rsi'], tables: [DASH] })
  })

  it('⛔ a widget full of tables says so and offers nothing more', () => {
    io.tableCatalog = [...CATALOG, { def_id: THIRD, name: 'Third' }, { def_id: FOURTH, name: 'Fourth' }]
    mount({ tables: [STATS, DASH, THIRD] })
    const add = screen.getByTestId('indicators-widget-add-table')
    expect(add.disabled).toBe(true)
    expect(add.querySelector('option').textContent).toBe(W.tablesFull)
  })

  it('with every table already shown the picker says so, and is off', () => {
    mount({ tables: [STATS, DASH] })
    const add = screen.getByTestId('indicators-widget-add-table')
    expect(add.disabled).toBe(true)
    expect(add.querySelector('option').textContent).toBe(W.noMoreTables)
  })

  it('⛔ a member with no table-drawing indicator sees no table picker at all', () => {
    io.tableCatalog = []
    mount({ keys: ['ind:h:rsi'] })
    expect(screen.queryByTestId('indicators-widget-add-table')).toBeNull()
  })

  it('⛔ CONTROL: a widget nobody can write has no table picker and no ×', () => {
    render(<AuthContext.Provider value={{ user: { id: 7 } }}><IndicatorsWidget color="A" opts={{ tables: [STATS] }} /></AuthContext.Provider>)
    expect(screen.queryByTestId('indicators-widget-add-table')).toBeNull()
    expect(screen.queryByTestId('indicators-widget-table-remove')).toBeNull()
    expect(blocks()).toHaveLength(1)
  })

  it('the table catalog is asked for only with a signed-in member, and a saved change is handed on', () => {
    io.defs = [{ def_id: STATS, version: 2 }]
    mount({ tables: [STATS] }, vi.fn(), null)
    expect(io.catalogOn.at(-1)).toBe(false)
    expect(io.followed.at(-1)).toBe(`${STATS}:2`)
  })
})
