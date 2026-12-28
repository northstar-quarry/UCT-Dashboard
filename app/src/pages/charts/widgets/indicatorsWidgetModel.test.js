// ⭐ (2026-12-28) "My Indicators", the board widget: its pure half (`indicatorsWidgetModel.js`).
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { MAX_INDICATOR_ROWS, keysOf, hasRoom, withKey, withoutKey, nameOf, rowsOf, asOfOf, addGroups, hasOwn } from './indicatorsWidgetModel'

const MINE = 'ind:u_0123456789ab.value'
const MINE2 = 'ind:u_0123456789ab.signal'
const OTHER = 'ind:u_ba9876543210.average'
const RSI = 'ind:h:rsi'
const MACD = 'ind:h:macd.histogram'
const CATALOG = [
  { key: MINE, label: 'Gap: value', indicator: 'Gap', output: 'value', defId: 'u_0123456789ab' },
  { key: MINE2, label: 'Gap: signal', indicator: 'Gap', output: 'signal', defId: 'u_0123456789ab' },
  { key: OTHER, label: 'Slow average' },
  { key: RSI, label: 'RSI' },
  { key: MACD, label: 'MACD: MACD Histogram' },
]

describe('the outputs a widget keeps', () => {
  it('are well-formed indicator column keys, each once, in the member’s order', () => {
    expect(keysOf({ keys: [RSI, MINE, RSI, 'close', 42, null, 'ind:u_xyz.value', OTHER] })).toEqual([RSI, MINE, OTHER])
    expect(keysOf(null)).toEqual([])
    expect(keysOf({ keys: 'ind:h:rsi' })).toEqual([])
  })

  it('⛔ are never more than the server computes in one request, and the two caps are one number', () => {
    const py = fs.readFileSync(path.join(process.cwd(), '..', 'api', 'services', 'indicator_columns.py'), 'utf8')
    const m = /^MAX_COLUMNS\s*=\s*(\d+)/m.exec(py)
    expect(m, 'MAX_COLUMNS in indicator_columns.py').toBeTruthy()
    expect(MAX_INDICATOR_ROWS).toBe(Number(m[1]))
    const many = Array.from({ length: MAX_INDICATOR_ROWS + 3 }, (_, i) => `ind:h:k${i}`)
    expect(keysOf({ keys: many })).toEqual(many.slice(0, MAX_INDICATOR_ROWS))
    expect(hasRoom({ keys: many })).toBe(false)
    expect(hasRoom({ keys: many.slice(0, MAX_INDICATOR_ROWS - 1) })).toBe(true)
  })

  it('adding keeps everything else the widget holds, and adds last', () => {
    const opts = { keys: [RSI], settings: { bg: '#000' } }
    expect(withKey(opts, MINE)).toEqual({ keys: [RSI, MINE], settings: { bg: '#000' } })
    expect(withKey(null, MINE)).toEqual({ keys: [MINE] })
  })

  it('⛔ nothing to add is the SAME object (not a key, already there, no room): the layout is never written for it', () => {
    const opts = { keys: [RSI] }
    expect(withKey(opts, RSI)).toBe(opts)
    expect(withKey(opts, 'close')).toBe(opts)
    const full = { keys: Array.from({ length: MAX_INDICATOR_ROWS }, (_, i) => `ind:h:k${i}`) }
    expect(withKey(full, MINE)).toBe(full)
  })

  it('removing takes that one out and keeps the order; one that is not there changes nothing', () => {
    const opts = { keys: [RSI, MINE, OTHER], settings: { bg: '#000' } }
    expect(withoutKey(opts, MINE)).toEqual({ keys: [RSI, OTHER], settings: { bg: '#000' } })
    expect(withoutKey(opts, MACD)).toBe(opts)
  })
})

