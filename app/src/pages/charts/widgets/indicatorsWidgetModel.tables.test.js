// (2026-12-28) "Show its table on my board": an indicator's TABLE sent through the board's one door (`planBoardPin`,
// under the table's own key).
import { describe, it, expect } from 'vitest'
import { planBoardPin, tableKeyOf, tableIdOf, pinSentence, BASE_TAB, PIN_ALREADY, PIN_ADDED, PIN_NEW, PIN_BAD, PIN_TABLE_LABEL, PIN_LABEL } from './indicatorsWidgetModel'
import { MAX_INDICATOR_TABLES } from './indicatorTablesModel'

const A = 'u_0123456789ab'
const B = 'u_ba9876543210'
const C = 'u_aaaaaaaaaaaa'
const D = 'u_bbbbbbbbbbbb'
const OUT = `ind:${A}.value`
const chart = { id: 'c1', type: 'chart', opts: {} }

describe('the table’s key', () => {
  it('names a saved indicator’s table, and reads back to its id', () => {
    expect(tableKeyOf(A)).toBe(`tbl:${A}`)
    expect(tableIdOf(tableKeyOf(A))).toBe(A)
  })

  it('⛔ nothing else is a table key: an output’s key, a malformed id, not a string', () => {
    for (const bad of [OUT, 'tbl:', 'tbl:u_short', `tbl:${A}x`, `TBL:${A}`, '', null, undefined, 7]) expect(tableIdOf(bad)).toBe(null)
    for (const bad of ['nope', '', null, OUT]) expect(tableKeyOf(bad)).toBe(null)
  })

  it('its own label, told apart from the output’s', () => {
    expect(PIN_TABLE_LABEL).toMatch(/table/)
    expect(PIN_TABLE_LABEL).not.toBe(PIN_LABEL)
  })
})

describe('where a table goes on the board', () => {
  it('a board with no My Indicators widget gets one seeded with the table', () => {
    expect(planBoardPin([chart], tableKeyOf(A))).toEqual({ how: PIN_NEW, seed: { tables: [A] } })
    expect(planBoardPin(null, tableKeyOf(A))).toEqual({ how: PIN_NEW, seed: { tables: [A] } })
  })

  it('it joins the first My Indicators widget with room for a table, keeping what the widget holds', () => {
    const w = { id: 'i1', type: 'indicators', opts: { keys: [OUT], tables: [B], settings: { a: 1 } } }
    expect(planBoardPin([chart, w], tableKeyOf(A)))
      .toEqual({ how: PIN_ADDED, id: 'i1', tabId: BASE_TAB, opts: { keys: [OUT], tables: [B, A], settings: { a: 1 } } })
  })

  it('⛔ a widget that already shows it is left alone, wherever it is', () => {
    const full = { id: 'i1', type: 'indicators', opts: { tables: [B] } }
    const held = { id: 'w1', type: 'watchlist', opts: {}, wtabs: [{ id: 'wtabc', type: 'indicators', opts: { tables: [A] } }] }
    expect(planBoardPin([full, held], tableKeyOf(A))).toEqual({ how: PIN_ALREADY })
  })

  it('⛔ room for a table is the tables’ own: a widget full of VALUES still takes one, one full of TABLES does not', () => {
    const values = { id: 'i1', type: 'indicators', opts: { keys: Array.from({ length: 8 }, (_, i) => `ind:u_00000000000${i}.value`) } }
    expect(planBoardPin([values], tableKeyOf(A)).how).toBe(PIN_ADDED)
    const tables = { id: 'i2', type: 'indicators', opts: { tables: [B, C, D] } }
    expect(MAX_INDICATOR_TABLES).toBe(3)
    expect(planBoardPin([tables], tableKeyOf(A))).toEqual({ how: PIN_NEW, seed: { tables: [A] } })
    const tab = { id: 'w1', type: 'watchlist', opts: {}, wtabs: [{ id: 'wtabc', type: 'indicators', opts: {} }] }
    expect(planBoardPin([tables, tab], tableKeyOf(A))).toEqual({ how: PIN_ADDED, id: 'w1', tabId: 'wtabc', opts: { tables: [A] } })
  })

  it('⛔ CONTROL: an output’s key still goes where an output goes, and a broken table key goes nowhere', () => {
    const w = { id: 'i1', type: 'indicators', opts: { tables: [A] } }
    expect(planBoardPin([w], OUT)).toEqual({ how: PIN_ADDED, id: 'i1', tabId: BASE_TAB, opts: { tables: [A], keys: [OUT] } })
    expect(planBoardPin([w], 'tbl:u_short')).toEqual({ how: PIN_BAD })
  })

  it('every outcome has the board’s sentence', () => {
    for (const how of [PIN_ADDED, PIN_ALREADY, PIN_NEW]) expect(pinSentence(how)).toMatch(/My Indicators/)
  })
})
