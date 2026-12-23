import { describe, it, expect } from 'vitest'
import {
  DEFAULT_COLUMNS, addableFilters, alertFor, alertSpecOf, canAlert, chipFilters, formulaValue, missingTickers, newTable, orderRows, parseTableId, parseTickers, readDraft, sameTable,
  savedGroups, scanBodyOf, scopeGroups, scopeOf, specOf, tableOf, withColumns, withFilter, withLogic, withScope, writeDraft,
} from './buildTableModel'

const IND = 'ind:u_0123456789ab.out'
const META = { filters: [
  { key: 'list', label: 'My Lists', presets: [{ label: 'Any' }, { label: 'Leaders (3)', op: 'in', value: 'wl:7' }] },
  { key: 'sector', label: 'Sector', presets: [{ label: 'Any' }, { label: 'Technology', op: 'eq', value: 'Technology' }] },
  { key: 'rs_rank', label: 'RS Rank', type: 'range', presets: [{ label: 'Any' }, { label: 'Over 80', op: 'gte', min: 80 }] },
  { key: 'adr_pct', label: 'ADR %', type: 'range', presets: [] },
] }

describe('a table is a saved screen', () => {
  it('round-trips: what is saved opens as the same table, and the ranking or grouped rules of a screen are kept', () => {
    const spec = { filters: [{ key: 'rs_rank', op: 'gte', min: 80 }], sort: { key: 'price', dir: 'asc' }, view: 'momentum', columns: ['price'], indicators: [IND, 'junk'], rank: { top_n: 50 }, logic: { all: [] } }
    const t = tableOf(spec)
    expect(t.columns).toEqual(['ticker', 'price'])
    expect(t.indicators).toEqual([IND])
    expect(sameTable(tableOf(specOf(t)), t)).toBe(true)
    expect(specOf(t)).toMatchObject({ rank: { top_n: 50 }, logic: { all: [] }, view: 'momentum', terminal_table: true })
    expect(scanBodyOf(t)).toMatchObject({ rank: { top_n: 50 }, logic: { all: [] }, view: 'momentum', page: 1, page_size: 100 })
    expect(scanBodyOf(t)).not.toHaveProperty('indicators')
  })
  it('reads filters stored as a map, and a screen saved with no columns through its view', () => {
    const t = tableOf({ filters: { rs_rank: { op: 'gte', min: 90 } }, view: 'x' }, (k) => (k === 'x' ? ['ticker', 'rsi14'] : null))
    expect(t.filters).toEqual([{ op: 'gte', min: 90, key: 'rs_rank' }])
    expect(t.columns).toEqual(['ticker', 'rsi14'])
    expect(tableOf(null).columns).toEqual([...DEFAULT_COLUMNS])
  })
  it('never sends a formula sort to the server, never asks for more than one page holds', () => {
    expect(scanBodyOf({ ...newTable(), sort: { key: IND, dir: 'asc' } })).not.toHaveProperty('sort')
    expect(scanBodyOf(newTable(), 9999).page_size).toBe(500)
  })
})

describe('which stocks', () => {
  it('offers the server\'s own lists and sectors, and names the one a table uses', () => {
    const g = scopeGroups(META)
    expect(g.map((x) => [x.group, x.items.map((i) => i.label)])).toEqual([['My lists', ['Leaders (3)']], ['Sectors', ['Technology']]])
    const t = withScope(newTable(), g[0].items[0].filter)
    expect(t.filters).toEqual([{ key: 'list', op: 'in', value: 'wl:7' }])
    expect(scopeOf(t, g).id).toBe('list:0')
    expect(scopeOf(newTable(), g).id).toBe('uct')
    expect(scopeOf(withScope(t, null), g).id).toBe('all')
    expect(scopeOf({ filters: [{ key: 'list', op: 'in', value: 'wl:99' }] }, g).id).toBe('other')
  })
  it('changing the stocks keeps the filters, and the reverse', () => {
    let t = withFilter(newTable(), 'rs_rank', { op: 'gte', min: 80 })
    t = withScope(t, { key: 'sector', op: 'eq', value: 'Technology' })
    expect(chipFilters(t)).toEqual([{ op: 'gte', min: 80, key: 'rs_rank' }])
    expect(withFilter(t, 'rs_rank', null).filters).toEqual([{ key: 'sector', op: 'eq', value: 'Technology' }])
    expect(addableFilters(META, t).map((f) => f.key)).toEqual(['adr_pct'])
  })
  it('typed tickers: cleaned, de-duplicated, share classes in both spellings, a bad word named', () => {
    expect(parseTickers('nvda, $amd nvda brk.b 12$')).toEqual({ tickers: ['NVDA', 'AMD', 'BRK-B'], bad: ['12$'], over: 0 })
    const t = withScope(newTable(), { key: 'tickers', op: 'in', values: ['NVDA', 'BRK-B', 'ZZZZ'] })
    expect(scanBodyOf(t).filters[0].values).toEqual(['NVDA', 'BRK-B', 'BRK.B', 'ZZZZ'])
    const rows = [{ ticker: 'NVDA' }, { ticker: 'BRK.B' }]
    expect(missingTickers(t, rows, 2)).toEqual(['ZZZZ'])
    expect(missingTickers(withFilter(t, 'rs_rank', { op: 'gte', min: 80 }), rows, 2)).toEqual([])   // a filter dropped it, not the list
  })
})

