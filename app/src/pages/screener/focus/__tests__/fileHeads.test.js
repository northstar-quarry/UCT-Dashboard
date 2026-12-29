// The first row of an exported file: the page's words for its columns, never a stored name, and the percent the cells leave out.
import { describe, expect, test } from 'vitest'
import { COLUMN_DEFS } from '../../columnDefs'
import { fileHeads } from '../fileHeads'

describe('fileHeads', () => {
  test('a list is headed in the words the page uses', () => {
    expect(fileHeads(['ticker', 'company', 'price', 'chg_pct_1d', 'base_render', 'base_pivot_px', 'vol_ratio', 'adr_pct', 'industry'])).toEqual({
      ticker: 'Symbol', company: 'Company', price: 'Price', chg_pct_1d: 'Change today (%)', base_render: 'Setup', base_pivot_px: 'Buy point',
      vol_ratio: 'Volume vs avg', adr_pct: 'Avg daily range (%)', industry: 'Industry',
    })
  })
  test("the page's own name for a column comes first, and one it has no name for is still words", () => {
    expect(fileHeads(['my_col', 'other_col'], k => (k === 'my_col' ? 'My column' : null))).toEqual({ my_col: 'My column', other_col: 'Other col' })
    expect(fileHeads(null)).toEqual({})
  })
  test('no column of the Screener is headed by its stored name', () => {
    const heads = fileHeads(Object.keys(COLUMN_DEFS))
    expect(Object.entries(heads).filter(([k, h]) => !h || /_/.test(h) || (h === k && /[a-z]/.test(h))).map(([k, h]) => `${k}: ${h}`)).toEqual([])
  })
  test('a percent is said once, and only where the stored number is one', () => {
    expect(Object.values(fileHeads(Object.keys(COLUMN_DEFS))).filter(h => h.split('%').length > 2)).toEqual([])
    const wrong = Object.entries(COLUMN_DEFS).filter(([k, d]) => {
      let one = ''
      try { one = String(d.fmt?.(1, {}) ?? '') } catch { /* it needs a whole row */ }
      return fileHeads([k])[k].endsWith('(%)') && /100/.test(one)
    }).map(([k]) => k)
    expect(wrong).toEqual([])
  })
})
