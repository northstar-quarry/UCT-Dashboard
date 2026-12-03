import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { generateHistory, scoreBreakdown, HISTORY_START } from './market'
import { handleDemoRequest, demoClock, PATH_METRICS, PANEL_METRICS, UNIVERSE_PANEL_METRICS } from './handlers'
import { sessionsBetween, isSession, nyNow } from './calendar'
import { METRIC_META, ALL_METRICS } from '../../pages/breadth/chartMetrics'
import { HM_METRICS } from '../../pages/breadth/heatmapMetrics'
import { SENTIMENT_PANELS, VOLATILITY_PANELS } from '../../pages/positioning/positioningPanels'
import { ROTATION_PANELS } from '../../pages/breadth/views/rotation'
import { METRIC_LABELS, HORIZONS } from '../../pages/breadth/analogues/analoguesFormat'
import { demoWanted } from './installBreadthDemo'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const END = '2026-11-27'
// 2026-11-30 (a Monday) 14:05 New York = 19:05 UTC: the live session is that Monday.
const LIVE_NOW = Date.UTC(2026, 10, 30, 19, 5)
// Saturday 2026-11-28, noon New York: no live session.
const WEEKEND_NOW = Date.UTC(2026, 10, 28, 17, 0)

const get = (url, now = LIVE_NOW) => {
  const a = handleDemoRequest(url, {}, now)
  expect(a, url).not.toBeNull()
  expect(a.status, url).toBe(200)
  return JSON.parse(JSON.stringify(a.body))           // exactly what the page receives
}

/** Every column key the Monitor's COLS table declares (read from source: importing Breadth.jsx mounts too much). */
function monitorColumnKeys() {
  // line endings normalised: a Windows checkout (CRLF) never contains "\n]\n", so the slice ran past COLS into
  // the page's menus (2026-12-03: snapshot / link / csv / hide read as columns)
  const src = readFileSync(path.join(HERE, '../../pages/Breadth.jsx'), 'utf8').replace(/\r\n/g, '\n')
  const block = src.slice(src.indexOf('export const COLS'), src.indexOf('\n]\n', src.indexOf('export const COLS')))
  return [...block.matchAll(/key: '([a-z0-9_]+)'/g)].map(m => m[1])
}

describe('breadth demo: the synthetic history', () => {
  const h = generateHistory(END)

  it('is deterministic', () => {
    const a = JSON.stringify(generateHistory('2026-11-25').rows.slice(-50))
    const b = JSON.stringify(generateHistory('2026-11-24').rows.slice(-49))
    expect(a.length).toBeGreaterThan(100)
    // The same date carries the same row whichever day the history ends on.
    expect(JSON.parse(a).slice(0, 49)).toEqual(JSON.parse(b))
  })

  it('covers every session from 2008-01-02 through the end date', () => {
    expect(h.rows[0].date).toBe(HISTORY_START)
    expect(h.rows[h.rows.length - 1].date).toBe(END)
    expect(h.dates).toEqual(sessionsBetween(HISTORY_START, END))
    expect(h.rows.length).toBeGreaterThan(4700)
    expect(isSession('2026-11-26')).toBe(false)       // Thanksgiving
    expect(isSession('2025-04-18')).toBe(false)       // Good Friday
  })

  it('keeps every value in its range', () => {
    for (const r of h.rows) {
      for (const k of Object.keys(r).filter(k => k.startsWith('pct_above_'))) {
        expect(r[k]).toBeGreaterThanOrEqual(0)
        expect(r[k]).toBeLessThanOrEqual(100)
      }
      for (const k of ['aaii_bulls', 'aaii_bears', 'aaii_neutral', 'breadth_score', 'cnn_fear_greed']) {
        expect(r[k], `${k} ${r.date}`).toBeGreaterThanOrEqual(0)
        expect(r[k], `${k} ${r.date}`).toBeLessThanOrEqual(100)
      }
      expect(Math.round((r.aaii_bulls + r.aaii_neutral + r.aaii_bears) * 10)).toBe(1000)
      expect(r.aaii_spread).toBeCloseTo(r.aaii_bulls - r.aaii_bears, 6)
      expect(r.advancing + r.declining).toBeLessThanOrEqual(r.universe_count)
      expect(r.vix).toBeGreaterThan(8)
      expect(r.cboe_putcall).toBeGreaterThan(0.3)
      expect(r.rsp_spy_ratio).toBeGreaterThanOrEqual(0.27)
      expect(r.rsp_spy_ratio).toBeLessThanOrEqual(0.44)
    }
  })

  it('has recognizable regimes: the 2008 and 2020 crashes, a bull into 2026', () => {
    const at = (d) => h.rows.find(r => r.date >= d)
    expect(at('2009-03-09').sp500_close).toBeLessThan(at('2008-01-02').sp500_close * 0.6)
    expect(at('2020-03-23').sp500_close).toBeLessThan(at('2020-02-19').sp500_close * 0.75)
    expect(at('2020-03-23').vix).toBeGreaterThan(40)
    expect(h.rows[h.rows.length - 1].sp500_close).toBeGreaterThan(at('2023-01-03').sp500_close * 1.4)
    expect(at('2008-11-20').pct_above_50sma).toBeLessThan(25)
    expect(h.rows.some(r => r.is_ftd)).toBe(true)
  })

  it('scores the way the attribution says it does', () => {
    const r = h.rows[h.rows.length - 1]
    expect(scoreBreakdown(r).total).toBe(r.breadth_score)
  })

  it('generates fast (memoized after the first call)', () => {
    const t0 = performance.now()
    generateHistory('2026-11-20')
    const cold = performance.now() - t0
    const t1 = performance.now()
    generateHistory('2026-11-20')
    expect(performance.now() - t1).toBeLessThan(5)
    expect(cold).toBeLessThan(1500)                   // generous for CI; ~100-200 ms locally
  })
})

