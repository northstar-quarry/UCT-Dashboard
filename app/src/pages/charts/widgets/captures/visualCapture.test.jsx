// The notebook's picture cards: each command freezes finished figures, and the note draws them with no request for data.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { CAPTURE_KINDS, widgetEmbedNode } from '../../../journal-2-0/lib/notebookWidgets'
import { isReconstructable, paramsPlainText } from '../../../../widgets/registry'
import { slashItems } from '../../../journal-2-0/components/notebook/SlashMenu'
import { latchNotebookFlags } from '../../../journal-2-0/lib/offline/notebookFlags'
import VisualEmbed, { clockMarks } from '../../../journal-2-0/components/notebook/VisualEmbed'
import { buildRibbon, buildTide, buildToday, buildWeek, thin, WEEK_NAMES } from './visualCapture'
import { buildCotMap, buildCrowded, buildHistoryMap, buildIndexTiles, buildSimilar } from './visualStudies'
import { packDot, unpackDots } from './visualDots'
import { sessionOpenEpoch } from '../../../breadth/today/intradayPanels'

const OPEN = sessionOpenEpoch('2026-12-22')
const row = (date, over = {}) => ({ date, breadth_score: 82, uct_exposure: 20, pct_above_50sma: 39.1, pct_above_20ema: 47, advancing: 1300, declining: 1200,
  up_4pct_today: 40, down_4pct_today: 100, new_52w_highs: 30, new_52w_lows: 20, vix: 18, ...over })
const ROWS = [row('2026-12-22', { breadth_score: 30 }), row('2026-12-21'), row('2026-12-18')]
const line = (a, b) => [0, 1, 2, 3].map((i) => [OPEN + i * 3600, a + ((b - a) * i) / 3])
const PATH = { pct_above_50sma: line(39, 38.4), up_4pct_today: line(10, 46), down_4pct_today: line(20, 234), advancing: line(1000, 1229), declining: line(900, 1361) }
const TIDE = { session: '2026-12-23', totals: { net_call_premium: -17300000, net_put_premium: 179200000, net_premium: -196500000 },
  minutes: ['07:30', '09:29', '09:30', '09:31', '10:44'].map((t, i) => ({ t, cum_net_call_premium: -i * 1e6, cum_net_put_premium: i * 4e7 })) }
const CAL = { days: { '2026-12-21': { bmo: [], amc: [], tbd: [], econ: [], fed: [] },
  '2026-12-22': { bmo: [{ sym: 'PAYX', mc_b: 39 }, { sym: 'PAYX' }], amc: [{ sym: 'KBH', mc_b: 2.3 }], tbd: [], fed: [{ time: '9:30 AM', event: 'Fed Cook Speech' }],
    econ: [...Array(6)].map((_, i) => ({ time: '10:00 AM', event: `Minor ${i}` })).concat({ time: '8:30 AM', event: 'GDP', estimate: '4.3%', prior: '2.2%', is_key: true }) } } }
const G = (key, index) => ({ key, label: key, index, prev: index })
const MARKET = (symbol, name, ...v) => ({ symbol, name, date: '2026-12-16', groups: ['commercials', 'large_specs', 'small_specs'].map((k, i) => G(k, v[i])) })
const POINTS = [...Array(160)].map((_, i) => ({ t: new Date(Date.UTC(2023, 11, 1) + i * 7 * 864e5).toISOString().slice(0, 10), v: Math.sin(i) * 20 }))
const OVERVIEW = { window_years: 3, thresholds: { hi: 90, lo: 10 }, cot_markets: [MARKET('ES', 'S&P 500 E-Mini', 34.2, 55, 90.4), MARKET('ZZ', 'New market', 89.6, null, 50)],
  gauges: [{ key: 'naaim', label: 'NAAIM exposure', note: 'Managers', kind: 'percentile', value: 47.1, position: 1.2, percentile: 1.2, lean: 'extreme fear', date: '2026-12-16' },
    { key: 'es_specs', label: 'ES large specs', kind: 'cot_index', symbol: 'ES', value: -46000, position: 55, percentile: 55, lean: 'neutral', date: '2026-12-16' }] }
