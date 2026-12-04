/**
 * The Today tab's intraday panels — the pure pieces: catalog + persistence, the session axis, the
 * prior close, the day range / change readout, the y-scale, and where the value tags go.
 */
import { describe, it, expect } from 'vitest'
import {
  PANEL_CATALOG, PANEL_BY_ID, DEFAULT_PANELS, MAX_PANELS, PANELS_STORAGE_KEY, LEGACY_PANELS_KEY, LEGACY_PANELS_KEY_V3,
  GROUPS, metricInUniverse, feedUniverse, fmtAxis, axisTicks, sessionProgress, etClock, ringArc, pairNet,
  SWATCHES, DEFAULT_OPTS, sanitizePanels, loadPanels, savePanels, panelOpts, panelColor, isDefaultLayout,
  seriesQuantum, coarseness, smoothForDisplay, monotonePath, sessionOpenEpoch, clipToSession, hourTicks, clockLabel,
  dayRange, priorCloseOf, seriesStats, niceTicks, yDomain, indexAt, tagSide, spreadTags,
  fmtPanel, fmtChange, changeTone, SESSION_SECONDS, netPath,
} from './intradayPanels'

const memStore = () => {
  const m = new Map()
  return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), _m: m }
}
const ids = list => list.map(p => p.id)