describe('breadth demo: every key the page asks for is served', () => {
  const live = get('/api/breadth-monitor/live')
  const row = live.row

  it('the Monitor row holds every column, tile, chart metric, study and analogue field', () => {
    const keys = new Set([
      ...monitorColumnKeys(),
      ...HM_METRICS.filter(m => !m.isHeader).map(m => m.key),
      ...Object.keys(METRIC_META),
      ...ALL_METRICS.map(m => m.key),
      ...ROTATION_PANELS.map(p => p.key).filter(k => k !== 'vol_spread'), 'vxn', 'vix',
      ...METRIC_LABELS.map(([k]) => k),
      'spy_above_10sma', 'spy_above_20sma', 'spy_above_50sma', 'spy_above_200sma',
      'qqq_above_10sma', 'qqq_above_20sma', 'qqq_above_50sma', 'qqq_above_200sma',
      'aaii_survey_date', 'naaim_date', 'market_phase', 'spy_day_pct', 'qqq_day_pct',
    ])
    const absent = [...keys].filter(k => row[k] === undefined)
    expect(absent).toEqual([])
  })

  it('/series answers every chartable metric with no "missing"', () => {
    const chartable = ALL_METRICS.map(m => m.key).filter(k => METRIC_META[k]?.chartable !== false)
    for (let i = 0; i < chartable.length; i += 8) {
      const keys = chartable.slice(i, i + 8)
      const body = get(`/api/breadth-monitor/series?keys=${keys.join(',')}&from=2008-01-02&to=2026-11-30`)
      expect(body.missing).toEqual([])
      for (const k of keys) {
        expect(body.series[k].length).toBe(body.dates.length)
        expect(body.series[k].filter(v => v != null).length).toBeGreaterThan(body.dates.length * 0.95)
      }
      expect(body.sessions).toBe(body.dates.length)
      expect(body.ftd.length).toBeGreaterThan(5)
    }
  })

  it('/positioning/series answers every Sentiment and Volatility line at every range', () => {
    const keys = [...SENTIMENT_PANELS, ...VOLATILITY_PANELS].flatMap(p => p.lines.map(l => l.key))
    for (const range of ['1y', '5y', 'max']) {
      const body = get(`/api/positioning/series?keys=${keys.join(',')}&range=${range}`)
      for (const k of keys) {
        expect(body.series[k].points.length, `${k} ${range}`).toBeGreaterThan(range === '1y' ? 40 : 200)
        expect(body.series[k].first).toBe(body.series[k].points[0].t)
      }
    }
  })

  it('the live session path holds every path metric and moves between polls', () => {
    for (const k of PATH_METRICS) expect(live.path[k]?.length, k).toBeGreaterThanOrEqual(2)
    expect(live.superseded).toBe(false)
    expect(live.session_date).toBe('2026-11-30')
    const again = get('/api/breadth-monitor/live')
    expect(again.row.pct_above_50sma).not.toBe(row.pct_above_50sma)
  })
})

