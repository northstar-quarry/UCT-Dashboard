// app/src/components/chart/engine/runtime/__tests__/requestPeriodCaptures.test.js
//
// ⭐⭐⭐ ENGINE 138 — REQUESTS AT THE LONG PERIODS, THE MOMENTS OF A REQUESTED BAR, `gaps_on` AND `calc_bars_count`, every plot of
// the captures held bar for bar (`hist-check-60` / `61` / `74` / `75`, NYSE:RDDT 1D from its first bar, 692 bars; `61` on
// AMEX:SPY too, 1,322 bars). The scripts are the captures' own sources, pasted at the member door.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'
import { longPeriodBucket } from '../../requestPeriods.js'
import { computeRuntimeColumns } from '../runtimeColumns.js'

beforeAll(openDoor)
afterAll(closeDoor)

const HARNESS = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const load = (id) => {
  const cap = JSON.parse(fs.readFileSync(path.join(HARNESS, `${id}.json`), 'utf8'))
  const rows = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t: new Date(t * 1000).toISOString().slice(0, 10), o, h, l, c, v }))
  const titles = Object.fromEntries(cap.study.plots.map((p) => [p.id, cap.study.styles[p.id].title]))
  const plots = cap.plotValues.fields.slice(1).map((f, k) => ({ title: titles[f], values: cap.plotValues.rows.map((r) => r[k + 1]) }))
  return { cap, rows, plots }
}
const SPY = load('hist-check-61-spy-1d-2026-12-22')
const known = (v) => v !== null && v !== undefined && Number.isFinite(v)

/** Every plot against the capture's; `skip(title, bar)` names what is not compared. Returns the bars compared per plot. */
const holds = (run, plots, { from = 0, shift = () => 0, skip = () => false } = {}) => {
  expect(run.ok, run.reason).toBe(true)
  expect(run.errors).toEqual({})
  expect(run.plots).toHaveLength(plots.length)
  plots.forEach(({ title, values }, k) => {
    for (let i = from; i < values.length; i += 1) {
      if (skip(title, i)) continue
      const want = values[i]
      const got = run.plots[k][i]
      if (!known(want)) expect(known(got), `${title} bar ${i}: ${got} for na`).toBe(false)
      else expect(Math.abs(got + shift(title) - want), `${title} bar ${i}: ${got} for ${want}`).toBeLessThanOrEqual(1e-9 * Math.max(1, Math.abs(want)))
    }
  })
}

/** The capture's own source, `size` plots at a time (a script here may make 16 requests), as written and with a loop (the loop is
 *  what puts a script on the lane that runs it bar by bar). `run(source, plots, looped)`. */
const inParts = (cap, plots, size, run) => {
  const lines = cap.source.text.split('\n')
  const shown = lines.filter((x) => x.startsWith('plot('))
  const head = lines.filter((x) => !x.startsWith('plot('))
  expect(shown).toHaveLength(plots.length)
  for (const looped of [false, true]) {
    for (let k = 0; k < shown.length; k += size) {
      const loop = looped ? ['float k__ = 0', 'for i__ = 0 to 1', '    k__ := k__ + i__'] : []
      run([...head, ...loop, ...shown.slice(k, k + size), ...(looped ? ['plot(k__)'] : [])].join('\n'), plots.slice(k, k + size), looped)
    }
  }
}
// a request that looks back holds its newest bar until the next one says whether its period ended (`request:htf-newest-unconfirmed`)
const HELD = { 60: ['w1', 'w2', 'm1', 'm2'], 61: ['q3', 's2', 'y3', 'w2'], 74: ['g1', 'g3', 'g4', 'g6', 'g8', 'g11', 'g12'], 75: ['c0', 'c1', 'c2', 'c3', 'c4', 'c5'] }