describe('catalog and persistence', () => {
  it('defaults to six panels, 3 rows × 2 — the owner\'s pick', () => {
    expect(DEFAULT_PANELS).toEqual([
      'pct_above_50sma', 'pct_above_20ema', 'adv_dec', 'breadth_score', 'up_down_4pct', 'highs_lows',
    ])
    for (const id of DEFAULT_PANELS) expect(PANEL_BY_ID[id]).toBeTruthy()
  })

  it('paired metrics are one two-line panel, up and down toned', () => {
    expect(PANEL_BY_ID.up_down_4pct.series.map(s => [s.key, s.tone]))
      .toEqual([['up_4pct_today', 'up'], ['down_4pct_today', 'down']])
    expect(PANEL_BY_ID.highs_lows.series.map(s => s.key)).toEqual(['new_52w_highs', 'new_52w_lows'])
    // (owner 2026-12-02) Net advancers merged into this card: its net IS advancing − declining
    expect(PANEL_BY_ID.adv_dec.series.map(s => [s.key, s.tone])).toEqual([['advancing', 'up'], ['declining', 'down']])
    expect(PANEL_BY_ID.adv_decline).toBeUndefined()
  })

  it('every catalog metric is one the session-path route serves (breadth_intraday.PANEL_METRICS)', () => {
    const served = new Set([
      'breadth_score', 'pct_above_50sma', 'pct_above_20ema', 'adv_decline', 'up_4pct_today',
      'down_4pct_today', 'new_52w_highs', 'new_52w_lows',
      'pct_above_10sma', 'pct_above_20sma', 'pct_above_40sma', 'pct_above_200sma',
      'pct_above_5sma', 'pct_above_100sma', 'pct_above_150sma',
      'advancing', 'declining', 'up_from_open', 'down_from_open', 'up_on_volume', 'down_on_volume',
      'up_vol_ratio', 'mcclellan_osc', 'up_20pct_5d', 'down_20pct_5d', 'new_20d_highs', 'new_20d_lows',
      'near_52w_high', 'new_ath', 'stage2_count', 'stage4_count', 'spy_close', 'qqq_close',
    ])
    for (const p of PANEL_CATALOG) for (const s of p.series) expect(served.has(s.key), s.key).toBe(true)
    for (const p of PANEL_CATALOG) expect(GROUPS).toContain(p.group)
    expect(new Set(PANEL_CATALOG.map(p => p.id)).size).toBe(PANEL_CATALOG.length)
  })

  it('universe support: the US / NYSE / Nasdaq live rows do not publish Health, the EMA, McClellan, ATHs, open / volume splits', () => {
    // breadth_live_universes._published_metrics ∩ the catalog (2026-12-01)
    const universe = new Set([
      'pct_above_5sma', 'pct_above_10sma', 'pct_above_20sma', 'pct_above_40sma', 'pct_above_50sma',
      'pct_above_100sma', 'pct_above_150sma', 'pct_above_200sma', 'advancing', 'declining', 'adv_decline',
      'up_4pct_today', 'down_4pct_today', 'up_20pct_5d', 'down_20pct_5d', 'new_52w_highs', 'new_52w_lows',
      'new_20d_highs', 'new_20d_lows', 'near_52w_high', 'stage2_count', 'stage4_count',
    ])
    for (const p of PANEL_CATALOG) {
      const published = p.series.every(s => universe.has(s.key))
      expect(metricInUniverse(p, 'nasdaq'), p.id).toBe(published || !!p.market)
      expect(metricInUniverse(p, 'uct'), p.id).toBe(true)
    }
    // SPY / QQQ are market-wide: drawn from UCT's feed whatever the panel says
    expect(feedUniverse({ id: 'spy_close', universe: 'nyse' })).toBe('uct')
    expect(feedUniverse({ id: 'adv_dec', universe: 'nyse' })).toBe('nyse')
    expect(feedUniverse({ id: 'adv_dec' })).toBe('uct')
  })

  it('formats the new kinds', () => {
    expect(fmtPanel('osc', -12.34)).toBe('−12.3')
    expect(fmtPanel('ratio', 1.234)).toBe('1.23')
    expect(fmtPanel('price', 684.2)).toBe('684.20')
    expect(fmtChange('price', -1.5)).toBe('−1.50')
    expect(fmtAxis('price', 684.5)).toBe('684.5')
    expect(fmtAxis('osc', -20)).toBe('−20')
  })

  it('a stored list is sanitized: unknown ids dropped, capped, never empty', () => {
    expect(ids(sanitizePanels(null))).toEqual([...DEFAULT_PANELS])
    expect(ids(sanitizePanels(['nope', 42]))).toEqual([...DEFAULT_PANELS])
    expect(sanitizePanels(['adv_decline', 'nope', { id: 'highs_lows' }])).toEqual([{ id: 'adv_dec' }, { id: 'highs_lows' }])
    // a saved "Net advancers" (retired 2026-12-02) becomes the merged card, keeping its universe, title and settings
    expect(sanitizePanels([{ id: 'adv_decline', universe: 'nyse', title: 'Breadth', opts: { grid: false }, colors: { adv_decline: '#3f7fe0' } }]))
      .toEqual([{ id: 'adv_dec', universe: 'nyse', title: 'Breadth', opts: { grid: false } }])
    expect(isDefaultLayout(sanitizePanels(['pct_above_50sma', 'pct_above_20ema', 'adv_decline', 'breadth_score', 'up_down_4pct', 'highs_lows']))).toBe(true)
    expect(sanitizePanels(Array(20).fill('breadth_score'))).toHaveLength(MAX_PANELS)
  })

  it('per-panel settings: swatch colors only, booleans only, defaults dropped, a short title', () => {
    const [p] = sanitizePanels([{
      id: 'up_down_4pct', title: '  Thrust watch  ',
      colors: { up_4pct_today: SWATCHES[2], down_4pct_today: 'url(javascript:x)', other: SWATCHES[0] },
      opts: { smooth: false, area: true, tag: 'no', bogus: true },
    }])
    expect(p).toEqual({ id: 'up_down_4pct', title: 'Thrust watch', colors: { up_4pct_today: SWATCHES[2] }, opts: { smooth: false } })
    expect(panelOpts(p)).toEqual({ ...DEFAULT_OPTS, smooth: false })
    const def = PANEL_BY_ID.up_down_4pct
    expect(panelColor(p, def.series[0], 0)).toBe(SWATCHES[2])
    expect(panelColor(p, def.series[1], 1)).toBe('var(--br-down)')
    expect(sanitizePanels([{ id: 'breadth_score', title: 'x'.repeat(90) }])[0].title).toHaveLength(40)
  })

  it('the default layout is the six defaults with nothing customized', () => {
    expect(isDefaultLayout(DEFAULT_PANELS.map(id => ({ id })))).toBe(true)
    expect(isDefaultLayout(DEFAULT_PANELS.map((id, i) => (i ? { id } : { id, opts: { grid: false } })))).toBe(false)
    expect(isDefaultLayout(DEFAULT_PANELS.slice(1).map(id => ({ id })))).toBe(false)
  })

  it('round-trips through storage under the v4 key, and survives garbage', () => {
    const st = memStore()
    savePanels([{ id: 'highs_lows', opts: { hilo: true } }, { id: 'adv_dec' }], st)
    expect(JSON.parse(st._m.get(PANELS_STORAGE_KEY))).toEqual([{ id: 'highs_lows', opts: { hilo: true } }, { id: 'adv_dec' }])
    expect(loadPanels(st)).toEqual([{ id: 'highs_lows', opts: { hilo: true } }, { id: 'adv_dec' }])
    st.setItem(PANELS_STORAGE_KEY, '{not json')
    expect(ids(loadPanels(st))).toEqual([...DEFAULT_PANELS])
  })

  it('a panel keeps a universe only where its metric is published there', () => {
    expect(sanitizePanels([{ id: 'adv_dec', universe: 'nasdaq' }])).toEqual([{ id: 'adv_dec', universe: 'nasdaq' }])
    expect(sanitizePanels([{ id: 'breadth_score', universe: 'nasdaq' }])).toEqual([{ id: 'breadth_score' }])
    expect(sanitizePanels([{ id: 'adv_dec', universe: 'uct' }])).toEqual([{ id: 'adv_dec' }])
    expect(sanitizePanels([{ id: 'adv_dec', universe: 'mars' }])).toEqual([{ id: 'adv_dec' }])
    expect(sanitizePanels([{ id: 'spy_close', universe: 'us' }])).toEqual([{ id: 'spy_close' }])
    expect(isDefaultLayout(DEFAULT_PANELS.map((id, i) => (i === 2 ? { id, universe: 'nyse' } : { id })))).toBe(false)
  })

  it('a v3 list migrates once to v4 and the old keys go', () => {
    const st = memStore()
    st.setItem(LEGACY_PANELS_KEY_V3, JSON.stringify([{ id: 'adv_dec', opts: { grid: false } }]))
    expect(loadPanels(st)).toEqual([{ id: 'adv_dec', opts: { grid: false } }])
    expect(st._m.has(LEGACY_PANELS_KEY_V3)).toBe(false)
    expect(PANELS_STORAGE_KEY).toBe('uct.breadth.today.panels.v4')
  })

  it('a v2 list of ids migrates once to v4 and the old key goes', () => {
    const st = memStore()
    st.setItem(LEGACY_PANELS_KEY, JSON.stringify(['adv_decline', 'breadth_score']))
    expect(loadPanels(st)).toEqual([{ id: 'adv_dec' }, { id: 'breadth_score' }])
    expect(st._m.has(LEGACY_PANELS_KEY)).toBe(false)
    expect(JSON.parse(st._m.get(PANELS_STORAGE_KEY))).toEqual([{ id: 'adv_dec' }, { id: 'breadth_score' }])
  })
})

