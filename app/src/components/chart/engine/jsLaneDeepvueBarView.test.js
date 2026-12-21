// ⭐ (2026-12-21) THE BAR A DEEPVUE PROGRAM IS HANDED (prelude.js `midOf`): what every bar shares is set once a run, and
// what each bar computes (its UTC calendar, its session, hlcc4, its price source) is read only when the program asks. This
// proves each reader answers for the bar being computed, on every bar, and that a program may still assign one of those
// names on one bar without it reaching the next. The expected values are computed here from the bars themselves.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { checkJs, definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import './jsLane/install.js'

// two sessions of 5 minute bars, 08:00 to 17:55 New York (EST, UTC-5): pre-market, the regular session and after hours
const BARS = []
for (const day of ['2025-12-03', '2025-12-04']) {
  for (let m = 13 * 60; m < 23 * 60; m += 5) {
    const t = Date.parse(`${day}T00:00:00Z`) / 1000 + m * 60, k = BARS.length, c = 100 + 3 * Math.sin(k / 9) + (k % 7) * 0.1
    BARS.push({ t, o: c - 0.2, h: c + 0.7, l: c - 0.9, c, v: 1000 + k })
  }
}
const CTX = { tf: '5', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => 'NASDAQ' }
const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))
const OUTS = ['hour', 'minute', 'newDay', 'dom', 'mkt', 'pre', 'hl4', 'srcv', 'yr', 'cnt', 'intra', 'settled']
const PORTED = `// Deepvue indicator, run as written by UCT's Deepvue layer.
var __dvH = { name: "Bar view", pane: "new", timeframes: [], symbols: [], reqs: {  } };

globalThis.__dvDef = {
  name: 'Bar view', panel: 'new',
  params: { src: { type: 'select', default: 'hl2', options: [{ label: 'HL2', value: 'hl2' }, { label: 'Close', value: 'close' }], label: 'Source' } },
  outputs: { ${OUTS.map((k) => `${k}: { type: 'line' }`).join(', ')} },
  compute: (bar) => {
    if (bar.index === 5) bar.year = 1;
    return { hour: bar.hour, minute: bar.minute, newDay: bar.isNewDay ? 1 : 0, dom: bar.dayofmonth,
      mkt: bar.session.ismarket ? 1 : 0, pre: bar.session.ispremarket ? 1 : 0, hl4: bar.hlcc4, srcv: bar.source,
      yr: bar.year, cnt: bar.barCount, intra: bar.isintraday ? 1 : 0,
      // a read settles on this bar as a plain field (a loop reading bar.year over its history pays no getter per step)
      settled: ['hour', 'session', 'hlcc4', 'source'].every((k) => { const d = Object.getOwnPropertyDescriptor(bar, k); return d && 'value' in d }) ? 1 : 0 };
  },
};

indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));
`

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

describe('the bar a Deepvue program is handed', () => {
  it('reads its calendar, session, hlcc4 and source for the bar being computed, on every bar; an assignment stays on its bar', async () => {
    const ok = await checkJs(PORTED, { bars: BARS })
    expect(ok.ok, JSON.stringify(ok)).toBe(true)
    const def = definitionFromScript({ source: PORTED }, ok.meta, { id: 'u_dv_barview' })
    const c = computeFor(def, BARS, {}, CTX)
    expect(columnErrors(c)).toEqual({})
    const col = Object.fromEntries(OUTS.map((k) => [k, vals(c[k])]))
    let market = 0, pre = 0
    BARS.forEach((b, i) => {
      const d = new Date(b.t * 1000), nyMin = d.getUTCHours() * 60 + d.getUTCMinutes() - 5 * 60
      const at = `bar ${i}`
      expect(col.hour[i], at).toBe(d.getUTCHours())
      expect(col.minute[i], at).toBe(d.getUTCMinutes())
      expect(col.dom[i], at).toBe(d.getUTCDate())
      expect(col.newDay[i], at).toBe(i === 0 || new Date(BARS[i - 1].t * 1000).getUTCDate() !== d.getUTCDate() ? 1 : 0)
      expect(col.mkt[i], at).toBe(nyMin >= 570 && nyMin < 960 ? 1 : 0)
      expect(col.pre[i], at).toBe(nyMin < 570 ? 1 : 0)
      expect(col.hl4[i], at).toBeCloseTo((b.h + b.l + 2 * b.c) / 4, 9)
      expect(col.srcv[i], at).toBeCloseTo((b.h + b.l) / 2, 9)
      expect(col.yr[i], at).toBe(i === 5 ? 1 : 2025)
      expect(col.cnt[i], at).toBe(BARS.length)
      expect(col.intra[i], at).toBe(1)
      expect(col.settled[i], at).toBe(1)
      market += col.mkt[i]; pre += col.pre[i]
    })
    expect(market).toBe(2 * 78)        // not vacuous: both sessions' regular bars are read as such
    expect(pre).toBe(2 * 18)
  })
})
