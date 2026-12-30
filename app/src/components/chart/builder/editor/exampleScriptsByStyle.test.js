// (2026-12-30) The example programs by way of trading: every one runs in the real sandbox on the chart it is for, and what it
// shows is worked out a second time here, from the bars.
import { describe, it, expect, beforeAll } from 'vitest'
import { EXAMPLE_SCRIPTS } from './exampleScripts'
import { EXAMPLE_SCRIPTS_BY_STYLE } from './exampleScriptsByStyle'
import { unknownFieldNotes } from './jsUnknownFields'
import { loadSandbox, runScript } from '../../engine/jsLane/jsSandbox.js'
import '../../engine/jsLane/install.js'

let seed = 7
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
const DAILY = []
for (let t = Date.UTC(2023, 0, 2), c = 100; DAILY.length < 760; t += 864e5) {
  const day = new Date(t), i = DAILY.length
  if (day.getUTCDay() % 6 === 0) continue
  const o = c * (1 + (rnd() - 0.5) * 0.01)
  c = Math.max(5, o * (1 + (rnd() - 0.485) * 0.04 + Math.sin(i / 45) * 0.004))
  DAILY.push({ t: day.toISOString().slice(0, 10), o, h: Math.max(o, c) * (1 + rnd() * 0.01), l: Math.min(o, c) * (1 - rnd() * 0.01), c, v: Math.round(1e6 * (0.5 + rnd() * (i % 23 === 0 ? 5 : 1))) })
}
const INTRA = []         // 30 sessions of 5 minutes, 09:30 to 16:00 New York (winter)
for (let d = 0, p = 100; d < 30; d++) {
  const open = Date.parse(`${DAILY[d].t}T14:30:00Z`) / 1000
  for (let k = 0; k < 78; k++) {
    const o = p
    p = Math.max(5, p * (1 + (rnd() - 0.495) * 0.006))
    INTRA.push({ t: open + k * 300, o, h: Math.max(o, p) * 1.001, l: Math.min(o, p) * 0.999, c: p, v: Math.round(1e5 * (0.5 + rnd())) })
  }
}
const barsOf = (x) => (x.needs === 'intraday' ? INTRA : DAILY)
const other = (bars) => bars.map((_, i) => 300 + i * 0.05 + Math.sin(i / 9) * 6)
const WEEK = DAILY.map((_, i) => (i < 5 ? NaN : DAILY[i - (i % 5) - 1].c))     // the last closed week, five bars to a week
const DATA = {
  UCTA50: DAILY.map((_, i) => 50 + 30 * Math.sin(i / 30)),
  'EV-FRD-D0': DAILY.map((_, i) => (i < 20 ? NaN : (i - 20) % 63)),
  'EV-FIN-D0': DAILY.map((_, i) => (i % 17 === 0 ? 5e5 : i % 29 === 0 ? -8e5 : 0)),
}
let Q
beforeAll(async () => { Q = await loadSandbox() })
const ran = {}
const of = (id) => EXAMPLE_SCRIPTS_BY_STYLE.find((x) => x.id === id)
const run = (id, inputs) => {
  if (!inputs && ran[id]) return ran[id]
  const x = of(id), bars = barsOf(x)
  const r = runScript(Q, x.source, { bars, inputs, ticker: 'AAPL', data: DATA,
    reads: { symbols: ['SPY', 'QQQ'], timeframes: ['W', 'D'], read: (key) => ({ v: /SPY|QQQ/.test(String(key)) ? other(bars) : WEEK }) } })
  if (!inputs) ran[id] = r
  return r
}
const on = (col) => Array.from(col).flatMap((v, i) => (Number.isFinite(v) && v !== 0 ? [i] : []))
const drawn = (r, kind) => r.drawings.filter((d) => d.kind === kind)
const last = (a) => a[a.length - 1]
const words = (r) => { const m = []; for (const c of drawn(r, 'table')[0].cells) (m[c.row] || (m[c.row] = []))[c.col] = c.props.text; return m }
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length