describe('the session axis', () => {
  it('9:30 ET in both EST and EDT', () => {
    expect(sessionOpenEpoch('2026-12-01')).toBe(Date.UTC(2026, 11, 1, 14, 30) / 1000)  // EST
    expect(sessionOpenEpoch('2026-07-01')).toBe(Date.UTC(2026, 6, 1, 13, 30) / 1000)   // EDT
    expect(sessionOpenEpoch('bad')).toBeNull()
  })

  it('drops pre-open samples and folds after-close ones into one 4:00 point', () => {
    const o = sessionOpenEpoch('2026-12-01')
    const pts = [[o - 60, 1], [o, 2], [o + 60, 3], [o + SESSION_SECONDS + 60, 9], [o + SESSION_SECONDS + 120, 10]]
    expect(clipToSession(pts, o)).toEqual([[o, 2], [o + 60, 3], [o + SESSION_SECONDS, 10]])
    expect(clipToSession([[o, null], [o + 60, 'x']], o)).toEqual([])
  })

  it('hour ticks 10a … 3p and an ET clock for the cursor', () => {
    const o = sessionOpenEpoch('2026-12-01')
    expect(hourTicks(o).map(h => h.label)).toEqual(['10a', '11a', '12p', '1p', '2p', '3p'])
    expect(hourTicks(o)[0].t).toBe(o + 30 * 60)
    expect(clockLabel(o + 72 * 60)).toBe('10:42')
    expect(clockLabel(o + 270 * 60)).toBe('2:00')
  })
})

