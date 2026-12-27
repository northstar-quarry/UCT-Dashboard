// app/src/components/chart/engine/runtime/__tests__/extendedIntraday.test.js
//
// ─── THIS SYMBOL'S BARS INSIDE A DAY, PRE-MARKET AND AFTER HOURS AMONG THEM ─────────────────────────────────────────
//
// `hist-check-659` and `-660` (NYSE:RDDT 1D, 694 days, read 2026-12-25): the bars of the extended session a chart day holds are the ones that
// END inside its regular session, counted from 04:00. The hour from 09:00 is one and the hour from 16:00 is not; the four hours from
// 12:00 are none of a day that ends at 13:00. The bars come from the captures and so does every answer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { intrabarGroups, intrabarSeries } from '../../lowerTf.js'
import { closeDoor, openDoor, paste } from './memberDoorRun.js'
import '../../lowerTfGate.js'

vi.setConfig({ testTimeout: 120000 })
beforeEach(() => { openDoor(); vi.stubEnv('VITE_PINE_LOWER_TF_ENABLED', '1') })
afterEach(closeDoor)

const DIR = resolve(__dirname, '../../../../../../../tests/fixtures/vendor/harness')
const load = (n) => {
  const cap = JSON.parse(readFileSync(resolve(DIR, `hist-check-${n}-rddt-1d-2026-12-25.json`), 'utf8'))
  const at = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
  const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
  const k = new Map(cap.study.plots.map((p, i) => [p.title, i + 1]))
  return { text: cap.source.text, bars, titles: [...k.keys()], col: (t) => bars.map((b) => at.get(b.t)[k.get(t)]) }
}
const four = load(659)
const hourly = load(660)
const { bars } = four
/** The intraday bars a capture wrote out, `n` a day. */
const barsOf = (cap, n, whole) => bars.flatMap((_, i) => Array.from({ length: n }, (__, j) => {
  const t = cap.col(`t${j}`)[i]
  const c = t === null ? null : cap.col(`c${j}`)[i]
  const of = (f) => (whole ? cap.col(`${f}${j}`)[i] : c)
  return t === null ? null : { t: t / 1000, o: of('o'), h: of('h'), l: of('l'), c, v: 1 }
})).filter(Boolean)
const RDDT = { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT' }
const held = (code, rows) => new Map([[`code:${code}`, { bars: rows, status: 'available', sourceCode: code }]])
const run = (src, lowerTf) => paste(src, { bars, symbol: RDDT, lowerTf })
const asked = (src) => [...src.matchAll(/plot\(.*"(\w+)"\)/g)].map((m) => m[1])
const V6 = '//@version=6\nindicator("t")\n'
const same = (r, names, cap) => names.forEach((name, k) => {
  const want = cap.col(name)
  const wrong = want.map((w, i) => [i, r.plots[k][i], w]).filter(([, g, w]) => (w === null ? !Number.isNaN(g) : g !== w))
  expect(wrong.slice(0, 3), name).toEqual([])
})

describe('the extended session', () => {
  it('four hours: every bar of every day, the last one as a single value, and the one open at 09:30 with look-ahead', () => {
    const src = four.text.split('\n').filter((l) => !/"60"/.test(l)).join('\n')
    const r = run(src, held('240', barsOf(four, 5, true)))
    expect(r.ok, r.reason).toBe(true)
    expect(r.errors).toEqual({})
    same(r, asked(src), four)
  })
  it('hours: every bar of every day', () => {
    const src = hourly.text.split('\n').filter((l) => !/ismarket|ispremarket|m\(f\)|m\(p\)|"D"|"W"|volume|v\.sum/.test(l)).join('\n')
    const r = run(src, held('60', barsOf(hourly, 17)))
    expect(r.ok, r.reason).toBe(true)
    same(r, asked(src), hourly)
  })
  it('however the session is written', () => {
    const lower = held('60', barsOf(hourly, 17))
    const time = four.col('a4')
    for (const s of ['ticker.modify(syminfo.tickerid, session.extended)', 'ticker.new(syminfo.prefix, syminfo.ticker, session.extended)',
      'ticker.modify(session = session.extended, tickerid = syminfo.tickerid)']) {
      const r = run(`${V6}s = ${s}\nplot(request.security(s, "60", time))`, lower)
      expect(r.plots[0], s).toEqual(time)
    }
    const picked = run(`${V6}x = input.bool(true)\ns = ticker.modify(syminfo.tickerid, x ? session.extended : session.regular)\nplot(request.security(s, "60", time))`, lower)
    expect(picked.plots[0]).toEqual(time)
    expect(four.col('a6')).toEqual(time)
  })
  it('the regular session, named, is what it is unnamed', () => {
    const day = (i) => Array.from({ length: 7 }, (_, j) => ({ t: bars[i].t + j * 3600, o: 1, h: 1, l: 1, c: four.col('a7')[i], v: 1 })).filter((b) => b.t * 1000 <= four.col('a5')[i])
    const rows = [...four.col('a5').keys()].flatMap(day)
    const r = run(`${V6}plot(request.security(ticker.modify(syminfo.tickerid, session.regular), "60", time))
plot(request.security(ticker.new(syminfo.prefix, syminfo.ticker, session.regular), "60", close))`, held('60', rows))
    same(r, ['a5', 'a7'], four)
  })
  it('refused by name: an adjustment besides the session, the state of the session, a weekly chart', () => {
    const say = (line, more) => { const r = paste(`${V6}${line}`, { bars, symbol: RDDT, lowerTf: held('60', barsOf(hourly, 17)), ...more }); return r.ok ? JSON.stringify(r.errors) : String(r.reason) }
    expect(say('plot(request.security(ticker.modify(syminfo.tickerid, session.extended, adjustment.none), "60", time))')).toMatch(/session|modify/)
    expect(say('plot(request.security(ticker.modify(syminfo.tickerid, session.extended), "60", session.ismarket ? 1 : 0))')).toMatch(/session\.ismarket/)
  })
})

it('a bar is in the day its end is in, and a short day ends at 13:00', () => {
  const at = (day, h, m = 0) => Date.UTC(2026, 11, day, h + 5, m) / 1000
  const rows = [23, 24].flatMap((d) => Array.from({ length: 16 }, (_, k) => ({ t: at(d, 4 + k), o: 1, h: 1, l: 1, c: k, v: 1 })))
  const series = (code) => intrabarSeries(rows, code, '60', null, true)
  const held2 = (code) => { const s = series(code); return intrabarGroups([{ t: at(23, 9, 30) }, { t: at(24, 9, 30) }], s, 'D').map((g) => g.map((j) => new Date(s.bars[j].t * 1000).getUTCHours() - 5)) }
  expect(held2('60')).toEqual([[9, 10, 11, 12, 13, 14, 15], [9, 10, 11, 12]])
  expect(held2('240')).toEqual([[8, 12], [8]])
  expect(series('60').bars.filter((b) => b.day === 20261224)).toHaveLength(13)   // (04:00 to 17:00)
})