describe('sorting by a formula', () => {
  const cols = { [IND]: { cells: { A: { state: 'value', value: 2 }, B: { state: 'value', value: 9 }, C: { state: 'refused' }, D: { state: 'signal', fired: true } } } }
  const rows = ['A', 'B', 'C', 'D'].map((ticker) => ({ ticker }))
  it('orders the rows loaded, blanks last both ways, and leaves a server sort alone', () => {
    expect(formulaValue(cols, IND, 'D')).toBe(1)
    expect(orderRows(rows, { key: IND, dir: 'desc' }, cols).map((r) => r.ticker)).toEqual(['B', 'A', 'D', 'C'])
    expect(orderRows(rows, { key: IND, dir: 'asc' }, cols).map((r) => r.ticker)).toEqual(['D', 'A', 'B', 'C'])
    expect(orderRows(rows, { key: 'price', dir: 'asc' }, cols)).toBe(rows)
  })
})

describe('small things', () => {
  it('columns always lead with the ticker', () => expect(withColumns(newTable(), ['price', 'price']).columns).toEqual(['ticker', 'price']))
  it('tables are listed before other screens', () => {
    expect(savedGroups([{ id: 1, name: 'S', spec: {} }, { id: 2, name: 'T', spec: { terminal_table: true } }])).toEqual([
      { group: 'My tables', items: [{ id: 2, name: 'T' }] }, { group: 'My screens', items: [{ id: 1, name: 'S' }] }])
  })
  it('a table number', () => expect(['12', '#12', '0', 'x', ''].map(parseTableId)).toEqual([12, 12, null, null, null]))
  it('a draft is kept per table and survives broken storage', () => {
    const m = new Map()
    const st = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }
    const t = withColumns(newTable(), ['price'])
    writeDraft(4, t, st)
    expect(sameTable(readDraft(4, st), t)).toBe(true)
    expect(readDraft(null, st)).toBeNull()
    writeDraft(4, null, st)
    expect(m.size).toBe(0)
    expect(readDraft(4, { getItem: () => { throw new Error('no') } })).toBeNull()
  })
})

describe('an alert on a table', () => {
  const t = withFilter(newTable(), 'rs_rank', { op: 'gte', min: 80 })
  it('watches which stocks, never the columns or the sort', () => {
    expect(alertSpecOf(t)).toEqual({ filters: t.filters })
    expect(alertSpecOf(withColumns(t, ['price']))).toEqual(alertSpecOf(t))
    expect(alertSpecOf({ ...t, rest: { rank: { top_n: 5 } } })).toMatchObject({ rank: { top_n: 5 }, sort: { key: 'rs_rank' } })
  })
  it('needs something a stock can start or stop passing', () => {
    expect([canAlert(newTable()), canAlert(t), canAlert(withLogic(newTable(), { op: 'and' }))]).toEqual([false, true, true])
    expect(withLogic(withLogic(t, { op: 'and' }), null)).toEqual(t)
  })
  it('finds the live alert of this table, and says when it watches an earlier version', () => {
    const spec = { filters: [{ value: 'uct', op: 'eq', key: 'universe' }, { min: 80, key: 'rs_rank', op: 'gte' }] }   // the server sorts keys
    const a = [{ id: 1, saved_screen_id: 4, suspended: false, spec }, { id: 2, saved_screen_id: 4, suspended: true, spec: {} }, { id: 3, saved_screen_id: 5, suspended: false, spec }]
    expect(alertFor(a, 4, t)).toEqual({ alert: a[0], stale: false })
    expect(alertFor(a, 4, newTable()).stale).toBe(true)
    expect(alertFor(a, 9, t)).toBeNull()
  })
})