describe('breadth demo: routes', () => {
  it('the monitor window is newest-first and stops before the live session', () => {
    const body = get('/api/breadth-monitor?days=90')
    expect(body.rows).toHaveLength(90)
    expect(body.rows[0].date).toBe('2026-11-27')   // Friday before the live Monday
    expect(body.rows[0].date > body.rows[1].date).toBe(true)
    expect(body.min_date).toBe(HISTORY_START)
    const teleport = get('/api/breadth-monitor?days=10&end=2020-03-20&anchor=le')
    expect(teleport.rows[0].date).toBe('2020-03-20')
    expect(teleport.next_date).toBe('2020-03-23')
    const year = get('/api/breadth-monitor?days=5&end=2015-01-01&anchor=ge')
    expect(year.rows[0].date).toBe('2015-01-02')
  })

  it('on a weekend there is no live session and the history ends Friday', () => {
    const live = get('/api/breadth-monitor/live', WEEKEND_NOW)
    expect(live.superseded).toBe(true)
    expect(get('/api/breadth-monitor/dates', WEEKEND_NOW).max).toBe('2026-11-27')
    expect(demoClock(WEEKEND_NOW).liveActive).toBe(false)
    expect(nyNow(LIVE_NOW)).toEqual({ date: '2026-11-30', minute: 14 * 60 + 5 })
  })

  it('score components, session path, analogues and event studies have the server shapes', () => {
    const sc = get('/api/breadth-monitor/score-components/2026-11-27?days=90')
    expect(sc.ok).toBe(true)
    expect(sc.components).toHaveLength(9)
    expect(sc.prev.date).toBe('2026-11-25')
    expect(get('/api/breadth-monitor/score-components/2026-11-30').provisional).toBe(true)

    const sp = get('/api/breadth-monitor/session-path/2026-11-27')
    expect(sp.ok).toBe(true)
    expect(Object.keys(sp.path).sort()).toEqual([...PANEL_METRICS].sort())
    expect(sp.path.pct_above_50sma).toHaveLength(60)

    // The Today panels ask for a point a minute: a whole session is 391 samples (9:30..16:00).
    const fine = get('/api/breadth-monitor/session-path/2026-11-27?limit=400')
    expect(fine.path.adv_decline).toHaveLength(391)
    const steps = fine.path.adv_decline.slice(1).map((p, i) => p[0] - fine.path.adv_decline[i][0])
    expect(new Set(steps)).toEqual(new Set([60]))
    expect(fine.open.adv_decline).toBe(fine.path.adv_decline[0][1])
    expect(handleDemoRequest('/api/breadth-monitor/session-path/2026-11-27?limit=401', {}, LIVE_NOW).status).toBe(422)

    // The live session is served too, up to now (14:05 → 9:30..14:05 = 276 minutes).
    const today = get('/api/breadth-monitor/session-path/2026-11-30?limit=400')
    expect(today.ok).toBe(true)
    expect(today.path.pct_above_50sma).toHaveLength(276)

    // Every panel metric has a sensible path: counts whole, prices and ratios positive, % in 0..100.
    for (const k of PANEL_METRICS) {
      const vals = fine.path[k].map(p => p[1])
      expect(vals.length, k).toBe(391)
      if (/^(advancing|declining|up_|down_|new_|near_|stage)/.test(k) && k !== 'up_vol_ratio') {
        expect(vals.every(Number.isInteger), k).toBe(true)
      }
      if (k.startsWith('pct_')) expect(vals.every(v => v >= 0 && v <= 100), k).toBe(true)
      if (k === 'spy_close' || k === 'qqq_close' || k === 'up_vol_ratio') expect(vals.every(v => v > 0), k).toBe(true)
    }
    const spy = fine.path.spy_close.map(p => p[1])
    expect(Math.max(...spy) / Math.min(...spy)).toBeLessThan(1.05)

    // Per universe: its own published metrics, its own levels, and its prior close.
    const nq = get('/api/breadth-monitor/session-path/2026-11-27?limit=400&universe=nasdaq')
    expect(nq.ok).toBe(true)
    expect(nq.universe).toBe('nasdaq')
    expect(Object.keys(nq.path).sort()).toEqual([...UNIVERSE_PANEL_METRICS].sort())
    expect(nq.path.breadth_score).toBeUndefined()
    expect(nq.path.advancing.at(-1)[1]).not.toBe(fine.path.advancing.at(-1)[1])
    expect(Object.keys(nq.prior)).toContain('pct_above_50sma')
    const nqLive = get('/api/breadth-monitor/session-path/2026-11-30?limit=400&universe=nyse')
    expect(nqLive.path.adv_decline).toHaveLength(276)
    expect(handleDemoRequest('/api/breadth-monitor/session-path/2026-11-27?universe=mars', {}, LIVE_NOW).status).toBe(400)

    const an = get('/api/breadth-monitor/analogues?top_n=10&date=live')
    expect(an.reference_kind).toBe('live')
    expect(an.closest).toHaveLength(20)
    expect(an.analogues).toHaveLength(10)
    for (const h of HORIZONS) {
      expect(an.summary.horizons[h.key].n).toBeGreaterThan(0)
      expect(an.base_rate[h.key].share_higher).toBeGreaterThan(0)
      expect(an.base_rate[h.key].share_higher).toBeLessThan(1)
    }
    expect(an.features_used.length).toBeGreaterThan(10)

    const ev = get('/api/breadth-monitor/event-studies')
    expect(ev.events).toHaveLength(10)
    expect(ev.events.filter(e => e.occurrences > 0).length).toBeGreaterThanOrEqual(8)
  })

  it('COT: symbols, legacy rows that net to zero, and both finer reports', () => {
    const syms = get('/api/cot/symbols')
    expect(Object.keys(syms.groups)).toContain('MOST WATCHED')
    const rows = get('/api/cot/ES?weeks=520')
    expect(rows).toHaveLength(520)
    for (const r of rows) expect(r.large_spec_net + r.commercial_net + r.small_spec_net).toBe(0)
    const tff = get('/api/cot/ES/breakdown?weeks=520')
    expect(tff.report).toBe('tff')
    expect(tff.rows.at(-1).classes.leveraged_funds.long).toBeGreaterThan(0)
    const dis = get('/api/cot/GC/breakdown?weeks=520')
    expect(dis.report).toBe('disaggregated')
    const nets = Object.values(dis.rows.at(-1).classes).reduce((s, c) => s + c.long - c.short, 0)
    expect(nets).toBe(0)
  })

  it('positioning overview: gauges in 0-100 and some COT extremes', () => {
    const o = get('/api/positioning/overview')
    expect(o.gauges).toHaveLength(8)
    for (const g of o.gauges) {
      expect(g.position).toBeGreaterThanOrEqual(0)
      expect(g.position).toBeLessThanOrEqual(100)
    }
    expect(o.cot_extremes.length).toBeGreaterThan(0)
  })

  it('weekly proxy bars and SPY daily bars', () => {
    const w = get('/api/bars/GLD?tf=W&bars=600')
    expect(w.bars).toHaveLength(600)
    expect(new Date(`${w.bars[0].t}T00:00:00Z`).getUTCDay()).toBe(5)
    const d = get('/api/bars/SPY?tf=D&bars=300')
    expect(d.bars.length).toBe(300)
  })

  it('leaves everything else to the network', () => {
    expect(handleDemoRequest('/api/auth/me')).toBeNull()
    expect(handleDemoRequest('/api/bars/SPY?tf=5&bars=300')).toBeNull()
    expect(handleDemoRequest('/api/bars/SPY?tf=D&bars=300&warm=1')).toBeNull()
    expect(handleDemoRequest('/api/breadth-monitor/push', { method: 'POST' })).toBeNull()
  })

  it('?demo=0 turns it off for the tab and ?demo=1 back on', () => {
    const store = new Map()
    const session = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) }
    expect(demoWanted({ search: '' }, session)).toBe(true)
    expect(demoWanted({ search: '?demo=0' }, session)).toBe(false)
    expect(demoWanted({ search: '' }, session)).toBe(false)
    expect(demoWanted({ search: '?demo=1' }, session)).toBe(true)
  })
})

