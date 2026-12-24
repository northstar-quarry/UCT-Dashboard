// One widget's own look (widgetLook.js): the table of fine settings, what each kind of widget is offered, and that
// each setting changes what is DRAWN. Asserted by the DOM, never by component state.
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { LOOK_OPTIONS, LOOK_KEYS, KINDS, optionsFor, groupsFor, lookOf, storedLook, shapeRows, kindOf, RESET_LOOK } from './widgetLook'
import { LOOKS } from './DayViews'
import { cleanBag } from './boardModel'
import BarView, { THICKNESS, spreadRow, SPREAD_MAX } from '../components/notebook/widgets/builtViews/BarView'
import EngineWidget from './EngineWidget'

const M = (label, fmt, unit = 'trades', kind = 'sum') => ({ label, unit, kind, fmt })
const BASE = { sourceKey: 'closed_trades', title: 'w', share: false, rangeLabel: 'Last 90 days', count: 28 }
const row = (label, v1) => ({ label, label2: null, v1, n1: 3, s1: '', n: 3 })
const ROWS = [row('VCP', 300), row('Flag', -200), row('Base', 900), row('EP', null), row('Gap', 50)]
const BAR = { ...BASE, view: 'bar', measures: [M('Net P&L', 'money')], value: {}, rows: ROWS, footnotes: ['A note under it.'] }
const LIST = { ...BAR, view: 'list' }
const NUM = { ...BASE, view: 'number', measures: [M('Net P&L', 'money')], value: { v1: 120, n1: 28, s1: '', n: 28 } }
const LINE = { ...BASE, view: 'line', measures: [M('Net P&L', 'money')], value: {}, series: [row('2026-10-01', 10), row('2026-10-02', 30), row('2026-10-03', 20)] }
const labels = p => p.rows.map(r => r.label)

describe('the table of fine settings', () => {
  it('every setting has a unique storable key, a group, a name and a kind that offers it', () => {
    expect(new Set(LOOK_KEYS).size).toBe(LOOK_KEYS.length)
    for (const o of LOOK_OPTIONS) {
      expect(o.key).toMatch(/^[a-z]+$/)                       // a key the server's flat bag accepts
      expect(o.name && o.group).toBeTruthy()
      expect(o.on.length).toBeGreaterThan(0)
      for (const k of o.on) expect(KINDS).toContain(k)
      if (o.kind === 'choice') { expect(o.options.length).toBeGreaterThan(1); expect(o.def).toBe(o.options[0][0]) }
      expect(o.name).not.toMatch(/^[A-Z][a-z]+ [A-Z][a-z]/)   // sentence case, never Title Case
    }
  })

  it('a kind is offered its own settings and no other kind\'s', () => {
    const keys = k => optionsFor(k).map(o => o.key)
    expect(keys('part')).toEqual(['head', 'card'])
    expect(keys('number')).toEqual(['head', 'card', 'fig', 'align', 'counts', 'notes'])
    expect(keys('bar')).toEqual(['head', 'card', 'rows', 'sort', 'thick', 'tone', 'notes'])
    expect(keys('line')).toEqual(['head', 'card', 'dots', 'fill', 'dd', 'notes'])
    expect(keys('list')).toEqual(['head', 'card', 'rows', 'sort', 'dense', 'bars', 'notes'])
    expect(keys('table')).toEqual(['head', 'card', 'rows', 'sort', 'dense', 'notes'])
    expect(keys('something new')).toEqual(['head', 'card'])
    // a bar payload drawn as columns or a calendar: its rows are days in order, so no order, count or bar settings
    for (const k of Object.keys(LOOKS)) expect(keys(k)).toEqual(['head', 'card', 'notes'])
    for (const k of ['compare', 'progress', 'scatter', 'heat']) expect(keys(k)).toEqual(['head', 'card', 'notes'])
    expect(groupsFor('bar').map(g => g[0])).toEqual(['Frame', 'Rows', 'Bars', 'Notes'])
  })

  it('an unset or unknown stored value reads as the default; the default is never stored', () => {
    expect(lookOf('bar', null)).toEqual({ head: true, card: 'board', rows: 'all', sort: 'ranked', thick: 'regular', tone: 'sign', notes: true })
    expect(lookOf('bar', { thick: 'huge', head: 'no', rows: 5 }).thick).toBe('regular')
    expect(lookOf('bar', { thick: 'huge', head: 'no', rows: 5 }).head).toBe(true)
    expect(lookOf('bar', { rows: 5 }).rows).toBe('all')        // the stored value is the text '5'
    expect(lookOf('bar', { rows: '5', head: false })).toMatchObject({ rows: '5', head: false })
    expect(storedLook('thick', 'regular')).toBeUndefined()
    expect(storedLook('thick', 'thin')).toBe('thin')
    expect(storedLook('thick', 'huge')).toBeUndefined()
    expect(storedLook('head', true)).toBeUndefined()
    expect(storedLook('head', false)).toBe(false)
    expect(storedLook('nope', 'x')).toBeUndefined()
    expect(Object.keys(RESET_LOOK)).toEqual(LOOK_KEYS)
  })

  it('every non-default value survives the board\'s own save filter', () => {
    const bag = {}
    for (const o of LOOK_OPTIONS) bag[o.key] = o.kind === 'tick' ? false : o.options.at(-1)[0]
    expect(cleanBag(bag)).toEqual(bag)                         // nothing dropped: fits the flat bag and its size
  })
})