describe('a row', () => {
  const columns = {
    [MINE]: { label: 'Gap: value', cells: { NVDA: { state: 'value', value: 3.14159, t: '2026-12-24' } } },
    [MINE2]: { label: 'Gap: signal', cells: { NVDA: { state: 'signal', fired: true, t: '2026-12-23' } } },
    [OTHER]: { label: 'Slow average', cells: { NVDA: { state: 'refused', reason: 'another-symbol', word: 'Refused', why: 'It reads SPY, which a table column cannot.' } } },
    [RSI]: { label: 'RSI', refused: { state: 'refused', word: 'Refused', why: 'the server answered 500' }, cells: {} },
  }

  it('is named by its indicator and its output', () => {
    expect(nameOf(MINE, CATALOG[0], null)).toEqual({ name: 'Gap', output: 'value' })
    expect(nameOf(OTHER, CATALOG[2], null)).toEqual({ name: 'Slow average', output: '' })
  })
  it('an indicator the catalog no longer lists keeps the server’s label, else the plain word', () => {
    expect(nameOf(OTHER, undefined, { label: 'Slow average' })).toEqual({ name: 'Slow average', output: '' })
    expect(nameOf(OTHER, undefined, null)).toEqual({ name: 'Indicator', output: '' })
  })

  it('a value, a signal and a refusal by name, each as the server sent it', () => {
    const rows = rowsOf([MINE, MINE2, OTHER, RSI], columns, CATALOG, 'NVDA')
    expect(rows.map((r) => [r.state, r.text, r.on])).toEqual([
      ['value', '3.14', '2026-12-24'], ['signal', 'Yes', '2026-12-23'], ['refused', 'Refused', ''], ['refused', 'Refused', ''],
    ])
    expect(rows[0].why).toBe('')
    expect(rows[2].why).toBe('It reads SPY, which a table column cannot.')   // the server's sentence, shown under the row
    expect(rows[3].why).toBe('the server answered 500')                      // a whole-column refusal
  })

  it('⛔ is never a number it does not have: no symbol, no answer yet, and a missing cell each say so', () => {
    expect(rowsOf([MINE], columns, CATALOG, null)[0]).toMatchObject({ state: 'none', text: '-', why: '' })
    expect(rowsOf([MINE], null, CATALOG, 'NVDA')[0]).toMatchObject({ state: 'pending', text: '…', why: '' })
    const missing = rowsOf([MACD], columns, CATALOG, 'NVDA')[0]
    expect(missing).toMatchObject({ state: 'none', text: '-' })
    expect(missing.why).toContain('no answer')
    // a cell for another symbol is not this symbol's value
    expect(rowsOf([MINE], columns, CATALOG, 'AMD')[0].state).toBe('none')
  })

  it('the footer’s date is the newest bar any row is on', () => {
    expect(asOfOf(rowsOf([MINE, MINE2, OTHER], columns, CATALOG, 'NVDA'))).toBe('2026-12-24')
    expect(asOfOf(rowsOf([OTHER], columns, CATALOG, 'NVDA'))).toBe('')
    expect(asOfOf([])).toBe('')
  })
})

describe('what the Add picker offers', () => {
  it('the member’s own first, then UCT’s; a many-output indicator reads "<indicator> · <output>"', () => {
    expect(addGroups(CATALOG, [])).toEqual([
      { label: 'Your indicators', options: [{ key: MINE, label: 'Gap · value' }, { key: MINE2, label: 'Gap · signal' }, { key: OTHER, label: 'Slow average' }] },
      { label: 'UCT indicators', options: [{ key: RSI, label: 'RSI' }, { key: MACD, label: 'MACD: MACD Histogram' }] },
    ])
  })
  it('⛔ never what is already in the widget, and never an empty group', () => {
    expect(addGroups(CATALOG, [MINE, MINE2, OTHER, RSI])).toEqual([{ label: 'UCT indicators', options: [{ key: MACD, label: 'MACD: MACD Histogram' }] }])
    expect(addGroups(CATALOG, CATALOG.map((c) => c.key))).toEqual([])
    expect(addGroups([{ key: 'close', label: 'Close' }, null], [])).toEqual([])
  })
  it('knows whether the member has any indicator of their own', () => {
    expect(hasOwn(CATALOG)).toBe(true)
    expect(hasOwn(CATALOG.filter((c) => c.key.startsWith('ind:h:')))).toBe(false)
    expect(hasOwn([])).toBe(false)
  })
})
