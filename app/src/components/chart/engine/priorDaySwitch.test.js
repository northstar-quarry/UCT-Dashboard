// ⭐⭐ (2026-12-12) WHEN THE PREVIOUS DAY'S LEVELS CHANGE ON AN INTRADAY CHART, as TradingView shows them.
// `request.security(syminfo.tickerid, "D", high[1], lookahead = barmerge.lookahead_on)` changes on the first bar that STARTS at
// 09:30 New York or later: before it, the bars of the morning still show the day before's. ⚰️ Ours changed at the day's first bar
// (04:00), so all pre-market bars differed. A plain daily read (no look-ahead) changes on the day's LAST bar, and did already.
// Truth: `tests/fixtures/pine/prior_day_switch_spy.json`, cut from captures of our own probe (SPY; 5, 30 and 60 minutes with
// extended hours, 5 minutes without), across a clock change and two half days.
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { computeRuntimeColumns, resetRuntimeSessions } from './runtime/runtimeColumns.js'
import { __permitRuntimePaneForTests } from './runtimePaneGate.js'
import { __allowEveryRuntimeScriptForTests } from './runtimeKill.js'
import { OWN_DAILY_KEY } from './otherSymbols.js'

const { cases } = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '../tests/fixtures/pine/prior_day_switch_spy.json'), 'utf8'))
const READS = {
  prev_high: 'high[1], lookahead = barmerge.lookahead_on', prev_low: 'low[1], lookahead = barmerge.lookahead_on',
  prev_close: 'close[1], lookahead = barmerge.lookahead_on', sma20_prev: 'ta.sma(close, 20)[1], lookahead = barmerge.lookahead_on',
  close_off: 'close',
}
const rowsOf = (daily) => daily.map(([t, o, h, l, c]) => ({ t, o, h, l, c, v: 1 }))
const barsAt = (starts) => starts.map((t) => ({ t, o: 1, h: 2, l: 0.5, c: 1, v: 1 }))
const read = (what, starts, daily, tf, over = {}) => computeRuntimeColumns({ id: 'u_pd', meta: {}, plots: [], compute: { kind: 'runtime', fn: 'x', rev: 1, outputs: { p: 0 },
  source: `//@version=5\nindicator("t")\nx = request.security(syminfo.tickerid, "D", ${READS[what]})\nplot(x)` } }, barsAt(starts),
{ tf, newestBarIsForming: false, symbol: { ticker: 'SPY', exchange: 'AMEX' }, historyFromListing: true,
  secondary: new Map([[OWN_DAILY_KEY, { bars: daily, status: 'available' }]]), ...over }).p
const shownAt = (changes, n) => { const out = []; let k = 0; for (let i = 0; i < n; i++) { while (k + 1 < changes.length && changes[k + 1][0] <= i) k++; out.push(changes[k][1]) } return out }
const ny = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' }).format(new Date(t * 1000))

beforeEach(() => { __permitRuntimePaneForTests(); __allowEveryRuntimeScriptForTests(); resetRuntimeSessions() })

describe.each(cases)('SPY, $name', ({ tf, starts, daily, shown }) => {
  it.each(Object.keys(shown))('%s: every bar as TradingView shows it', (what) => {
    const ours = read(what, starts, rowsOf(daily), tf)
    const theirs = shownAt(shown[what], starts.length)
    let drawn = 0
    starts.forEach((t, i) => {
      if (!Number.isNaN(ours[i])) drawn += 1
      if (!(Math.abs(ours[i] - theirs[i]) <= 1e-6 * theirs[i])) throw new Error(`${ny(t)}: ours ${ours[i]}, TradingView ${theirs[i]}`)
    })
    expect(drawn).toBe(starts.length)
  })
})

describe('a day still trading', () => {
  const { starts, daily, tf } = cases.find((c) => c.name === '5 minutes, across a half day')
  const last = daily[daily.length - 1][0]
  it.each([['08:00', -2], ['09:25', -2], ['09:30', -1], ['15:00', -1]])('its own values are never shown: at %s', (clock, at) => {
    const held = starts.filter((t) => ny(t) < `${last}, ${clock}` || ny(t) === `${last}, ${clock}`)
    const rows = rowsOf(daily)
    const days = rows.slice()
    rows[rows.length - 1] = { t: last, o: 9e5, h: 9e5, l: 9e5, c: 9e5, v: 1 }
    const p = read('prev_high', held, rows, tf, { newestBarIsForming: true, secondary: new Map([[OWN_DAILY_KEY, { bars: rows, status: 'available', newestBarIsForming: true }]]) })
    expect(Math.max(...p)).toBeLessThan(1e4)
    const newest = p[p.length - 1]
    expect(newest).toBeCloseTo(days[days.length - 1 + at].h, 6)
  })
})