describe('the readout', () => {
  const rows = [
    { date: '2026-12-01', _live: true, pct_above_50sma: 99 },
    { date: '2026-11-30', pct_above_50sma: 39.1, adv_decline: null },
    { date: '2026-11-27', pct_above_50sma: 35 },
  ]

  it('prior close = the newest STORED row before the session (never the live row)', () => {
    expect(priorCloseOf(rows, '2026-12-01', 'pct_above_50sma')).toBe(39.1)
    expect(priorCloseOf(rows, '2026-11-30', 'pct_above_50sma')).toBe(35)
    expect(priorCloseOf(rows, '2026-12-01', 'adv_decline')).toBeNull()
    expect(priorCloseOf(rows, '2026-11-27', 'pct_above_50sma')).toBeNull()
  })

  it('day range, now, and the change from the prior close — or from the open without one', () => {
    const pts = [[1, 40], [2, 38.1], [3, 42.7], [4, 41]]
    expect(dayRange(pts)).toEqual({ lo: 38.1, hi: 42.7, loT: 2, hiT: 3 })
    const s = seriesStats(pts, 39.1)
    expect(s.now).toBe(41)
    expect(s.baseIsPrior).toBe(true)
    expect(s.change).toBeCloseTo(1.9)
    expect(seriesStats(pts, null)).toMatchObject({ base: 40, baseIsPrior: false, change: 1 })
    expect(seriesStats([], 1)).toBeNull()
  })

  it('formats per kind', () => {
    expect(fmtPanel('pct', 41.04)).toBe('41.0%')
    expect(fmtPanel('net', 1222)).toBe('+1,222')
    expect(fmtPanel('net', -716)).toBe('−716')
    expect(fmtPanel('count', 120)).toBe('120')
    expect(fmtPanel('pct', null)).toBe('—')
    expect(fmtChange('pct', 1.94)).toBe('+1.9')
    expect(fmtChange('net', -35.2)).toBe('−35')
  })

  it('a rise in a bearish series reads as a loss', () => {
    expect(changeTone(5, 'down')).toBe('loss')
    expect(changeTone(5, 'up')).toBe('gain')
    expect(changeTone(-5)).toBe('loss')
    expect(changeTone(0)).toBeNull()
  })
})