const COT_ROWS = [...Array(160)].map((_, i) => ({ date: POINTS[i].t, large_spec_net: Math.round(Math.cos(i) * 1e5) }))
const HIST = { dates: [...Array(300)].map((_, i) => new Date(Date.UTC(2008, 0, 2) + i * 864e5).toISOString().slice(0, 10)),
  series: { pct_above_200sma: [...Array(300)].map((_, i) => 50 + 40 * Math.sin(i / 9)), sp500_close: [...Array(300)].map((_, i) => 1400 + i + 60 * Math.sin(i / 14)) } }
const SIMILAR = { reference_date: '2026-12-22', reference_kind: 'close', history_start: '2008-01-02', base_rate: { fwd_20d: { n: 4755, share_higher: 0.655, median: 1.48 } },
  summary: { horizons: { fwd_20d: { n: 2, higher: 1, median: 0.7, worst: -8.8, best: 7.4 } } },
  closest: [{ date: '2018-11-29', forward_returns: { fwd_20d: -8.8 } }, { date: '2011-06-30', forward_returns: { fwd_20d: 7.4 } }, { date: '2026-12-01', forward_returns: { fwd_20d: null } }] }
const SNAP = { etfs: { SPY: { price: '732.61', chg: '+0.53%' }, VIX: { price: '15.85', chg: '-8.70%' } }, futures: { BTC: { price: '46,958.00', chg: '+3.97%', source: 'CoinGecko' } } }
const BARS = [-86400 - 3600, 0, 300, 600, 7 * 3600].map((s, i) => ({ t: OPEN + s, c: 730 + i }))
const API = { '/api/positioning/overview': OVERVIEW, '/api/cot/symbols': { groups: { 'MOST WATCHED': [{ symbol: 'ES' }], INDICES: [{ symbol: 'ES' }] } }, '/api/cot/ES': COT_ROWS,
  '/api/positioning/series': { series: { naaim: { points: POINTS } } }, '/api/breadth-monitor/series': HIST, '/api/breadth-monitor/analogues': SIMILAR,
  '/api/snapshot': SNAP, '/api/bars/SPY': { bars: BARS }, '/api/bars/VIX': { bars: BARS }, '/api/bars/BTCUSD': { bars: BARS },
  '/api/breadth-monitor': { rows: ROWS }, '/api/breadth-monitor/session-path/2026-12-22': { ok: true, date: '2026-12-22', path: PATH },
  '/api/options/market-tide': TIDE, '/api/calendar': CAL }
const asked = []
const real = globalThis.fetch
beforeEach(() => {
  asked.length = 0
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-22T21:30:00Z'))
  globalThis.fetch = vi.fn(async (u) => { const k = String(u).split('?')[0]; asked.push(k); const b = API[k]; return { ok: !!b, status: b ? 200 : 404, json: async () => b, text: async () => '' } })
})
afterEach(() => { cleanup(); vi.useRealTimers(); globalThis.fetch = real })

const KINDS = CAPTURE_KINDS.filter((k) => k.as === 'visual')

