// (2026-12-28) A saved JavaScript indicator's table in the My Indicators widget: the pure half (`indicatorTablesModel.js`).
import { describe, it, expect } from 'vitest'
import { MAX_INDICATOR_TABLES, isDefId, tablesOf, withTable, withoutTable, tableOptions, tableView, tablesAsOf, TABLE_WORDS } from './indicatorTablesModel'

const A = 'u_0123456789ab'
const B = 'u_ba9876543210'
const C = 'u_aaaaaaaaaaaa'
const D = 'u_bbbbbbbbbbbb'

describe('which tables a widget shows', () => {
  it('well-formed ids only, each once, in order, at most the cap', () => {
    expect(tablesOf({ tables: [A, 'nope', A, 7, null, B, 'ind:u_0123456789ab.value', C, D] })).toEqual([A, B, C])
    expect(MAX_INDICATOR_TABLES).toBe(3)
    expect(tablesOf(null)).toEqual([])
    expect(tablesOf({ tables: 'x' })).toEqual([])
    expect(isDefId(A)).toBe(true)
    expect(isDefId('u_0123456789AB')).toBe(false)
    expect(isDefId('u_0123456789abc')).toBe(false)
  })

  it('adding keeps everything else the widget holds, and writes nothing when there is nothing to add', () => {
    const opts = { keys: ['ind:h:rsi'], settings: { bg: '#111' } }
    expect(withTable(opts, A)).toEqual({ keys: ['ind:h:rsi'], settings: { bg: '#111' }, tables: [A] })
    const held = { tables: [A] }
    expect(withTable(held, A)).toBe(held)                    // already there
    expect(withTable(held, 'nope')).toBe(held)               // not an id
    const full = { tables: [A, B, C] }
    expect(withTable(full, D)).toBe(full)                    // no room
    expect(withTable(null, A)).toEqual({ tables: [A] })
  })

  it('removing takes that one and nothing else', () => {
    const opts = { keys: ['ind:h:rsi'], tables: [A, B] }
    expect(withoutTable(opts, A)).toEqual({ keys: ['ind:h:rsi'], tables: [B] })
    expect(withoutTable(opts, C)).toBe(opts)
  })

  it('the picker offers the table-drawing indicators not shown yet, each once, by name', () => {
    const catalog = [{ def_id: A, name: 'Stats' }, { def_id: B, name: 'Dashboard' }, { def_id: B, name: 'Dashboard' },
      { def_id: 'bad', name: 'x' }, null, { def_id: C }]
    expect(tableOptions(catalog, [A])).toEqual([{ defId: B, label: 'Dashboard' }, { defId: C, label: 'Indicator' }])
    expect(tableOptions(null, [])).toEqual([])
  })
})

describe('one table section', () => {
  const catalog = [{ def_id: A, name: 'Stats' }]
  const records = [{ id: 't', kind: 'table', props: {}, cells: [{ row: 0, col: 0, props: { text: 'a' } }] }]

  it('a table the server drew is shown with the bar it is of', () => {
    const v = tableView(A, { state: 'ok', name: 'Stats v2', t: '2026-12-24', bars: 400, tables: records }, catalog, 'NVDA')
    expect(v).toEqual({ defId: A, name: 'Stats v2', state: 'ok', why: '', on: '2026-12-24', bars: 400, tables: records })
  })

  it('⛔ before the first answer it is waiting, named from the catalog, never an empty table', () => {
    expect(tableView(A, undefined, catalog, 'NVDA')).toMatchObject({ state: 'pending', name: 'Stats', why: TABLE_WORDS.pending, tables: [] })
  })

  it('⛔ with no symbol it asks for one', () => {
    expect(tableView(A, undefined, catalog, null)).toMatchObject({ state: 'none', why: TABLE_WORDS.noSymbol })
  })

  it('a program that drew no table says so in a sentence', () => {
    const v = tableView(A, { state: 'empty', name: 'Stats', t: '2026-12-24', why: "it drew no table on NVDA's bars through 2026-12-24" }, catalog, 'NVDA')
    expect(v).toMatchObject({ state: 'empty', on: '2026-12-24', why: "It drew no table on NVDA's bars through 2026-12-24." })
  })

  it('⛔ a refusal is the server’s own sentence, never a blank', () => {
    const v = tableView(A, { state: 'refused', word: 'Refused', reason: 'not-computable', why: 'the program stopped: boom' }, catalog, 'NVDA')
    expect(v).toMatchObject({ state: 'refused', name: 'Stats', why: 'The program stopped: boom.' })
    expect(tableView(A, { state: 'refused', word: 'Late data' }, [], 'NVDA')).toMatchObject({ name: 'Indicator', why: 'Late data.' })
    expect(tableView(A, { state: 'refused' }, [], 'NVDA').why).toBe('Refused.')
  })

  it('⛔ an answer that is not one (ok with no tables, null, a stranger) is named, never drawn', () => {
    for (const bad of [{ state: 'ok', tables: [] }, { state: 'ok' }, null, { state: 'weird' }]) {
      expect(tableView(A, bad, catalog, 'NVDA')).toMatchObject({ state: 'none', why: TABLE_WORDS.noAnswer, tables: [] })
    }
  })

  it('the newest bar among the sections', () => {
    expect(tablesAsOf([{ on: '2026-12-23' }, { on: '' }, { on: '2026-12-24' }])).toBe('2026-12-24')
    expect(tablesAsOf([])).toBe('')
  })
})
