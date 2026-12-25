// app/src/components/chart/engine/runtime/__tests__/requestsInAWindow.test.js
//
// ─── WHAT A SCRIPT COMPUTED ON ITS LAST BARS ONLY (`calc_bars_count`) READS OF OTHER BARS ─────────────────────────────
//
// `hist-check-649` to `-653` (NYSE:RDDT 1D from its listing, 694 bars, read 2026-12-25): counts of 100, 110, 600 and 800, and the same script
// without one. Each plot is pasted on its own at the member door and compared on every bar. The number of bars a request has is
// `calcBarsWindow.js::requestCountOf`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { requestCountOf } from '../../calcBarsWindow.js'
import { runtimeRequestSupply } from '../requestSupply.js'
import { closeDoor, openDoor, paste, walk } from './memberDoorRun.js'

vi.setConfig({ testTimeout: 120000 })
beforeEach(() => { openDoor(); vi.stubEnv('VITE_PINE_LOWER_TF_ENABLED', '1') })
afterEach(closeDoor)

const DIR = resolve(__dirname, '../../../../../../../tests/fixtures/vendor/harness')
const load = (n) => JSON.parse(readFileSync(resolve(DIR, `hist-check-${n}-rddt-1d-2026-12-25.json`), 'utf8'))
const barsOf = (cap) => cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const SYMBOL = { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT' }
const same = (g, w) => (w === null || w === undefined ? Number.isNaN(g) : Math.abs(g - w) <= 1e-9 * Math.max(1, Math.abs(w)))
/** The reading's script with one of its plots. */
const only = (cap, title) => {
  const lines = cap.source.text.replace(/\r/g, '').split('\n')
  const line = lines.find((l) => l.includes(`"${title}")`))
  return lines.filter((l) => { const m = l.match(/^(\w+) = /); return l === line || (l.trim() && !l.startsWith('plot(') && !(m && !new RegExp(`\\b${m[1]}\\b`).test(line))) }).join('\n')
}
const READ = [
  [649, ['a1', 'a2', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'e1']],
  [650, ['a1', 'b1', 'b2', 'b5', 'b6', 'b7', 'e1', 'e2', 'e3', 'e4']],
  [651, ['a1', 'b1', 'b2', 'b5', 'b6', 'b7', 'e1', 'e2', 'e3', 'e4']],
  [652, ['a1', 'b1', 'b2', 'b5', 'b6', 'b7', 'e1', 'e2', 'e3', 'e4']],
  [653, ['a1', 'b1', 'b2', 'b5', 'b6', 'b7', 'b8', 'e1', 'e2', 'e3', 'e4']],
]
describe.each(READ)('hist-check-%i', (n, titles) => {
  const cap = load(n)
  const bars = barsOf(cap)
  it.each(titles)('%s, on every bar', (title) => {
    const r = paste(only(cap, title), { bars, symbol: SYMBOL })
    expect(r.ok, r.reason).toBe(true)
    expect(r.errors).toEqual({})
    const col = cap.study.plots.findIndex((p) => p.title === title) + 1
    const want = new Map(cap.plotValues.rows.map((row) => [row[0], row[col]]))
    const wrong = bars.map((b, i) => [i, r.plots[0][i], want.get(b.t)]).filter(([, g, w]) => !same(g, w))
    expect(wrong.slice(0, 5)).toEqual([])
  })
})

describe('the count', () => {
  it('the last floor(N x the chart\'s period / the requested one), a month of 31 days', () => {
    expect(['W', 'M', '3M', '2W', '4D', '240', '60', '5'].map((tf) => requestCountOf(600, tf, 'D'))).toEqual([85, 19, 6, 42, 150, 3600, 14400, 172800])
    expect([100, 110, 800].map((n) => requestCountOf(n, 'M', 'D'))).toEqual([3, 3, 25])
    expect([requestCountOf(100, null, 'D'), requestCountOf(100, 'D', 'D')]).toEqual([100, 100])
  })
  it('two answers, or no bar: none is given', () => {
    // (a year of twelve 31-day months or of 365 days: 740 days are 1 or 2 of them)
    expect(requestCountOf(740, '12M', 'D')).toBeNull()
    expect(requestCountOf(20, 'M', 'D')).toBeNull()
  })
  it('another symbol, held to later days than the chart: counted back from the chart\'s newest bar (`vw-cbc-security-rddt-1d-2026-11-15` S05)', () => {
    const rows = walk(7, 300)
    const other = walk(9, 330)
    const got = runtimeRequestSupply([{ target: { ticker: 'SPY', venue: 'AMEX', code: null } }], rows.slice(-100), { tf: 'D', newestBarIsForming: false,
      historyFromListing: true, symbol: SYMBOL, exchangeOf: () => 'NYSE Arca', secondary: new Map([['SPY', { status: 'available', bars: other }]]),
      calcBarsOf: { rows, count: 100, listing: true } })
    expect(got.refusal).toBeNull()
    const { supply } = got
    expect([supply[0].runBars.length, supply[0].runBars[0].t, supply[0].index[0], supply[0].index[99]]).toEqual([100, rows[200].t, 0, 99])
  })
  it('off the listing: read as on it, for its weeks lie inside the bars we hold', () => {
    const src = '//@version=6\nindicator("t", calc_bars_count = 100)\nplot(request.security(syminfo.tickerid, "W", ta.cum(1)))'
    const [bars, at] = [walk(7, 300), (listing) => paste(src, { bars, listing })]
    expect(at(false).errors).toEqual({})
    expect(at(false).plots[0].filter((v) => v === 13).length).toBeGreaterThan(0)
    expect(at(false).plots).toEqual(at(true).plots)
  })
  it('hours: the last 24 a day of the window, and a count of them is not given where ours do not reach the first', () => {
    const hours = barsOf(JSON.parse(readFileSync(resolve(DIR, 'hist-check-253-rddt-60-2026-12-23.json'), 'utf8')))
    const days = barsOf(load(653)).filter((b) => b.t <= hours.at(-1).t)
    const lowerTf = new Map([['60', { bars: hours, status: 'available' }], ['code:60', { bars: hours, status: 'available', sourceCode: '60' }]])
    const read = (count, fromListing) => runtimeRequestSupply([{ target: { list: true, code: '60', ...(fromListing ? { fromListing } : {}) } }], days.slice(-count),
      { tf: 'D', newestBarIsForming: false, lowerTf, symbol: SYMBOL, calcBarsOf: { rows: days, count, listing: false } })
    const [{ runBars, lists }] = read(20, true).supply
    expect([runBars.length, runBars.at(-1).t, lists.length, lists.at(-1).at(-1)]).toEqual([480, hours.at(-1).t, 20, 479])
    expect(read(400, false).supply[0].runBars).toHaveLength(hours.length)
    expect(read(400, true).refusal.guard).toBe('pine:calc-bars-request')
  })
})
