import { describe, it, expect } from 'vitest'
import {
  toCsv,
  PRE_MATCHED_TEMPLATE_HEADERS,
  _internal,
} from './csvTemplates'

describe('toCsv', () => {
  it('simple headers + rows', () => {
    const out = toCsv(['a', 'b'], [['1', '2'], ['3', '4']])
    expect(out).toBe('a,b\n1,2\n3,4\n')
  })

  it('quotes cells with commas', () => {
    const out = toCsv(['note'], [['a, b, c']])
    expect(out).toBe('note\n"a, b, c"\n')
  })

  it('escapes double-quotes by doubling them', () => {
    const out = toCsv(['note'], [['she said "hi"']])
    expect(out).toBe('note\n"she said ""hi"""\n')
  })

  it('quotes cells with newlines', () => {
    const out = toCsv(['note'], [['line1\nline2']])
    expect(out).toBe('note\n"line1\nline2"\n')
  })

  it('empty cells become empty fields', () => {
    const out = toCsv(['a', 'b', 'c'], [['', '', '']])
    expect(out).toBe('a,b,c\n,,\n')
  })
})

describe('PRE_MATCHED_TEMPLATE_HEADERS', () => {
  it('includes all required pre-matched columns in order', () => {
    const required = ['symbol', 'side', 'shares', 'entry_price', 'entry_date',
                      'exit_price', 'exit_date']
    expect(PRE_MATCHED_TEMPLATE_HEADERS.slice(0, 7)).toEqual(required)
  })

  it('its dates are the ones its reader takes: YYYY-MM-DD', () => {
    for (const row of _internal.PRE_MATCHED_SAMPLE_ROWS) for (const i of [4, 6]) expect(row[i]).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('includes optional columns', () => {
    expect(PRE_MATCHED_TEMPLATE_HEADERS).toContain('setup')
    expect(PRE_MATCHED_TEMPLATE_HEADERS).toContain('notes')
    expect(PRE_MATCHED_TEMPLATE_HEADERS).toContain('original_stop')
  })
})

describe('the template with one row per fill', () => {
  // Its columns are the ones a Schwab file is known by (csv_import.detect_format), and that reader takes MM/DD/YYYY only.
  // With 2026-04-01 in it, the app's own template came back with "0 trades, 3 rows could not be read".
  it('has the dates its reader takes', () => {
    expect(_internal.RAW_EXEC_TEMPLATE_HEADERS).toEqual(['date', 'action', 'symbol', 'quantity', 'price'])
    for (const [date] of _internal.RAW_EXEC_SAMPLE_ROWS) expect(date).toMatch(/^\d{2}\/\d{2}\/\d{4}$/)
  })
})