describe('kindOf: what a widget is drawn as', () => {
  it('a table when shown as one, its own drawing of a bar payload, a piece, else its view', () => {
    expect(kindOf({ view: 'bar' })).toBe('bar')
    expect(kindOf({ view: 'bar', look: 'columns' })).toBe('columns')
    expect(kindOf({ view: 'bar', look: 'months' })).toBe('months')
    expect(kindOf({ view: 'bar', look: 'months', table: true })).toBe('table')
    expect(kindOf({ view: 'line', look: 'columns' })).toBe('line')     // a look only redraws a bar payload
    expect(kindOf({ view: 'bar', look: 'unknown' })).toBe('bar')
    expect(kindOf({ part: true, view: 'bar' })).toBe('part')
    expect(kindOf({})).toBe('number')
    for (const k of Object.keys(LOOKS)) expect(KINDS).toContain(k)       // every look the board draws is a kind
  })

  it('a calendar keeps every day whatever row count a bar would have stored', () => {
    const days = { ...BAR, rows: [1, 2, 3, 4, 5, 6, 7].map(d => row(`2026-10-0${d}`, d * 10)) }
    render(<EngineWidget card={{ payload: days }} width={400} look="columns" opts={{ rows: '5', sort: 'high' }} />)
    expect(screen.queryByText(/more not shown/)).toBeNull()
    render(<EngineWidget card={{ payload: days }} width={400} opts={{ rows: '5' }} />)     // CONTROL: a plain bar chart does cut
    expect(screen.getByText('2 more not shown.')).toBeTruthy()
  })
})

describe('shapeRows: the member\'s order and count', () => {
  it('orders by the first figure, a row without one last, ties in the ranked order', () => {
    expect(labels(shapeRows(BAR, { sort: 'high', rows: 'all' }))).toEqual(['Base', 'VCP', 'Gap', 'Flag', 'EP'])
    expect(labels(shapeRows(BAR, { sort: 'low', rows: 'all' }))).toEqual(['Flag', 'Gap', 'VCP', 'Base', 'EP'])
    expect(labels(shapeRows(BAR, { sort: 'name', rows: 'all' }))).toEqual(['Base', 'EP', 'Flag', 'Gap', 'VCP'])
  })

  it('a shorter list says how many it left out, added to what the server already cut', () => {
    const cut = shapeRows({ ...BAR, truncated: 4 }, { sort: 'ranked', rows: '5' })
    expect(cut.rows).toHaveLength(5)
    expect(cut.truncated).toBe(4)
    const two = shapeRows({ ...BAR, rows: [...ROWS, row('X', 1), row('Y', 2)], truncated: 4 }, { sort: 'high', rows: '5' })
    expect(labels(two)).toEqual(['Base', 'VCP', 'Gap', 'Y', 'X'])
    expect(two.truncated).toBe(6)
  })

  it('the default look hands back the very same payload, and the payload is never changed', () => {
    const before = JSON.stringify(BAR)
    expect(shapeRows(BAR, lookOf('bar', null))).toBe(BAR)
    shapeRows(BAR, { sort: 'high', rows: '5' })
    expect(JSON.stringify(BAR)).toBe(before)
    expect(shapeRows(LINE, { sort: 'high', rows: '5' })).toBe(LINE)   // no rows to shape
    expect(shapeRows(null, {})).toBeNull()
  })
})