describe('scale, cursor and tags', () => {
  it('the y-domain covers the values, the prior close and (with a zero line) zero', () => {
    const d = yDomain([100, 200], { zero: true })
    expect(d.lo).toBeLessThan(0)
    expect(d.hi).toBeGreaterThan(200)
    // A day spent far from zero is not squashed against it.
    const far = yDomain([-1400, -1300], { zero: true })
    expect(far.hi).toBeLessThan(-1200)
    const flat = yDomain([5, 5])
    expect(flat.hi).toBeGreaterThan(flat.lo)
  })

  it('nice ticks land on round steps inside the range', () => {
    expect(niceTicks(38, 43, 4)).toEqual([38, 40, 42])
    expect(niceTicks(38, 43, 6)).toEqual([38, 39, 40, 41, 42, 43])
    expect(niceTicks(-716, 1222, 4)).toEqual([-500, 0, 500, 1000])
  })

  it('the shared cursor finds the sample at or before the moment, nothing well past the last', () => {
    const pts = [[100, 1], [160, 2], [220, 3]]
    expect(indexAt(pts, 159)).toBe(0)
    expect(indexAt(pts, 160)).toBe(1)
    expect(indexAt(pts, 250)).toBe(2)
    expect(indexAt(pts, 400)).toBeNull()
    expect(indexAt(pts, 10)).toBeNull()
  })

  it('a tag sits right of the dot when it fits, left of it at the right edge', () => {
    expect(tagSide(300, 40, 800)).toBe('right')
    expect(tagSide(780, 40, 800)).toBe('left')
  })

  it('tags at the same height are pushed apart, in order, inside the plot', () => {
    expect(spreadTags([50, 52], 18, 0, 200)).toEqual([50, 68])
    expect(spreadTags([52, 50], 18, 0, 200)).toEqual([68, 50])
    const [a, b] = spreadTags([195, 196], 18, 0, 200)
    expect(b).toBeLessThanOrEqual(200)
    expect(b - a).toBeGreaterThanOrEqual(18)
    expect(spreadTags([10, 150], 18, 0, 200)).toEqual([10, 150])
  })
})

describe('display smoothing', () => {
  const at = vals => vals.map((v, i) => [1000 + i * 60, v])
  // A quantized percent: 0.1 steps over a day range of under a point, long flat runs, flickers.
  const health = at([33.5, 33.5, 33.4, 33.4, 33.4, 33.3, 33.4, 33.4, 33.4, 33.3, 33.3, 33.3, 33.2, 33.2,
    33.3, 33.2, 33.2, 33.1, 33.1, 33.1, 33.0, 33.0, 33.0, 33.0, 33.1, 33.2, 33.3, 33.4, 33.5, 33.6])
  // A fine series: net advancers moving by tens and hundreds.
  const net = at([-120, -80, -45, -60, 10, 85, 140, 95, 60, 130, 210, 260, 190, 240, 310, 280, 350, 300])

  it('reads a quantized series as coarse and a fine one as fine', () => {
    expect(seriesQuantum(health)).toBeCloseTo(0.1)
    expect(coarseness(health)).toBeGreaterThan(0.5)
    expect(coarseness(net)).toBe(0)
    // a full session of a 0.1-step percent: ~15 levels in 390 minutes reads fully coarse
    const day = Array.from({ length: 390 }, (_, i) => [i * 60, 30 + Math.round(Math.sin(i / 40) * 7) / 10])
    expect(coarseness(day)).toBe(1)
    expect(coarseness(at([5, 5, 5, 5]))).toBe(0)
  })

  it('a fine series passes through untouched', () => {
    expect(smoothForDisplay(net)).toBe(net)
  })

  it('a coarse series: first and last are the real values, nothing leaves the day range, no flat runs remain', () => {
    const s = smoothForDisplay(health)
    expect(s[0]).toEqual(health[0])
    expect(s[s.length - 1]).toEqual(health[health.length - 1])
    expect(s.length).toBeLessThan(health.length)
    for (const [, v] of s) { expect(v).toBeGreaterThanOrEqual(33.0); expect(v).toBeLessThanOrEqual(33.6) }
    for (let i = 1; i < s.length; i++) expect(s[i][0]).toBeGreaterThan(s[i - 1][0])
    // no two consecutive interior points at the same level (the staircase is gone)
    let flats = 0
    for (let i = 2; i < s.length - 1; i++) if (Math.abs(s[i][1] - s[i - 1][1]) < 1e-9) flats++
    expect(flats).toBe(0)
  })

  it('a single-sample flicker does not survive: a flat run then a step up draws as a rise only', () => {
    const flick = at([10, 10, 10, 10, 11, 10, 10, 10, 10, 12, 12, 12, 12])
    const s = smoothForDisplay(flick)
    for (let i = 1; i < s.length; i++) expect(s[i][1]).toBeGreaterThanOrEqual(s[i - 1][1] - 1e-9)
    expect(s[s.length - 1][1]).toBe(12)
  })

  it('the curve is monotone: it never overshoots the points it passes through', () => {
    const pts = [[0, 100], [10, 50], [20, 50], [30, 0], [40, 80]]
    const d = monotonePath(pts)
    expect(d.startsWith('M0.0,100.0C')).toBe(true)
    const nums = d.replace(/[MC]/g, ' ').trim().split(/[ ,]+/).map(Number)
    const ys = nums.filter((_, i) => i % 2 === 1)
    for (const y of ys) { expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(100) }
    expect(d.endsWith('40.0,80.0')).toBe(true)
    expect(monotonePath([[0, 1], [5, 2]])).toBe('M0.0,1.0L5.0,2.0')
  })
})

