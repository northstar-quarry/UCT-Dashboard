// ⭐ (2026-12-28) "My Indicators", the board widget, drawn (`IndicatorsWidget.jsx`). The server's answer and the board's
// symbol are stood in for; everything between them and the screen is the real component and its real model.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import { AuthContext } from '../../../context/AuthContext'

const io = vi.hoisted(() => ({ sym: 'NVDA', columns: null, catalog: [], asked: [], catalogOn: [], setGroupSym: null, defs: [], followed: [] }))
vi.mock('../../../hooks/useIndicatorColumns', () => ({
  default: (keys, syms) => { io.asked.push({ keys: [...keys], syms: [...syms] }); return io.columns },
  useIndicatorColumnCatalog: (enabled) => { io.catalogOn.push(enabled); return io.catalog },
  useIndicatorColumnsFollow: (sig) => { io.followed.push(sig) },
  definitionsSignature: (rows) => rows.map((r) => `${r.def_id}:${r.version}`).join(','),
}))
vi.mock('../../../hooks/useUserDefinitions', () => ({ useUserDefinitions: () => ({ rows: io.defs }) }))
// (2026-12-28) the widget's tables have their own file (`IndicatorsWidget.tables.test.jsx`): none here
vi.mock('../../../hooks/useIndicatorTables', () => ({ default: () => null, useIndicatorTableCatalog: () => [], useIndicatorTablesFollow: () => {} }))
vi.mock('../WorkspaceContext', () => ({
  useWorkspace: () => ({ setGroupSym: io.setGroupSym }),
  useLinkedSym: () => io.sym,
}))
vi.mock('../../../components/chart/SymbolSearch', () => ({
  default: ({ sym, onSymbolChange }) => <button type="button" data-testid="sym" onClick={() => onSymbolChange('amd')}>{sym || 'Search ticker'}</button>,
}))
vi.mock('../density/BasicLookSettings', () => ({ default: () => null }))

import IndicatorsWidget, { INDICATORS_WIDGET_WORDS as W } from './IndicatorsWidget'
import { MAX_INDICATOR_ROWS } from './indicatorsWidgetModel'

const MINE = 'ind:u_0123456789ab.value'
const OTHER = 'ind:u_ba9876543210.average'
const RSI = 'ind:h:rsi'
const CATALOG = [
  { key: MINE, label: 'Gap: value', indicator: 'Gap', output: 'value' },
  { key: OTHER, label: 'Slow average' },
  { key: RSI, label: 'RSI' },
]
const COLUMNS = {
  [MINE]: { label: 'Gap: value', cells: { NVDA: { state: 'value', value: 3.14159, t: '2026-12-24' } } },
  [OTHER]: { label: 'Slow average', cells: { NVDA: { state: 'refused', word: 'Refused', why: 'It reads SPY, which a table column cannot.' } } },
}
const mount = (opts, onOptsChange = vi.fn(), user = { id: 7 }) => {
  const view = render(<AuthContext.Provider value={{ user }}><IndicatorsWidget color="A" opts={opts} onOptsChange={onOptsChange} /></AuthContext.Provider>)
  return { onOptsChange, ...view }
}
const rows = () => screen.queryAllByTestId('indicators-widget-row')

beforeEach(() => { io.sym = 'NVDA'; io.columns = COLUMNS; io.catalog = CATALOG; io.asked.length = 0; io.catalogOn.length = 0; io.setGroupSym = vi.fn(); io.defs = []; io.followed.length = 0 })
afterEach(() => { cleanup() })

describe('the rows', () => {
  it('asks the server for exactly the widget’s outputs on the board’s symbol, and draws its answer', () => {
    mount({ keys: [MINE, OTHER] })
    expect(io.asked.at(-1)).toEqual({ keys: [MINE, OTHER], syms: ['NVDA'] })
    expect(rows().map((r) => [r.getAttribute('data-key'), r.getAttribute('data-state')])).toEqual([[MINE, 'value'], [OTHER, 'refused']])
    expect(rows()[0].textContent).toContain('Gap')
    expect(rows()[0].textContent).toContain('value')
    expect(screen.getAllByTestId('indicators-widget-value').map((v) => v.textContent)).toEqual(['3.14', 'Refused'])
    expect(screen.getByTestId('indicators-widget-asof').textContent).toBe(`${W.asOf} 2026-12-24`)
  })

  it('⛔ a value the server refused says WHY on the row itself, never only in a tooltip', () => {
    mount({ keys: [MINE, OTHER] })
    const why = screen.getAllByTestId('indicators-widget-why')
    expect(why).toHaveLength(1)
    expect(why[0].textContent).toBe('It reads SPY, which a table column cannot.')
    expect(rows()[1].contains(why[0])).toBe(true)
  })

  it('⛔ with no symbol nothing is asked and nothing reads as a value', () => {
    io.sym = null
    mount({ keys: [MINE] })
    expect(io.asked.at(-1)).toEqual({ keys: [MINE], syms: [] })
    expect(screen.getByTestId('indicators-widget-value').textContent).toBe('-')
    expect(screen.getByTestId('indicators-widget').textContent).toContain(W.noSymbol)
    expect(screen.getByTestId('indicators-widget-asof').textContent).toBe(W.closedBar)
  })

  it('before the first answer a row is waiting, not zero', () => {
    io.columns = null
    mount({ keys: [MINE] })
    expect(rows()[0].getAttribute('data-state')).toBe('pending')
    expect(screen.getByTestId('indicators-widget-value').textContent).toBe('…')
  })
})