describe('demo · a mixed day (owner 2026-12-02: some measures down, some up)', () => {
  it('moves the chosen measures below their prior close, a pair by its net, and leaves the rest', async () => {
    const { mixedDay, MIXED_DOWN_SINGLE, MIXED_DOWN_PAIRS } = await import('./handlers')
    const prev = { pct_above_5sma: 20, pct_above_10sma: 30, pct_above_20ema: 15, breadth_score: 33, near_52w_high: 40,
      up_from_open: 300, down_from_open: 1500, new_52w_highs: 30, new_52w_lows: 6, up_on_volume: 200, down_on_volume: 600,
      new_20d_highs: 80, new_20d_lows: 40, pct_above_50sma: 30 }
    const cur = { pct_above_5sma: 40, pct_above_10sma: 45, pct_above_20ema: 19, breadth_score: 41, near_52w_high: 52,
      up_from_open: 1450, down_from_open: 650, new_52w_highs: 33, new_52w_lows: 7, up_on_volume: 710, down_on_volume: 275,
      new_20d_highs: 120, new_20d_lows: 20, pct_above_50sma: 36 }
    const out = mixedDay(prev, cur)
    for (const k of MIXED_DOWN_SINGLE) expect(out[k], k).toBeLessThan(prev[k])
    for (const [u, d] of MIXED_DOWN_PAIRS) {
      expect(out[u] - out[d], u).toBeLessThan(prev[u] - prev[d])
      expect(out[u]).toBeGreaterThanOrEqual(0)
      expect(out[d]).toBeGreaterThanOrEqual(0)
    }
    expect(out.pct_above_50sma).toBe(36)       // the rest keep the rally
    expect(cur.pct_above_5sma).toBe(40)        // the input row is untouched
  })
})