describe('calm cards (direction A)', () => {
  it('a stored line color is any plain hex (the chart ColorPanel), never an expression', () => {
    const [p] = sanitizePanels([{ id: 'highs_lows', colors: { new_52w_highs: '#3F7FE0' } }])
    expect(p.colors).toEqual({ new_52w_highs: '#3f7fe0' })
    expect(sanitizePanels([{ id: 'highs_lows', colors: { new_52w_highs: '#3f7fe080' } }])[0].colors).toEqual({ new_52w_highs: '#3f7fe080' })
    expect(sanitizePanels([{ id: 'highs_lows', colors: { new_52w_highs: 'red; background:url(x)' } }])[0].colors).toBeUndefined()
  })

  it('y-axis labels on, no value tag, a paired card netted by default; a stored explicit choice still wins', () => {
    // (owner 2026-12-01) the prior-close line was the only scale reference: the y-axis is on
    expect(DEFAULT_OPTS.yaxis).toBe(true)
    expect(DEFAULT_OPTS.tag).toBe(false)
    expect(DEFAULT_OPTS.both).toBe(false)
    expect(panelOpts({ id: 'adv_dec', opts: { yaxis: false } }).yaxis).toBe(false)
    expect(sanitizePanels([{ id: 'adv_dec', opts: { yaxis: false, tag: true } }])[0].opts).toEqual({ yaxis: false, tag: true })
    expect(sanitizePanels([{ id: 'highs_lows', opts: { both: true } }])[0].opts).toEqual({ both: true })
  })

  it('a paired card net path: up − down at each up sample, the down side carried to that time', () => {
    expect(netPath([[1, 10], [2, 12], [3, 15]], [[1, 4], [3, 9]])).toEqual([[1, 6], [2, 8], [3, 6]])
    expect(netPath([[1, 10]], [[2, 3]])).toEqual([])
    expect(netPath([], [[1, 1]])).toEqual([])
  })

  it('the time axis: 9:30 · 11:00 · 12:30 · 2:00 · 4:00 at their true times', () => {
    const o = sessionOpenEpoch('2026-12-01')
    expect(axisTicks(o).map(t => t.label)).toEqual(['9:30', '11:00', '12:30', '2:00', '4:00'])
    expect(axisTicks(o).map(t => (t.t - o) / 60)).toEqual([0, 90, 180, 270, 390])
    expect(axisTicks(null)).toEqual([])
  })

  it('the session tile: time left while open, "Opens 9:30" on a weekday morning, else closed', () => {
    expect(sessionProgress(12 * 60 + 45, { open: true })).toEqual({ state: 'live', pct: 0.5, label: '3h 15m to close' })
    expect(sessionProgress(15 * 60 + 5, { open: true }).label).toBe('55m to close')
    expect(sessionProgress(16 * 60, { open: true }).label).toBe('Closing')
    expect(sessionProgress(8 * 60, { open: false, weekday: true })).toMatchObject({ state: 'pre', pct: 0, label: 'Opens 9:30' })
    expect(sessionProgress(17 * 60, { open: false, weekday: true })).toMatchObject({ state: 'closed', label: 'Closed' })
    expect(sessionProgress(8 * 60, { open: false, weekday: false })).toMatchObject({ state: 'closed' })
    expect(sessionProgress(17 * 60, { open: true }).pct).toBe(1)
  })

  it('the ET clock reads minutes and the weekday in New York', () => {
    expect(etClock(Date.UTC(2026, 11, 1, 19, 5))).toEqual({ minutes: 14 * 60 + 5, weekday: true })   // Tue 2:05 PM EST
    expect(etClock(Date.UTC(2026, 10, 28, 17, 0)).weekday).toBe(false)                                 // Saturday
  })

  it('the Health ring: the arc is the value\'s share of the circle, clamped', () => {
    const r = ringArc(34, 23)
    expect(r.dash + r.gap).toBeCloseTo(2 * Math.PI * 23)
    expect(r.dash / r.c).toBeCloseTo(0.34)
    expect(ringArc(140, 23).gap).toBeCloseTo(0)
    expect(ringArc(null, 23).dash).toBe(0)
  })

  it('a paired card\'s net: the good side minus the other, toned by which leads', () => {
    expect(pairNet('count', 18, 61)).toEqual({ net: -43, tone: 'loss', label: '−43' })
    expect(pairNet('count', 35, 12)).toEqual({ net: 23, tone: 'gain', label: '+23' })
    expect(pairNet('count', 5, 5)).toMatchObject({ tone: null, label: '0' })
    expect(pairNet('count', null, 5)).toBeNull()
  })
})