describe('a setting changes what is drawn', () => {
  const bars = c => [...c.querySelectorAll('rect[data-measure]')]
  it('bar thickness and one colour', () => {
    const a = render(<BarView params={BAR} width={400} board />)
    expect(bars(a.container)[0].getAttribute('height')).toBe(String(THICKNESS.regular))
    const signed = new Set(bars(a.container).map(b => b.getAttribute('class')))
    expect(signed.size).toBe(2)                                // gains one class, losses another
    a.unmount()
    const b = render(<BarView params={BAR} width={400} board look={{ thick: 'thin', tone: 'plain' }} />)
    expect(bars(b.container)[0].getAttribute('height')).toBe(String(THICKNESS.thin))
    expect(new Set(bars(b.container).map(x => x.getAttribute('class'))).size).toBe(1)
    expect(THICKNESS.thin).toBeLessThan(THICKNESS.regular)
    expect(THICKNESS.thick).toBeGreaterThan(THICKNESS.regular)
  })

  it('the widget applies rows shown and order, and says what it left out', () => {
    const { container } = render(<EngineWidget card={{ payload: BAR }} width={400} opts={{ rows: '5', sort: 'high' }} />)
    expect(container.querySelectorAll('rect[data-measure]')).toHaveLength(4)   // five rows, one has no figure
    expect(screen.queryByText(/more not shown/)).toBeNull()                    // five of five: nothing cut
    const wide = { ...BAR, rows: [...ROWS, row('X', 1), row('Y', 2)] }
    render(<EngineWidget card={{ payload: wide }} width={400} opts={{ rows: '5' }} />)
    expect(screen.getByText('2 more not shown.')).toBeTruthy()
  })

  it('notes under a widget can be switched off', () => {
    const on = render(<EngineWidget card={{ payload: BAR }} width={400} />)
    expect(screen.getByText('A note under it.')).toBeTruthy()
    on.unmount()
    render(<EngineWidget card={{ payload: BAR }} width={400} opts={{ notes: false }} />)
    expect(screen.queryByText('A note under it.')).toBeNull()
  })

  it('a figure: size, centring and the "made from" line', () => {
    const a = render(<EngineWidget card={{ payload: NUM }} />)
    const view = () => screen.getByTestId('built-number-view')
    expect(view().getAttribute('data-fig')).toBeNull()
    expect(view().hasAttribute('data-lone')).toBe(true)             // one figure alone takes the room
    expect(view().getAttribute('data-align')).toBeNull()
    const foot = () => screen.getByTestId('figure-foot').textContent
    expect(foot()).toBe('28 trades')
    a.unmount()
    render(<EngineWidget card={{ payload: NUM }} opts={{ fig: 'l', align: 'center', counts: false }} />)
    expect(view().getAttribute('data-fig')).toBe('l')
    expect(view().getAttribute('data-align')).toBe('center')
    expect(foot()).toBe('')                                          // "28 trades" is gone; its room stays
    expect(view().textContent).toContain('+$120.00')
  })

  it('a line: its fill, and its points resting hidden unless the member marks each period', () => {
    const a = render(<EngineWidget card={{ payload: LINE }} width={400} opts={{ dots: true }} />)
    expect(a.container.querySelectorAll('[data-area]').length).toBeGreaterThan(0)
    expect(screen.getByTestId('built-line-view').getAttribute('data-dots')).toBeNull()
    a.unmount()
    const b = render(<EngineWidget card={{ payload: LINE }} width={400} opts={{ fill: false }} />)
    expect(b.container.querySelectorAll('[data-area]')).toHaveLength(0)
    expect(screen.getByTestId('built-line-view').getAttribute('data-dots')).toBe('off')
    expect(b.container.querySelectorAll('circle:not([data-now] *)').length).toBe(3)    // still there for the pointer and keyboard
  })

  it('a list: its small bars and compact rows', () => {
    const a = render(<EngineWidget card={{ payload: LIST }} />)
    const bars = c => c.querySelectorAll('li i[data-dir]').length
    expect(bars(a.container)).toBeGreaterThan(0)
    a.unmount()
    const b = render(<EngineWidget card={{ payload: LIST }} opts={{ bars: false, dense: 'compact' }} />)
    expect(bars(b.container)).toBe(0)
    expect(screen.getByTestId('built-list-view').hasAttribute('data-dense')).toBe(true)
  })

  it('shown as a table, a widget takes the table\'s settings', () => {
    render(<EngineWidget card={{ payload: BAR }} asTable opts={{ dense: 'compact', rows: '5', sort: 'name' }} />)
    const t = screen.getByTestId('built-table-alt')
    expect(t.hasAttribute('data-dense')).toBe(true)
    expect([...t.querySelectorAll('tbody tr')].map(r => r.children[0].textContent)).toEqual(['Base', 'EP', 'Flag', 'Gap', 'VCP'])
  })
})

