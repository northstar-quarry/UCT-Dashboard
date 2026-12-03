// THE STRINGS A SCAN COLUMN RENDERS ARE PINNED (TERM-066, handRolledFormatters.census). scanColumns.js (#3140) formatted
// its cells by hand (`toFixed`, a `/ 1e9 ... B` ladder); it now formats through lib/presentation. The move must not change
// one cell: every string below is what #3140's hand-rolled code rendered for that value (this file passed on master
// 6da96c333e BEFORE the move), including the forms a primitive would otherwise "fix":
//   • "$-2.5B" / "$-5.00": the money sign sits after the "$" here (formatCompact alone writes "-$2.5B");
//   • "$1000K": a value that ROUNDS to the next tier stays in its tier (formatCompact alone promotes it to "$1.0M");
//   • "-0.0%": a negative value that rounds to zero keeps its minus (formatPercent alone writes "0.0%").
// Changing any of them is a member-visible change, with its own PR.
//   F1  a criterion in percent units (no watchlist column): 1 decimal below 100, 0 from 100;
//   F2  a criterion in dollars: T / B / M at 1 decimal, K at 0, below 1,000 two decimals;
//   F3  a criterion with no unit: an integer as written, else 2 decimals;
//   F4  a past day: the close (2 decimals) and the signed moves (+/-, 1 decimal).
import { describe, it, expect } from 'vitest'
import { criteriaColumns, historyCriteriaColumns } from './scanColumns'

// criteria with no watchlist column and no screener column def: each renders through the scan's own formatter
const META = {
  zz_pct: { key: 'zz_pct', label: 'Z %', type: 'range', unit: '%', column: 'zz_pct' },
  zz_usd: { key: 'zz_usd', label: 'Z $', type: 'range', unit: '$', column: 'zz_usd' },
  zz_num: { key: 'zz_num', label: 'Z', type: 'range', column: 'zz_num' },
}
const fmtOf = (key) => criteriaColumns({ filters: [{ key, op: 'gte', min: 0 }] }, META)[0].scan.fmt
const history = historyCriteriaColumns({ filters: [] }, META)
const histFmt = (key) => history.find((c) => c.key === key).scan.fmt

describe('a scan column renders the same strings it always did', () => {
  it.each([
    [null, '—'], ['', '—'], ['n/a', 'n/a'], [0, '0.0%'], [12.34, '12.3%'], [1.25, '1.3%'], [-5.06, '-5.1%'],
    [-0.04, '-0.0%'], [99.95, '100.0%'], [100, '100%'], [150.4, '150%'], [-250.6, '-251%'], [12345.6, '12346%'], ['7.5', '7.5%'],
  ])('F1 percent: %j -> %s', (v, want) => { expect(fmtOf('zz_pct')(v)).toBe(want) })

  it.each([
    [null, '—'], [0, '$0.00'], [5, '$5.00'], [-5, '$-5.00'], [999.994, '$999.99'], [1234, '$1K'], [999999, '$1000K'],
    [1.5e6, '$1.5M'], [-2.5e9, '$-2.5B'], [3.25e12, '$3.3T'], [1e15, '$1000.0T'], ['2e9', '$2.0B'],
  ])('F2 dollars: %j -> %s', (v, want) => { expect(fmtOf('zz_usd')(v)).toBe(want) })

  it.each([
    [null, '—'], [7, '7'], [-7, '-7'], [0, '0'], [2.5, '2.50'], [1.005, '1.00'], [-3.14159, '-3.14'], [1e21, '1e+21'], ['12', '12'],
  ])('F3 no unit: %j -> %s', (v, want) => { expect(fmtOf('zz_num')(v)).toBe(want) })

  it.each([
    [null, '—'], [12.345, '12.35'], [7, '7.00'], ['7', '7.00'], [-3, '-3.00'], [123456.789, '123456.79'],
  ])('F4 close that day: %j -> %s', (v, want) => { expect(histFmt('h:close')(v)).toBe(want) })

  it.each([
    [null, '—'], [0, '+0.0%'], [3.14, '+3.1%'], [-2.26, '-2.3%'], [-0.04, '-0.0%'], [1234.56, '+1234.6%'], ['5', '+5.0%'],
  ])('F4 signed move: %j -> %s', (v, want) => {
    for (const key of ['h:chg', 'h:entry', 'h:fwd1w', 'h:since']) expect(histFmt(key)(v), key).toBe(want)
  })
})