describe('the picture cards', () => {
  it.each(KINDS.map((k) => [k.id, k]))('%s inserts a frozen picture that draws without asking for data', async (_, kind) => {
    const res = await kind.capture({})
    expect(res.ok, res.message || res.reason).toBe(true)
    const { attrs } = widgetEmbedNode(kind.as, res.payload)
    expect(attrs.widgetId).toBe('visual')
    expect(attrs.params.title).toBe(kind.title)
    expect(isReconstructable('visual', attrs.params)).toBe(true)
    expect(paramsPlainText('visual', attrs.params)).toContain(kind.title)
    asked.length = 0
    const { container } = render(<VisualEmbed attrs={attrs} height={420} />)
    expect(screen.getByRole('figure').getAttribute('aria-label')).toContain(kind.title)
    expect(container.textContent).not.toContain('could not be drawn')
    expect(container.innerHTML).not.toMatch(/NaN|undefined/)
    expect(asked.filter((u) => !/preferences|workspace/.test(u))).toEqual([])
  })

  it('a dead answer inserts nothing', async () => {
    globalThis.fetch = vi.fn(async () => { throw new Error('down') })
    for (const k of KINDS) expect((await k.capture({})).ok).toBe(false)
  })

  it('the ribbon keeps each session color as the page decided it that day, oldest first', () => {
    const { data, day } = buildRibbon(ROWS, null)
    expect(day).toBe('2026-12-22')
    expect(data.dates).toEqual(['2026-12-18', '2026-12-21', '2026-12-22'])
    expect(data.rows.find((r) => r.label === 'Health')?.tiers).toEqual(['g3', 'g3', 'r2'])
  })

  it('a reading the live row only carries is not colored as today, and its last number is marked', () => {
    const live = { row: row('2026-12-23', { breadth_score: 58, vix: 17.22 }), clock: '1:55 PM', carried: ['vix'] }
    const payload = buildRibbon(ROWS, live)
    const [vix, health] = ['VIX', 'Health'].map((l) => payload.data.rows.find((r) => r.label === l))
    expect([vix.tiers.length, vix.tiers.at(-1), vix.values.at(-1), vix.held]).toEqual([4, '', '—', '17.22'])
    expect(vix.tiers.at(-2)).not.toBe('')
    expect([health.values.at(-1), health.held]).toEqual(['58', undefined])
    const { container } = render(<VisualEmbed attrs={{ params: payload }} height={420} />)
    expect([...container.querySelectorAll('[data-held]')].map((e) => e.textContent)).toEqual(['17.22'])
  })

  it('typing toward the COT heat map offers it, and a market is still a market', () => {
    latchNotebookFlags({ notebook_widgets_w4_enabled: true })
    const first = (q) => slashItems(q, null)[0]?.title
    expect(['cot heat', 'cot heat map', 'cot HE', 'cot ES'].map(first)).toEqual(['COT heat map', 'COT heat map', 'COT positioning — HE', 'COT positioning — ES'])
  })

  it('the COT card colors each index by the page tier of the index itself, never of its rounding', () => {
    const { data } = buildCotMap(OVERVIEW, API['/api/cot/symbols'])
    expect(data.sectors.map((s) => s.name)).toEqual(['Indices', 'Other'])
    expect(data.sectors[0].rows[0]).toEqual(['S&P 500 E-Mini', 'ES', [34, 'd1'], [55, 'mid'], [90, 'u3']])
    expect(data.sectors[1].rows[0].slice(2)).toEqual([[90, 'u2'], null, [50, 'mid']])
    expect(data.note).toBe('1 of 2 markets at or beyond 10 / 90')
  })

  it('crowded shows each reading as the page words it, over its own year', () => {
    const [n, es] = buildCrowded(OVERVIEW, { naaim: { points: POINTS } }, { ES: COT_ROWS }).data.rows
    expect([n.value, n.rank, n.lean, n.tone, n.at]).toEqual(['47.1', '1st percentile', 'Extreme fear', 'loss', 1])
    expect([es.rank, es.tone, es.spark.length]).toEqual(['COT index 55', null, 52])
    expect(buildCrowded(OVERVIEW, {}, {})).toBe(null)
  })

  it('the map keeps every session that has a return after it, and marks the last one', () => {
    for (const d of [[0, 0, 0], [1023, 1023, 15], [512, 7, 9]]) { const [x, y, c] = unpackDots(packDot(...d))[0]; expect([Math.round(x * 1023), Math.round(y * 1023), c]).toEqual(d) }
    const p = buildHistoryMap(HIST)
    expect(p.day).toBe(HIST.dates[299])
    const dots = unpackDots(p.data.dots)
    expect([dots.length, p.data.count, p.data.trail.length]).toEqual([231, 231, 21])   // 49 without a 50-day average, 20 still open
    expect(p.data.trail.flat().every((v) => v > 0 && v < 1)).toBe(true)
  })

  it('the tide axis says the round time, not the minute of the nearest point', () => {
    const minutes = [...Array(200)].map((_, i) => 571 + i * 2).filter((m) => m <= 960).map((m) => ({ t: `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`, cum_net_call_premium: m * 1e4, cum_net_put_premium: -m * 1e4 }))
    const { container } = render(<VisualEmbed attrs={{ params: buildTide({ ...TIDE, minutes }) }} height={420} />)
    const labels = [...container.querySelectorAll('text')].map((e) => e.textContent).filter((x) => /^\d+:\d\d/.test(x))
    expect(labels.length).toBeGreaterThan(1)
    expect(labels.every((x) => /:(00|30)$/.test(x)), labels.join()).toBe(true)
  })

  it('similar days carry only the days with a return, and are not called today when they are not', () => {
    const p = buildSimilar(SIMILAR)
    expect(p.data.head).toBe('1 of the 2 closest days were higher 20 sessions later')
    expect(p.data.dots.map((d) => d[1])).toEqual([-8.8, 7.4])
    expect(p.data.figures.map((f) => f.tone)).toEqual(['gain', 'loss', 'gain', 'gain'])
    expect(buildSimilar({ ...SIMILAR, reference_date: '2026-12-21' }).title).toBe('Most similar days')
  })

  it('an index line is the session its change is measured in, and there is none before the open', () => {
    const at = (iso) => Object.fromEntries(buildIndexTiles(SNAP, { SPY: BARS, VIX: BARS, BTC: BARS }, Date.parse(iso)).data.tiles.map((t) => [t.sym, t]))
    const day = at('2026-12-22T21:30:00Z')
    expect(day.SPY.pts.map((p) => p[1])).toEqual([731, 732, 733])
    expect(day.SPY.base).toBeCloseTo(728.75, 1)
    expect([day.VIX.tone, day.BTC.source, day.BTC.pts.length]).toEqual(['loss', 'CoinGecko', 4])
    expect(at('2026-12-23T13:00:00Z').SPY.pts).toEqual([])
    expect(at('2026-12-27T15:00:00Z').SPY.pts.length).toBe(3)
    expect(at('2027-01-01T13:00:00Z').SPY.pts.length).toBe(3)        // a holiday has no "before the open"
  })

  it('today reads a pair as its net against the prior close, and leaves out a reading with no samples', () => {
    const cards = buildToday(ROWS, '2026-12-22', PATH).data.cards
    const c = cards.find((x) => /4% up/.test(x.label))
    expect([c.value, c.change, c.tone, c.detail]).toEqual(['−188', '−128', 'loss', '46 up 4% · 234 down 4%'])
    expect(cards.some((x) => x.label === 'Health')).toBe(false)
    expect(buildToday(ROWS, '2026-12-22', {})).toBe(null)
  })

  it('the tide starts at the open and says which way each figure leans', () => {
    const p = buildTide(TIDE)
    expect(p.data.pts[0][0]).toBe('09:30')
    expect(p.data.figures.map((f) => f.tone)).toEqual(['loss', 'loss', 'loss'])
    expect(buildTide({ minutes: [] })).toBe(null)
  })

  it('the week lists a company once and keeps the key event when it has to choose', () => {
    const d = buildWeek(CAL).data.days[1]
    expect(d.names.map((n) => n.sym)).toEqual(['PAYX', 'KBH'])
    expect(d.events[0]).toMatchObject({ name: 'GDP', key: true, figures: 'est 4.3% · prior 2.2%' })
    expect(d.events.some((e) => e.name === 'Fed Cook Speech')).toBe(true)
    expect([d.events.length, d.moreEvents, d.moreNames, WEEK_NAMES]).toEqual([5, 3, 0, 6])
  })

  it('a session that is not today is not called today', () => {
    expect(buildToday(ROWS, '2026-12-22', PATH).title).toBe('Breadth today')
    vi.setSystemTime(new Date('2026-12-23T16:00:00Z'))
    expect(buildToday(ROWS, '2026-12-22', PATH).title).toBe('Breadth session')
  })

  it('the tide labels round clock times', () => {
    const t = Array.from({ length: 90 }, (_, i) => `${String(9 + Math.floor((30 + i) / 60)).padStart(2, '0')}:${String((30 + i) % 60).padStart(2, '0')}`)
    expect(clockMarks(t, 6).map((i) => t[i])).toEqual(['09:30', '09:45', '10:00', '10:15', '10:30', '10:45'])
    expect(clockMarks(t, 3).map((i) => t[i])).toEqual(['09:30', '10:00', '10:30'])
  })

  it('thinning keeps the first and last points', () => {
    const t = thin(Array.from({ length: 391 }, (_, i) => i), 160)
    expect([t.length, t[0], t[159]]).toEqual([160, 0, 390])
  })
})