describe('bars share the room a tall frame leaves (a board)', () => {
  it('spreadRow: never below natural, never more than twice, and only with room to spare', () => {
    expect(spreadRow(30, 4, 0)).toBe(30)                       // no room measured: natural
    expect(spreadRow(30, 4, 100)).toBe(30)                     // less room than the rows need: natural (the frame scrolls)
    expect(spreadRow(30, 4, 200, 10)).toBe(45)                 // (200 - 20) / 4
    expect(spreadRow(30, 2, 600, 10)).toBe(30 * SPREAD_MAX)    // capped: two bars never drift apart
    expect(spreadRow(30, 0, 600)).toBe(30)
    // a little too tall: the rows close up to fit, never under what the bars need; far too tall: natural, and it scrolls
    expect(spreadRow(30, 9, 274, 10, 22)).toBe(28)
    expect(spreadRow(30, 12, 274, 10, 22)).toBe(30)
    expect(spreadRow(30, 9, 274, 10)).toBe(30)
  })

  it('closes its rows up to fit a card a little too short, down to 24 px a row and no further', () => {
    const h = c => Number(c.querySelector('[data-testid="built-bar-view"]').getAttribute('height'))
    const at = (height) => { const r = render(<BarView params={BAR} width={400} board height={height} />); const x = h(r.container); r.unmount(); return x }
    const n = BAR.rows.length
    const pad = at(1) - 30 * n                       // far too short: the natural rows, and the card scrolls
    expect(at(26 * n + pad)).toBe(26 * n + pad)
    expect(at(24 * n + pad)).toBe(24 * n + pad)
    expect(at(23 * n + pad)).toBe(30 * n + pad)
  })

  it('a board\'s bar chart grows into its room; a note\'s embed never does', () => {
    const h = c => Number(c.querySelector('[data-testid="built-bar-view"]').getAttribute('height'))
    const a = render(<BarView params={BAR} width={400} board />)
    const natural = h(a.container)
    a.unmount()
    const b = render(<BarView params={BAR} width={400} board height={natural + 60} />)
    expect(h(b.container)).toBeGreaterThan(natural)
    expect(h(b.container)).toBeLessThanOrEqual(natural + 60)
    b.unmount()
    const c = render(<BarView params={BAR} width={400} height={natural + 60} />)
    expect(h(c.container)).toBe(natural)
  })
})