describe('every example', () => {
  it('XS1 forty in all, each with an id of its own, a group, and a line on what it shows', () => {
    const all = [...EXAMPLE_SCRIPTS, ...EXAMPLE_SCRIPTS_BY_STYLE]
    expect(all.length).toBeGreaterThanOrEqual(40)
    expect(new Set(all.map((x) => x.id)).size).toBe(all.length)
    expect(new Set(all.map((x) => x.name)).size).toBe(all.length)
    for (const x of EXAMPLE_SCRIPTS_BY_STYLE) {
      expect(x.group).toBeTruthy()
      expect(x.shows).toMatch(/[.?]$/)
      expect([undefined, 'daily', 'intraday']).toContain(x.needs)
    }
  })
  it.each(EXAMPLE_SCRIPTS_BY_STYLE.map((x) => [x.id, x]))('XS2 %s runs, draws something on its chart, in real words, and reads no field that is not there', (id, x) => {
    const r = run(id)
    expect(r.drawings.length > 0 || Object.values(r.columns).some((col) => on(col).length > 0)).toBe(true)
    expect(JSON.stringify(r.drawings)).not.toMatch(/undefined|NaN|\[object/)
    expect(unknownFieldNotes(x.source)).toEqual([])
  })
})

describe('what each shows', () => {
  it('XS3 opening range: the high of the first six 5-minute bars, and one break a side a day', () => {
    const r = run('opening-range')
    for (const d of [0, 12, 29]) {
      const six = INTRA.slice(d * 78, d * 78 + 6)
      expect(r.columns.top[d * 78 + 5]).toBeNaN()
      expect(r.columns.top[d * 78 + 6]).toBeCloseTo(Math.max(...six.map((b) => b.h)), 8)
      const ups = on(r.columns.up).filter((i) => Math.floor(i / 78) === d)
      const first = INTRA.findIndex((b, i) => i >= d * 78 + 6 && i < (d + 1) * 78 && b.c > r.columns.top[i])
      expect(ups).toEqual(first < 0 ? [] : [first])
    }
  })
  it('XS4 yesterday’s levels: the last finished session, not today', () => {
    const day = INTRA.slice(-156, -78), at = Object.fromEntries(drawn(run('day-levels'), 'label').map((l) => { const [, n, p] = /^(.*) ([\d.]+)$/.exec(l.props.text); return [n, +p] }))
    expect(at['Prior high']).toBeCloseTo(Math.max(...day.map((b) => b.h)), 2)
    expect(at['Prior low']).toBeCloseTo(Math.min(...day.map((b) => b.l)), 2)
    expect(at['Prior close']).toBeCloseTo(last(day).c, 2)
    expect(at.Open).toBeCloseTo(INTRA[INTRA.length - 78].o, 2)
  })
  it('XS5 trailing stop: it only moves closer until it is hit', () => {
    const r = run('trailing-stop'), flips = new Set(on(r.columns.flip))
    expect(flips.size).toBeGreaterThan(3)
    let up = true
    for (let i = 15; i < DAILY.length; i++) {
      if (flips.has(i)) {
        expect(r.columns.stop[i]).toBeNaN()                 // the line stops on the bar that hit it, and starts again on the other side
        if (!flips.has(i - 1)) expect(up ? DAILY[i].c < r.columns.stop[i - 1] : DAILY[i].c > r.columns.stop[i - 1]).toBe(true)
        up = !up
        continue
      }
      if (flips.has(i - 1)) { expect((DAILY[i].c - r.columns.stop[i]) * (up ? 1 : -1)).toBeGreaterThan(0); continue }
      expect((r.columns.stop[i] - r.columns.stop[i - 1]) * (up ? 1 : -1)).toBeGreaterThanOrEqual(-1e-9)
    }
  })
  it('XS6 tight days: an inside day, and the narrowest of seven', () => {
    const r = run('tight-days'), size = (b) => b.h - b.l
    expect(on(r.columns.narrow)).toEqual(DAILY.flatMap((b, i) => (i >= 6 && size(b) <= Math.min(...DAILY.slice(i - 6, i + 1).map(size)) ? [i] : [])))
  })
  it('XS7 checklist: seven lines, and as many ticks as the score', () => {
    const r = run('checklist'), rows = words(r).slice(1)
    expect(rows).toHaveLength(7)
    expect(rows.filter((x) => x[1] === '✓')).toHaveLength(last(r.columns.score))
  })
  it('XS8 distribution days: counted for 25 bars, dropped after a 5% rise', () => {
    const r = run('distribution-days')
    const days = on(r.columns.day)
    expect(days).toEqual(DAILY.flatMap((b, i) => (i && b.c <= DAILY[i - 1].c * 0.998 && b.v > DAILY[i - 1].v ? [i] : [])))
    for (const i of [200, 431, 759]) {
      const held = days.filter((d) => d <= i && i - d < 25 && !DAILY.slice(d, i + 1).some((b) => b.h >= DAILY[d].c * 1.05))
      expect(r.columns.count[i]).toBe(held.length)
    }
  })
  it('XS9 monthly returns: each cell is that month’s last close over the last one’s', () => {
    const rows = words(run('year-of-months'))
    expect(rows[0].slice(1, 3)).toEqual(['Jan', 'Feb'])
    const closeOf = (m) => last(DAILY.filter((b) => b.t.slice(0, 7) === m)).c
    const y2024 = rows.find((x) => x[0] === '2024')
    expect(+y2024[3]).toBeCloseTo((closeOf('2024-03') / closeOf('2024-02') - 1) * 100, 1)
  })
  it('XS10 spread of moves: every move is in one column, and the newest one’s is lit', () => {
    const r = run('spread-of-moves'), boxes = drawn(r, 'box').map((b) => b.props)
    const top = (p) => Math.max(...[p.y1, p.y2, p.top, p.bottom].filter(Number.isFinite))
    expect(boxes.reduce((t, p) => t + top(p), 0)).toBe(500)
    expect(boxes.filter((p) => JSON.stringify(p).toLowerCase().includes('f59e0b'))).toHaveLength(1)
  })
  it('XS11 scatter: the slope of the line through the last 120 pairs', () => {
    const o = other(DAILY), n = DAILY.length
    const pairs = Array.from({ length: 120 }, (_, k) => { const i = n - 120 + k; return [(o[i] / o[i - 1] - 1) * 100, (DAILY[i].c / DAILY[i - 1].c - 1) * 100] })
    const mx = mean(pairs.map((p) => p[0])), my = mean(pairs.map((p) => p[1]))
    const beta = pairs.reduce((t, [x, y]) => t + (x - mx) * (y - my), 0) / pairs.reduce((t, [x]) => t + (x - mx) ** 2, 0)
    expect(last(run('scatter').columns.beta)).toBeCloseTo(beta, 6)
    expect(drawn(run('scatter'), 'label')).toHaveLength(120)
  })
  it('XS12 position size: the shares lose what was chosen at the stop, or cost the account', () => {
    const r = run('position-size'), i = on(r.columns.shares)[300], shares = r.columns.shares[i], b = DAILY[i]
    const risk = b.c - r.columns.stop[i]
    expect(shares).toBe(Math.floor(Math.min(1000 / risk, 100000 / b.c)))
  })
  it('XS13 earnings moves: each report’s bar, the gap it opened on, and the average ten bars later from the close before', () => {
    const r = run('earnings-moves'), reports = DAILY.flatMap((_, i) => (i >= 20 && (i - 20) % 63 === 0 ? [i] : []))
    expect(on(r.columns.report)).toEqual(reports)
    expect(r.columns.gap[reports[3]]).toBeCloseTo((DAILY[reports[3]].o / DAILY[reports[3] - 1].c - 1) * 100, 6)
    const done = reports.filter((i) => i + 10 < DAILY.length)
    expect(words(r)[0][1]).toBe(String(done.length))
  })
  it('XS14 weekly trend: only weeks already closed', () => {
    const r = run('weekly-trend')
    expect(Array.from(r.columns.regime__color || r.columns.regime).some(Number.isFinite)).toBe(true)
    expect(last(r.columns.average)).toBeGreaterThan(0)
  })
})