describe('adding and removing', () => {
  it('the picker offers what is not in the widget yet, the member’s own first, and adding writes the layout once', () => {
    const { onOptsChange } = mount({ keys: [MINE], settings: { bg: '#111' } })
    const add = screen.getByTestId('indicators-widget-add')
    expect([...add.querySelectorAll('optgroup')].map((g) => [g.label, [...g.querySelectorAll('option')].map((o) => o.value)]))
      .toEqual([['Your indicators', [OTHER]], ['UCT indicators', [RSI]]])
    fireEvent.change(add, { target: { value: RSI } })
    expect(onOptsChange).toHaveBeenCalledTimes(1)
    expect(onOptsChange).toHaveBeenCalledWith({ keys: [MINE, RSI], settings: { bg: '#111' } })
  })

  it('the × on a row removes that output and nothing else', () => {
    const { onOptsChange } = mount({ keys: [MINE, OTHER], settings: { bg: '#111' } })
    const x = screen.getAllByTestId('indicators-widget-remove')
    expect(x[1].getAttribute('aria-label')).toBe('Remove Slow average')
    fireEvent.click(x[1])
    expect(onOptsChange).toHaveBeenCalledWith({ keys: [MINE], settings: { bg: '#111' } })
  })

  it('⛔ a full widget says so and offers nothing more', () => {
    const many = Array.from({ length: MAX_INDICATOR_ROWS }, (_, i) => `ind:h:k${i}`)
    const { onOptsChange } = mount({ keys: many })
    const add = screen.getByTestId('indicators-widget-add')
    expect(add.disabled).toBe(true)
    expect(add.querySelector('option').textContent).toBe(W.full)
    fireEvent.change(add, { target: { value: RSI } })
    expect(onOptsChange).not.toHaveBeenCalled()
  })

  it('⛔ CONTROL: a widget nobody can write (no onOptsChange) has no picker and no ×', () => {
    render(<AuthContext.Provider value={{ user: { id: 7 } }}><IndicatorsWidget color="A" opts={{ keys: [MINE] }} /></AuthContext.Provider>)
    expect(screen.queryByTestId('indicators-widget-add')).toBeNull()
    expect(screen.queryByTestId('indicators-widget-remove')).toBeNull()
    expect(rows()).toHaveLength(1)
  })
})

describe('the empty widget', () => {
  it('a member with saved indicators is told to choose one', () => {
    mount({})
    expect(screen.getByTestId('indicators-widget-empty').textContent).toBe(W.empty)
    expect(rows()).toHaveLength(0)
  })
  it('a member with none of their own is told how to make one, and can still add UCT’s', () => {
    io.catalog = CATALOG.filter((c) => c.key.startsWith('ind:h:'))
    mount({})
    expect(screen.getByTestId('indicators-widget-empty').textContent).toBe(W.none)
    expect(screen.getByTestId('indicators-widget-add').disabled).toBe(false)
  })
  it('with no catalog at all the picker says there is nothing to add, and is off', () => {
    io.catalog = []
    mount({})
    const add = screen.getByTestId('indicators-widget-add')
    expect(add.disabled).toBe(true)
    expect(add.querySelector('option').textContent).toBe(W.noneToAdd)
  })
  it('the catalog is asked for only with a signed-in member', () => {
    mount({}, vi.fn(), null)
    expect(io.catalogOn.at(-1)).toBe(false)
    cleanup()
    mount({})
    expect(io.catalogOn.at(-1)).toBe(true)
  })
})

describe('the symbol', () => {
  it('its own symbol box changes the board’s symbol for its link group, upper-cased', () => {
    mount({ keys: [MINE] })
    expect(screen.getByTestId('sym').textContent).toBe('NVDA')
    fireEvent.click(screen.getByTestId('sym'))
    expect(io.setGroupSym).toHaveBeenCalledWith('A', 'AMD')
  })
})

describe('the member’s saved indicators', () => {
  it('⛔ a save, a new version or a delete while the widget is open is handed on: the picker and the values follow it', () => {
    io.defs = [{ def_id: 'u_0123456789ab', version: 1 }]
    const view = mount({ keys: [MINE] })
    expect(io.followed.at(-1)).toBe('u_0123456789ab:1')
    io.defs = [{ def_id: 'u_0123456789ab', version: 2 }, { def_id: 'u_ba9876543210', version: 1 }]
    view.rerender(<AuthContext.Provider value={{ user: { id: 7 } }}><IndicatorsWidget color="A" opts={{ keys: [MINE] }} onOptsChange={vi.fn()} /></AuthContext.Provider>)
    expect(io.followed.at(-1)).toBe('u_0123456789ab:2,u_ba9876543210:1')
  })
})

