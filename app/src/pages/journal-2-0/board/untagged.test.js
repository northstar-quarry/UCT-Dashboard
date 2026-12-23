import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NONE_LABEL, setUntaggedAside } from './untagged'

const row = (label, v1, n) => ({ label, v1, n1: n, s1: '', n })
const pay = (by, measures, rows) => ({ view: 'bar', def: { split: { by } }, measures, rows })
const MONEY = [{ label: 'Net P&L', unit: 'trades', kind: 'sum', fmt: 'money' }]
const COUNT = [{ label: 'Trades', unit: 'trades', kind: 'count', fmt: 'count' }]

describe('the untagged row of a mistake or feeling widget', () => {
  it('leaves the chart and is said under it, with its count and its money', () => {
    const p = pay('mistake', MONEY, [row('Chased', -2655.5, 3), row('No mistake tagged', 48000, 47)])
    const got = setUntaggedAside(p)
    expect(got.payload.rows.map(r => r.label)).toEqual(['Chased'])
    expect(got.note).toBe('47 trades with no mistake tagged: +$48,000.00.')
    expect(p.rows).toHaveLength(2)                      // the server's answer is never changed
  })
  it('a widget that only counts says only the count', () => {
    expect(setUntaggedAside(pay('emotion', COUNT, [row('Calm', 9, 9), row('No emotion tagged', 1, 1)])).note).toBe('1 trade with no feeling tagged.')
  })
  it('stays when it is all there is, and any other split is left alone', () => {
    const only = pay('mistake', COUNT, [row('No mistake tagged', 12, 12)])
    expect(setUntaggedAside(only)).toEqual({ payload: only, note: null })
    const setups = pay('setup', COUNT, [row('EP', 3, 3), row('No setup', 9, 9)])
    expect(setUntaggedAside(setups).payload).toBe(setups)
    expect(setUntaggedAside(null)).toEqual({ payload: null, note: null })
  })
  it('knows the row by the engine\'s own words', () => {
    const src = readFileSync(resolve(__dirname, '../../../../../api/services/journal_two/widget_engine/sources.py'), 'utf8')
    for (const label of Object.values(NONE_LABEL)) expect(src).toContain(`none_label="${label}"`)
  })
})