describe('a card\'s own up / down colors (owner 2026-12-02)', () => {
  it('are kept as plain colors beside the line colors and become the card\'s --br-up / --br-down', async () => {
    const { UP_KEY, DOWN_KEY, toneVars } = await import('./intradayPanels')
    const [p] = sanitizePanels([{ id: 'adv_dec', colors: { [UP_KEY]: '#3F7FE0', [DOWN_KEY]: 'url(x)', advancing: '#aabbcc' } }])
    expect(p.colors).toEqual({ advancing: '#aabbcc', [UP_KEY]: '#3f7fe0' })
    expect(toneVars(p)).toEqual({ '--br-up': '#3f7fe0' })
    expect(toneVars({ id: 'adv_dec' })).toEqual({})
  })
})

describe('lightSmooth (owner 2026-12-02: the net cards no longer jagged beside the smooth percentages)', () => {
  it('rounds a fine, jagged series, keeps its ends real, and leaves a coarse one alone', async () => {
    const { lightSmooth, coarseness: coarse } = await import('./intradayPanels')
    const fine = Array.from({ length: 60 }, (_, i) => [i * 60, i * 10 + (i % 2 ? 37 : -41)])   // a new value every minute
    expect(coarse(fine)).toBeLessThan(0.05)
    const s = lightSmooth(fine)
    expect(s[0]).toEqual(fine[0])
    expect(s.at(-1)).toEqual(fine.at(-1))
    const wiggle = pts => pts.slice(1).reduce((t, p, i) => t + Math.abs(p[1] - pts[i][1]), 0)
    expect(wiggle(s)).toBeLessThan(wiggle(fine) * 0.5)
    expect(s.map(p => p[0])).toEqual(fine.map(p => p[0]))
    const steps = Array.from({ length: 60 }, (_, i) => [i * 60, Math.floor(i / 10)])
    expect(lightSmooth(steps)).toBe(steps)
  })
})
