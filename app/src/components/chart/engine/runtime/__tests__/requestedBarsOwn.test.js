// app/src/components/chart/engine/runtime/__tests__/requestedBarsOwn.test.js
//
// READ ON TRADINGVIEW: `hist-check-938`, NYSE:RDDT by day, 694 bars. On the bars a request asks for:
//   q1-q9    a fortnight, a quarter and a year opened on its hours, and when a month, a week or a quarter opened
//   q10-q17  the Heikin-Ashi of those bars: a request of `ticker.heikinashi` at `timeframe.period` inside a weekly one is the week's own
//   s1-s4    the first bar of its session: every day, week and month is one
// And a name of the script's that is spelled like a price is the script's.
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import '../../lowerTfGate.js'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'

vi.setConfig({ testTimeout: 120000 })
beforeEach(() => { openDoor(); vi.stubEnv('VITE_PINE_LOWER_TF_ENABLED', '1') })
afterEach(closeDoor)
const DIR = path.join(path.resolve(process.cwd(), '..'), 'tests', 'fixtures', 'vendor', 'harness')
const load = (name) => JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'))
const cap = load('hist-check-938-rddt-1d-2026-12-27.json')
const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const symbol = { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT', securityType: 'Stock' }
const at = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
const wantOf = (title) => bars.map((b) => (at.has(b.t) ? at.get(b.t)[cap.study.plots.findIndex((p) => p.title === title) + 1] : null))
const V6 = '//@version=6\nindicator("t")\n'
const run = (src, more = {}) => {
  const p = paste(src, { bars, symbol, supply: { SPY: bars }, exchangeOf: (t) => (t === 'SPY' ? 'NYSE Arca' : 'NYSE'), ...more })
  expect(p.ok, p.reason).toBe(true)
  expect(p.errors).toEqual({})
  return p.plots
}
const wrong = (got, want, from = 0) => want.filter((w, j) => j >= from && (w === null ? Number.isFinite(got[j]) : !(Math.abs(w - got[j]) <= 1e-9 * Math.max(1, Math.abs(w))))).length
const lineOf = (title) => cap.source.text.split('\n').find((l) => l.startsWith(`${title} = `))

describe('the bars a request asks for', () => {
  it('their Heikin-Ashi, and the first bar of a session', () => {
    const titles = ['q10', 'q11', 'q12', 'q13', 'q14', 'q15', 'q16', 'q17', 's1', 's2', 's3', 's4']
    const head = cap.source.text.split('\n').filter((l) => /^(string (own|ha)|\[ho, hc\]|hw) ?/.test(l)).join('\n')
    const got = run(`${V6}${head}\n${titles.map(lineOf).join('\n')}\n${titles.map((t) => `plot(${t})`).join('\n')}\n`)
    expect(titles.map((t, i) => [t, wrong(got[i], wantOf(t))])).toEqual(titles.map((t) => [t, 0]))
  })
  it('their Heikin-Ashi high and low hold its open and its close', () => {
    const got = run(`${V6}[ho, hh, hl, hc] = request.security(ticker.heikinashi(syminfo.tickerid), timeframe.period, [open, high, low, close])
[a, b, c, d, h, l] = request.security(syminfo.tickerid, "W", [ho, hh, hl, hc, high, low])\nplot(b)\nplot(math.max(h, a, d))\nplot(c)\nplot(math.min(l, a, d))\nplot(h)\n`)
    expect(got[0].filter(Number.isFinite).length).toBeGreaterThan(600)
    expect(got[0]).toEqual(got[1])
    expect(got[2]).toEqual(got[3])
    expect(got[0]).not.toEqual(got[4])
  })
  it('a fortnight, a quarter and a year on the hours of a day, and when a period opened', () => {
    // (the hours of the days after the listing: `hist-check-657`, every one of them traded)
    const hourly = load('hist-check-657-rddt-1d-2026-12-25.json')
    const cols = hourly.study.plots.map((p, i) => [p.title, i + 1]).filter(([t]) => /^t\d$/.test(t))
    const hours = hourly.plotValues.rows.flatMap((r) => cols.map(([, k]) => r[k]).filter((t) => t !== null)).map((t) => ({ t: t / 1000, o: 1, h: 1, l: 1, c: 1, v: 1 }))
    const titles = ['q1', 'q2', 'q3', 'q7', 'q8', 'q9']
    const since = cap.source.text.split('\n').slice(2, 8).join('\n')
    const got = run(`${V6}${since}\n${titles.map(lineOf).join('\n')}\n${titles.map((t) => `plot(${t})`).join('\n')}\n`,
      { lowerTf: new Map([['code:60', { bars: hours, status: 'available', sourceCode: '60' }]]) })
    const first = (t) => { const w = wantOf(t); return ['q1', 'q2', 'q3'].includes(t) ? w.findIndex((v, i) => i > 0 && v < w[i - 1]) : 0 }
    expect(titles.map((t, i) => [t, wrong(got[i], wantOf(t), first(t))])).toEqual(titles.map((t) => [t, 0]))
  })
  it('a parameter or a name of a function that is spelled like a price is the script\'s own', () => {
    const ask = (v) => `request.security(syminfo.tickerid, "W", ${v})`
    const got = run(`${V6}f(float close, float open) => ta.sma(close, 3) + open\ng(float close) =>\n    float open = close * 2\n    open\nh(float close) => close - nz(close[1])\nvar int seen = 0\nif close > open\n    seen += 1\n`
      + ['f(volume, 0)', 'ta.sma(volume, 3)', 'g(volume)', 'volume * 2', 'h(volume)', 'volume - nz(volume[1])'].map((v) => `plot(${ask(v)})\n`).join('') + 'plot(seen)\n')
    for (const i of [0, 2, 4]) {
      expect(got[i + 1].filter(Number.isFinite).length).toBeGreaterThan(600)
      expect(got[i]).toEqual(got[i + 1])
    }
  })
  it('⛔ what a Heikin-Ashi value reads besides the four prices keeps its refusal', () => {
    const p = paste(`${V6}c1 = request.security(ticker.heikinashi(syminfo.tickerid), timeframe.period, ta.atr(5))\nplot(request.security(syminfo.tickerid, "W", c1))\n`, { bars, symbol, exchangeOf: () => 'NYSE' })
    expect(p.ok).toBe(false)
    expect(String((p.declined && p.declined.why) || p.reason)).toMatch(/inside the value of another/)
  })
})