describe('the captures', () => {
  it.each(['60', '61', '74', '75'])('hist-check-%s on RDDT, every plot on every bar', (n) => {
    const { cap, rows, plots } = load(`hist-check-${n}-rddt-1d-2026-12-22`)
    expect(rows).toHaveLength(692)
    const last = rows.length - 1
    inParts(cap, plots, 12, (source, part, looped) => {
      const run = paste(source, { bars: rows, supply: { SPY: SPY.rows } })
      expect(run.ok, run.reason).toBe(true)
      if (looped) { expect(run.def.compute.kind).toBe('runtime'); run.plots.length -= 1 }
      holds(run, part, { skip: (title, i) => i === last && HELD[n].includes(title) })
      part.forEach(({ title }, k) => { if (HELD[n].includes(title)) expect(known(run.plots[k][last]), title).toBe(false) })
    })
  })
  it('hist-check-61 on SPY: the same groups on another symbol, numbered back to its listing', () => {
    // SPY's own first bar in each period's count (its days from 1993), which a chart that starts in 2021 cannot count itself
    const first = { q5: 114, s3: 57, y5: 28, d2: 1824, d5: 1471, d7: 748, w3: 750 }
    // the capture's first bar stands inside its periods: those of 2021 are built from part of themselves here (the off-listing run below)
    const from = SPY.rows.findIndex((r) => r.t >= '2022-01-03')
    const last = SPY.rows.length - 1
    inParts(SPY.cap, SPY.plots, 12, (source, part, looped) => {
      const run = paste(source, { bars: SPY.rows })
      expect(run.ok, run.reason).toBe(true)
      if (looped) run.plots.length -= 1
      holds(run, part, { from, shift: (title) => first[title] || 0, skip: (title, i) => (i === last && HELD[61].includes(title)) || (/^[qy]4$/.test(title) && i < from + 252) })
    })
  })
  it('hist-check-63 (engine 141): two, three and fifteen sessions, three weeks, two months, and the moments of the long periods', () => {
    for (const [sym, first] of [['rddt', {}], ['spy', { b2: 3707, b4: 2474, b6: 503, b8: 525, b10: 175 }]]) {
      const { cap, rows, plots } = load(`hist-check-63-${sym}-1d-2026-12-22`)
      const last = rows.length - 1
      // (SPY's capture opens inside its periods: the ones of its first year are built from part of themselves)
      const from = sym === 'spy' ? rows.findIndex((r) => r.t >= '2023-01-03') : 0
      inParts(cap, plots, 10, (source, part, looped) => {
        const run = paste(source, { bars: rows })
        expect(run.ok, run.reason).toBe(true)
        if (looped) run.plots.length -= 1
        holds(run, part, { from, shift: (title) => first[title] || 0, skip: (title, i) => i === last && title === 'b11' })
      })
    }
  })
  it('SPY back to 1993: the number of every group its first bar stands in', () => {
    const days = load('vw-bi-weekofyear-spy-1d-2026-11-19').cap.plotValues.rows.map((r) => new Date(r[0] * 1000).toISOString().slice(0, 10))
    expect(days[0]).toBe('1993-01-29')
    const upTo = days.filter((d) => d <= '2021-09-17')
    for (const [code, n] of [['3M', 114], ['6M', 57], ['12M', 28], ['4D', 1824], ['5D', 1471], ['10D', 748], ['2W', 750]]) {
      expect(new Set(upTo.map((d) => longPeriodBucket(d, code))).size - 1, code).toBe(n)
    }
  })
  it('hist-check-62: a request at the chart\'s own period with `calc_bars_count` cuts the whole script there, so it is refused', () => {
    const { cap, plots, rows } = load('hist-check-62-rddt-1d-2026-12-22')
    expect(cap.plotValues.rows).toHaveLength(20)
    const run = paste(cap.source.text, { bars: rows, supply: {} })
    expect(run.ok).toBe(false)
    expect(run.reason).toMatch(/calc_bars_count =` on a request of the chart’s own timeframe makes TradingView run the WHOLE script on its last/)
    // its weekly requests read the full history (its monthly one, `g3`, does not: a cut script is another run): their last 20 bars are the ones a script without it draws
    const others = cap.source.text.split('\n').filter((l) => !/"(D|M)"/.test(l) && !/g3/.test(l)).join('\n')
    const kept = plots.filter((p) => p.title !== 'c6' && p.title !== 'g3')
    const rest = paste(others, { bars: rows })
    expect(rest.ok, rest.reason).toBe(true)
    expect(rest.plots).toHaveLength(kept.length)
    const off = rows.length - 20
    kept.forEach(({ title, values }, k) => values.forEach((want, i) => {
      // (the newest bar is held, and at the first of the cut bars the week before it is new to that script)
      if (i === 19 || i < 2) return
      const got = rest.plots[k][off + i]
      if (known(want)) expect(Math.abs(got - want), `${title} bar ${i}`).toBeLessThanOrEqual(1e-9 * Math.max(1, Math.abs(want)))
      else expect(known(got), `${title} bar ${i}`).toBe(false)
    }))
  })
})

const RDDT = load('hist-check-61-rddt-1d-2026-12-22')
const LOOP = ['float k__ = 0', 'for i__ = 0 to 1', '    k__ := k__ + i__']
const T = 'syminfo.tickerid'
const run = (lines, opts = {}) => paste(['//@version=6', 'indicator("x")', ...lines].join('\n'), { bars: RDDT.rows, supply: { SPY: SPY.rows }, ...opts })
const column = (ir, opts) => {
  const r = run([...LOOP, `x__ = ${ir}`, 'plot(x__)', 'plot(k__)'], opts)
  expect(r.ok, r.reason).toBe(true)
  expect(r.errors).toEqual({})
  expect(r.def.compute.kind).toBe('runtime')
  return r.plots[0]
}
const same = (a, b) => { expect(a).toHaveLength(b.length); a.forEach((v, i) => (known(b[i]) ? expect(v, `bar ${i}`).toBeCloseTo(b[i], 8) : expect(known(v), `bar ${i}`).toBe(false))) }

describe('the same rules through other spellings', () => {
  it('a clock field of a requested bar is the clock where that bar opens, on both lanes', () => {
    for (const code of ['W', 'M']) {
      for (const f of ['year', 'month', 'dayofmonth', 'dayofweek', 'hour', 'minute']) {
        const got = column(`request.security(${T}, "${code}", ${f}, lookahead = barmerge.lookahead_on)`)
        const at = column(`request.security(${T}, "${code}", time, lookahead = barmerge.lookahead_on)`)
        const p = (ms) => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(ms).map((x) => [x.type, Number(x.value)]))
        const want = at.map((ms) => { const q = p(ms); return { year: q.year, month: q.month, dayofmonth: q.day, dayofweek: new Date(Date.UTC(q.year, q.month - 1, q.day)).getUTCDay() + 1, hour: q.hour, minute: q.minute }[f] })
        same(got, want)
        const host = run([`plot(request.security(${T}, "${code}", ${f}, lookahead = barmerge.lookahead_on))`])
        if (host.ok) same(host.plots[0], want)
      }
    }
  })
  it('another symbol at the chart\'s own period: its day\'s two moments', () => {
    const open = column('request.security("AMEX:SPY", timeframe.period, time)')
    const close = column('request.security("AMEX:SPY", timeframe.period, time_close)')
    const own = load('hist-check-60-rddt-1d-2026-12-22').plots
    same(open, own[0].values)
    same(close, own[1].values)
  })
  it('a tuple, a name, a function\'s parameter and a mutable timeframe settled before the first bar', () => {
    const q1 = RDDT.plots.find((p) => p.title === 'q1').values
    const q4 = RDDT.plots.find((p) => p.title === 'q4').values
    const r = run([...LOOP, `[a, b] = request.security(${T}, "3M", [open, high[1]], lookahead = barmerge.lookahead_on)`, 'plot(a)', 'plot(b)', 'plot(k__)'])
    expect(r.ok, r.reason).toBe(true)
    same(r.plots[0], q1)
    same(r.plots[1], q4)
    for (const lines of [['f(t) => request.security(syminfo.tickerid, t, open, lookahead = barmerge.lookahead_on)', 'plot(f("3M"))'],
      ['string tf = "W"', 'if timeframe.isdaily', '    tf := "3M"', `plot(request.security(${T}, tf, open, lookahead = barmerge.lookahead_on))`]]) {
      const g = run([...LOOP, ...lines, 'plot(k__)'])
      expect(g.ok, g.reason).toBe(true)
      same(g.plots[0], q1)
    }
  })
  it('v3 and v4: `security(…)` with gaps and with a long period', () => {
    const old = (v, line) => { const r = paste([`//@version=${v}`, 'study("x")', line].join('\n'), { bars: RDDT.rows }); expect(r.ok, r.reason).toBe(true); return r.plots[0] }
    const g1 = load('hist-check-74-rddt-1d-2026-12-22').plots[0].values
    for (const v of [3, 4]) {
      same(old(v, 'plot(security(tickerid, "W", close, barmerge.gaps_on))'.replace('tickerid', v === 4 ? T : 'tickerid')), g1)
      const earlier = old(v, `u = security(${v === 4 ? T : 'tickerid'}, "W", close, barmerge.gaps_on)\nplot(u[1])`)
      same(earlier.slice(1), g1.slice(0, -1))
      same(old(v, `plot(security(${v === 4 ? T : 'tickerid'}, "3M", open, barmerge.gaps_off, barmerge.lookahead_on))`), RDDT.plots.find((p) => p.title === 'q1').values)
    }
  })
  it('gaps by the keyword, the position, a constant\'s name, and in a built-in, a condition and a bar back', () => {
    const g1 = load('hist-check-74-rddt-1d-2026-12-22').plots[0].values
    for (const e of [`request.security(${T}, "W", close, barmerge.gaps_on)`, `request.security(${T}, "W", close, barmerge.gaps_on, barmerge.lookahead_off)`]) same(column(e), g1)
    const named = run([...LOOP, 'g = barmerge.gaps_on', `plot(request.security(${T}, "W", close, g))`, 'plot(k__)'])
    expect(named.ok, named.reason).toBe(true)
    same(named.plots[0], g1)
    same(run([`u = request.security(${T}, "W", close, gaps = barmerge.gaps_on)`, 'plot(na(u) or na(u[1]) ? 0 : 1)']).plots[0].slice(0, -1), g1.slice(1).map(() => 0))
    // a long period with gaps: its first bar with look-ahead on, its last with it off
    const every = column(`request.security(${T}, "5D", close, lookahead = barmerge.lookahead_on)`)
    same(column(`request.security(${T}, "5D", close, gaps = barmerge.gaps_on, lookahead = barmerge.lookahead_on)`), every.map((v, i) => (i && longPeriodBucket(RDDT.rows[i].t, '5D') === longPeriodBucket(RDDT.rows[i - 1].t, '5D') ? NaN : v)))
  })
  it('a day count holds across New Year, and a half day and a holiday count as they trade', () => {
    expect(longPeriodBucket('2025-12-31', '5D')).not.toBe(longPeriodBucket('2026-01-02', '5D'))
    // 4 July 2024 is no session: 1, 2, 3 (a half day), 5, 8, 9 July
    const g = ['2024-07-01', '2024-07-02', '2024-07-03', '2024-07-05', '2024-07-08'].map((d) => longPeriodBucket(d, '4D'))
    expect(new Set(g).size).toBe(2)
    expect(longPeriodBucket('2024-12-30', '2W')).not.toBe(longPeriodBucket('2025-01-06', '2W'))
  })
})

describe('⛔ never a value that is not known', () => {
  const refusal = (lines, opts) => {
    const r = run(lines, opts)
    if (!r.ok) return JSON.stringify([r.reason, r.declined])
    return JSON.stringify(r.errors)
  }
  it('a chart that does not reach the listing: what it draws is what the capture shows, its cut first periods left out', () => {
    for (const { title, values } of SPY.plots.filter((p) => /^(q[1-4]|s[12]|y[1-4]|d[1346]|w[12])$/.test(p.title))) {
      const line = SPY.cap.source.text.split('\n').find((l) => l.endsWith(`"${title}")`))
      const source = ['//@version=6', 'indicator("x")', 'on = barmerge.lookahead_on', `t = ${T}`, line].join('\n')
      let got = null
      try {
        got = computeRuntimeColumns({ id: 'n', compute: { kind: 'runtime', fn: 'runtime:n', outputs: { a: 0 }, source } }, SPY.rows, { tf: 'D', newestBarIsForming: false, historyFromListing: false, symbol: { ticker: 'SPY', exchange: 'AMEX' } }).a
      } catch (e) { expect(String(e.message), title).toMatch(/first|history|listing/); continue }
      values.forEach((v, i) => { if (known(got[i])) expect(got[i], `${title} bar ${i}`).toBeCloseTo(v, 6) })
    }
  })
  it('the newest bar still moving: a request with gaps holds it', () => {
    const last = RDDT.rows.length - 1
    expect(known(column(`request.security(${T}, "W", close, gaps = barmerge.gaps_on)`, { forming: true })[last])).toBe(false)
    expect(known(column(`request.security(${T}, "W", close[1], gaps = barmerge.gaps_on, lookahead = barmerge.lookahead_on)`, { bars: RDDT.rows.slice(0, 686), forming: true })[685])).toBe(false)
  })
  it('a length no capture shows, a day the exchange is closed, a moment over such a day', () => {
    expect(refusal([`plot(request.security(${T}, "6D", close))`])).toMatch(/6D.*resamples weekly and monthly \(and `2D`, `3D`, `4D`, `5D`, `10D`, `15D`, `2W`, `3W`, `2M`, `3M`, `6M`, `12M`\) from the daily bars/)
    expect(refusal([`plot(request.security(${T}, "4W", close))`])).toMatch(/4W.*has no bars for/)
    const saturday = [...RDDT.rows.slice(0, 40), { ...RDDT.rows[40], t: '2024-05-18' }, ...RDDT.rows.slice(41)]
    expect(refusal([`plot(request.security(${T}, "5D", close))`], { bars: saturday })).toMatch(/a day they are closed/)
    expect(refusal([`plot(request.security(${T}, "3M", close))`], { bars: saturday })).toMatch(/a day they are closed/)
    expect(refusal([`plot(request.security(${T}, "3M", time))`], { bars: saturday })).toMatch(/a day they are closed/)
    expect(refusal(['plot(request.security(ticker.heikinashi(syminfo.tickerid), "D", dayofweek))'])).toMatch(/the time of the bars it asks for/)
  })
  it('a long period on a weekly chart: its weeks are not cut into days', () => {
    const source = ['//@version=6', 'indicator("x")', `plot(request.security(${T}, "3M", close))`].join('\n')
    expect(() => computeRuntimeColumns({ id: 'n', compute: { kind: 'runtime', fn: 'runtime:n', outputs: { a: 0 }, source } }, RDDT.rows.filter((r) => new Date(`${r.t}T00:00:00Z`).getUTCDay() === 5), { tf: 'W', newestBarIsForming: false, historyFromListing: true, symbol: { ticker: 'RDDT', exchange: 'NYSE' } })).toThrow(/3M.*on a `W` chart, in a form the host lane does not read/)
  })
  it('`calc_bars_count` below the chart, and gaps below it', () => {
    expect(refusal([`plot(request.security(${T}, "60", close, calc_bars_count = 20))`])).toMatch(/what it does at this timeframe is not measured/)
    expect(refusal([`plot(request.security(${T}, "60", close, gaps = barmerge.gaps_on))`])).toMatch(/60/)
  })
})
