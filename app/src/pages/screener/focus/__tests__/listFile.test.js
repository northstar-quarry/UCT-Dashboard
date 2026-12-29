// A list as a file: its name, and its first row: the page's words for its columns, never a stored name, and the percent the cells leave out.
import { describe, expect, test } from 'vitest'
import { COLUMN_DEFS } from '../../columnDefs'
import { fileColumns, fileHeads, fileNameOf } from '../listFile'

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

test('a file is called what the screen is called, with the day of its numbers', () => {
  expect(fileNameOf('UCT 50', '2026-12-28')).toBe('UCT 50 2026-12-28')
  expect(fileNameOf('UCT 50 (edited)', null)).toBe('UCT 50 (edited)')
  expect(fileNameOf('  Up 4%: "gaps" <A/B>\n| x?* ', '2026-12-28')).toBe('Up 4% gaps A B x 2026-12-28')
  expect(fileNameOf(null, '2026-12-28')).toBe('Screen 2026-12-28')
  expect(fileNameOf('///', undefined)).toBe('Screen')
  expect(fileNameOf('x'.repeat(300), '2026-12-28')).toHaveLength(80 + 11)
})

test('no two columns of a file have the same heading', () => {
  const all = Object.values(fileHeads(Object.keys(COLUMN_DEFS)))
  expect(all.filter((h, i) => all.indexOf(h) !== i)).toEqual([])
  expect(fileHeads(['base_render', 'rs_setup'])).toEqual({ base_render: 'Structure', rs_setup: 'Setup' }) // the RS screens' own word
})

test('a list drawn as lines has what they say, then the columns of its table, each once', () => {
  const spec = { filters: [{ key: 'rs_rank', op: 'gte', min: 90 }, { key: 'dist_52w_high_pct', op: 'gte', min: -10 }], sort: { key: 'chg_pct_1m', dir: 'desc' } }
  const keys = fileColumns(spec, null, ['group_name'])
  expect(keys.slice(0, 6)).toEqual(['ticker', 'company', 'price', 'chg_pct_1d', 'base_render', 'base_pivot_px'])
  expect(keys).toEqual(expect.arrayContaining(['next_earnings_date', 'group_name', 'chg_pct_1m', 'dist_52w_high_pct']))
  expect(new Set(keys).size).toBe(keys.length)
  expect(keys).not.toContain('bars_asof') // read by the page to draw the lines, said by none of them
  expect(keys.filter(k => !COLUMN_DEFS[k])).toEqual([])
})
