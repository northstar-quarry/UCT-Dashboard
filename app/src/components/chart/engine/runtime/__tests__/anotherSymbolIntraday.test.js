// app/src/components/chart/engine/runtime/__tests__/anotherSymbolIntraday.test.js
//
// ─── ANOTHER SYMBOL'S BARS INSIDE A DAY, ON A DAILY CHART ───────────────────────────────────────────────────────────
//
// `hist-check-657` hands over AMEX:SPY's hourly bars on NYSE:RDDT 1D as TradingView holds them, and `-658` what lists of them and single
// reads of them answer there (694 days, read 2026-12-25). The bars come from the first and every answer is asked of the second.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { LOWER_TF_OTHERS_MAX, lowerTfSignature, lowerTfWindowsNeeded } from '../../lowerTf.js'
import { runtimeRequestSupply } from '../requestSupply.js'
import { closeDoor, openDoor, paste } from './memberDoorRun.js'
import '../../lowerTfGate.js'

vi.setConfig({ testTimeout: 120000 })
beforeEach(() => { openDoor(); vi.stubEnv('VITE_PINE_LOWER_TF_ENABLED', '1') })
afterEach(closeDoor)

const DIR = resolve(__dirname, '../../../../../../../tests/fixtures/vendor/harness')
const load = (n) => JSON.parse(readFileSync(resolve(DIR, `hist-check-${n}-rddt-1d-2026-12-25.json`), 'utf8'))
const RDDT = { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT' }
let bars, hours, spy, answers
beforeAll(() => {
  const cap = load(657)
  answers = load(658)
  bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
  const col = new Map(cap.study.plots.map((p, i) => [p.title, i + 1]))
  const byDay = cap.plotValues.rows.map((r) => [0, 1, 2, 3, 4, 5, 6].filter((i) => r[col.get(`t${i}`)] !== null)
    .map((i) => ({ t: r[col.get(`t${i}`)] / 1000, o: r[col.get(`o${i}`)], h: r[col.get(`h${i}`)], l: r[col.get(`l${i}`)], c: r[col.get(`c${i}`)], v: 1 })))
  hours = byDay.flat()
  spy = byDay.map((d, i) => ({ t: bars[i].t, o: d[0].o, h: Math.max(...d.map((b) => b.h)), l: Math.min(...d.map((b) => b.l)), c: d[d.length - 1].c, v: 1 }))
})
const entry = (rows, status = 'available') => ({ bars: rows, status, sourceCode: '60' })
const held = (rows = hours, status) => new Map(['60', '120', '240'].map((c) => [`SPY@code:${c}`, entry(rows, status)]))
const run = (src, more = {}) => paste(src, { bars, supply: { SPY: spy }, symbol: RDDT, lowerTf: held(), ...more })
const V6 = '//@version=6\nindicator("t")\n'

describe('hist-check-658', () => {
  it('every list and every single read, on every bar', () => {
    const r = run(answers.source.text)
    expect(r.ok, r.reason).toBe(true)
    expect(r.errors).toEqual({})
    const at = new Map(answers.plotValues.rows.map((row) => [row[0], row]))
    r.plots.forEach((got, k) => {
      const wrong = bars.map((b, i) => [i, got[i], at.get(b.t)[k + 1]])
        .filter(([, g, w]) => (w === null ? !Number.isNaN(g) : !(Math.abs(g - w) <= 1e-9 * Math.max(1, Math.abs(w)))))
      expect(wrong.slice(0, 4), answers.study.plots[k].title).toEqual([])
    })
  })
})

it('a function handed the symbol, the period, the gaps and the look-ahead', () => {
  const src = (live) => `${V6}live = input.bool(${live})\nlh = live ? barmerge.lookahead_on : barmerge.lookahead_off\ng = barmerge.gaps_off
f(s, tf, a, b) =>\n    request.security(s, tf, [close, open], a, b)\n[c, o] = f("AMEX:SPY", "60", g, lh)\nplot(c)\nplot(o)`
  const col = (t) => { const k = answers.study.plots.findIndex((p) => p.title === t) + 1; const at = new Map(answers.plotValues.rows.map((r) => [r[0], r[k]])); return bars.map((b) => at.get(b.t)) }
  for (const [live, want] of [[false, ['c1', 'c2']], [true, ['d1', 'd2']]]) {
    const r = run(src(live))
    expect(r.ok, r.reason).toBe(true)
    expect(r.plots.slice(0, 2)).toEqual(want.map(col))
  }
})

it('one function handed only the look-ahead, called with each', () => {
  const r = run(`${V6}f(a) => request.security("AMEX:SPY", "60", close, barmerge.gaps_off, a)\nplot(f(barmerge.lookahead_off))\nplot(f(barmerge.lookahead_on))`)
  expect(r.ok, r.reason).toBe(true)
  const at = new Map(answers.plotValues.rows.map((row) => [row[0], row]))
  const col = (t) => bars.map((b) => at.get(b.t)[answers.study.plots.findIndex((p) => p.title === t) + 1])
  expect(r.plots.slice(0, 2)).toEqual([col('c1'), col('d1')])
})

describe('what the chart is asked to fetch', () => {
  const doc = (src) => paste(src, { bars, supply: { SPY: spy }, symbol: RDDT, lowerTf: held() }).built.definition
  it('the other symbol under its own name, once for every timeframe made from the same bars, and nothing of this one', () => {
    const def = doc(`${V6}plot(request.security("AMEX:SPY", "60", close))\nplot(request.security_lower_tf("AMEX:SPY", "240", close).size())`)
    expect(def.meta.lowerTfOther).toEqual(['SPY@240', 'SPY@60'])
    expect(def.meta.lowerTf).toBeUndefined()
    const need = (tf) => lowerTfWindowsNeeded([{ defId: 'a' }], () => def, tf, 100)
    expect(need('D').map((w) => [w.symbol, w.tf])).toEqual([['SPY', '15']])
    expect(need('W')).toEqual([])
  })
  it('a new run when they land', () => {
    expect(lowerTfSignature({}, held())).not.toBe(lowerTfSignature({}, held(hours.slice(1))))
  })
  it('no more symbols than a chart can hold', () => {
    const src = (n) => `${V6}${Array.from({ length: n }, (_, i) => `plot(request.security("NASDAQ:AA${String.fromCharCode(65 + i)}", "60", close))`).join('\n')}`
    const say = (n) => { const r = paste(src(n), { bars, symbol: RDDT }); return r.ok ? '' : String(r.reason) + String(r.declined && r.declined.reason) }
    expect(say(LOWER_TF_OTHERS_MAX)).not.toMatch(/other symbols/)
    expect(say(LOWER_TF_OTHERS_MAX + 1)).toMatch(/other symbols/)
  })
})

describe('where they are not what the script asked for', () => {
  const target = { own: false, ticker: 'SPY', venue: 'AMEX', code: '60', live: false, list: true, pick: 'last' }
  const ctx = (more) => ({ tf: 'D', symbol: RDDT, secondary: new Map([['SPY', { bars: spy, status: 'available' }]]), exchangeOf: () => 'NYSE Arca', lowerTf: held(), ...more })
  const ask = (more, t = target) => runtimeRequestSupply([{ target: t }], bars, ctx(more))
  it('waits while they load, and refuses by name a listing we do not hold or a run that is handed none', () => {
    expect(ask({}).refusal).toBeFalsy()
    expect(ask({ lowerTf: held([], 'loading') }).pending).toBe(true)
    expect(ask({ lowerTf: new Map() }).refusal.message).toMatch(/`SPY`'s `60`-minute bars/)
    expect(ask({}, { ...target, venue: 'NASDAQ' }).refusal.message).toMatch(/SPY/)
    expect(ask({ otherSymbolSupply: false }).refusal.message).toMatch(/not handed another symbol/)
  })
  it('never reads this symbol\'s own in their place', () => {
    expect(ask({ lowerTf: new Map(['60', '120', '240'].map((c) => [`code:${c}`, entry(hours)])) }).refusal).toBeTruthy()
  })
  it('a day it did not trade reads the bar before; one whose intraday bars are missing reads nothing', () => {
    const day = (b) => new Date(b.t * 1000).toISOString().slice(0, 10)
    const gone = new Date(bars[300].t * 1000).toISOString().slice(0, 10)
    const without = hours.filter((b) => day(b) !== gone)
    const index = (secondary) => ask({ lowerTf: held(without), ...(secondary ? { secondary } : {}) }).supply[0].index
    expect(index()[300]).toBe(-1)
    const idle = index(new Map([['SPY', { bars: spy.filter((_, i) => i !== 300), status: 'available' }]]))
    expect([idle[300], idle[301] - idle[299]]).toEqual([idle[299], 7])
  })
})
