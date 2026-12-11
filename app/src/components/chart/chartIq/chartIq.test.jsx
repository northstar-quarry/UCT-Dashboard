// Chart IQ v6 client rails: the mark selection (chartIqPlan: budget, yields_to, weekly, log, label rules), the gate, the
// fetch key and admin override, and the panel (one-line strip, six switches, feedback). The overlay's pixel rules are in
// chartIqV6.test.jsx; the price-pane rule in ChartIqOverlay.pricePane.test.jsx.
// The payload is SYNTHETIC (__fixtures__/syntheticV6.json: 60 made-up sessions), built with the engine's own
// contract.mark() and checked by contract.validate(); no market data is committed.
import switchesCss from './ChartIqSwitches.module.css'
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import FIX from './__fixtures__/syntheticV6.json'
import {
  AREAS, defaultAreas, defaultLayers, loadAreas, saveAreas, AREAS_KEY, selectMarks, visibleIds, buildMarks, buildPlan, levelsOnly,
  planLabels, capArea, globalCap, readLine, px, CHART_IQ_TFS, STYLE,
  gapViewMarks, defaultViewBars, shapeGeometry, DEFAULT_VIEW_BARS, VIEW_MAX_BARS, VIEW_PAD_BARS, PROJ_MAX_BARS, EDGE_BARS,
} from './chartIqPlan'
import { chartIqAllowed } from './chartIqGate'
import { chartIqKey, chartIqRetry, getChartIqEngine, CHART_IQ_ENGINE } from '../../../hooks/useChartIq'
import ChartIqPanel, { ChartIqFeedback, errorText, closeLabel, marketHours, KEY } from './ChartIqPanel'

const TIMES = FIX.bars.map((b) => b.t)
const clone = () => JSON.parse(JSON.stringify(FIX))
const ALL = Object.fromEntries(AREAS.map((a) => [a.id, true]))
const only = (...ids) => Object.fromEntries(AREAS.map((a) => [a.id, ids.includes(a.id)]))
const idsOf = (sel) => sel.map((x) => x.m.id)

beforeEach(() => window.localStorage.clear())
afterEach(() => { vi.restoreAllMocks(); window.localStorage.clear() })

describe('the six areas', () => {
  it('are the owner\'s six areas, all six at the default level 3 (owner 12/08: all on; v6.13: a level per area)', () => {
    expect(AREAS.map((a) => a.label)).toEqual(['Support & resistance', 'Trendlines & channels', 'Patterns & setups', 'Candlesticks', 'Cycle', 'Gaps', 'AVWAP & weekly levels', 'Setups & signals'])
    expect(defaultAreas()).toEqual({ sr: 3, trend: 3, pattern: 3, candle: 3, cycle: 3, gap: 3, ref: 3, concepts: 3 })
  })
  it('persist: a saved choice is the next load\'s start; a bad stored value falls back to the defaults', () => {
    saveAreas({ ...defaultAreas(), candle: 5, gap: 0 })
    expect(loadAreas()).toMatchObject({ candle: 5, gap: 0, sr: 3 })
    expect(defaultLayers()).toEqual(loadAreas())
    window.localStorage.clear()
    window.localStorage.setItem(AREAS_KEY, '{not json')
    expect(loadAreas()).toEqual(defaultAreas())
    window.localStorage.setItem(AREAS_KEY, JSON.stringify({ sr: 'yes', bogus: true }))
    expect(loadAreas()).toEqual(defaultAreas())
  })
})

describe('budget (C8), read from the payload', () => {
  it('each area keeps its highest-priority marks up to the payload\'s cap', () => {
    const p = clone()
    p.budget = { ...p.budget, desktop: { ...p.budget.desktop, sr: 2 } }
    const sr = selectMarks(p, only('sr')).map((x) => x.m)
    expect(sr.map((m) => m.priority)).toEqual([80, 75])
    const phone = selectMarks(FIX, only('sr'), { phone: true })
    expect(phone).toHaveLength(FIX.budget.phone.sr)
  })
  it('trend (v7) draws its highest-priority marks up to the cap, at most 2 channels, in the engine order', () => {
    const line = (id, pr) => ({ id, area: 'trend', type: 'line', priority: pr })
    const chan = (id, pr) => ({ id, area: 'trend', type: 'channel', priority: pr })
    expect(capArea('trend', [line('a', 50), chan('c', 90), line('b', 40)], 2).map((m) => m.id)).toEqual(['a', 'c'])
    expect(capArea('trend', [line('a', 50), chan('c', 30), line('b', 40)], 2).map((m) => m.id)).toEqual(['a', 'b'])
    expect(capArea('trend', [chan('c1', 90), chan('c2', 80), chan('c3', 70), line('a', 10)], 4).map((m) => m.id)).toEqual(['c1', 'c2', 'a'])
  })
  it('the global cap holds with all six areas on and drops the OLDEST candle first', () => {
    const sel = selectMarks(FIX, ALL)
    expect(sel.length).toBeLessThanOrEqual(FIX.budget.desktop.global)
    const ids = idsOf(sel)
    expect(ids).not.toContain('candle:2026-09-17')            // Hammer: the oldest candle history
    expect(ids).toContain('candle:2026-11-20')                // the now candle stays
    const phone = selectMarks(FIX, ALL, { phone: true })
    expect(phone.length).toBeLessThanOrEqual(FIX.budget.phone.global)
  })
  it('never drops the current pattern, its pivot or the nearest S/R on each side', () => {
    const kept = idsOf(selectMarks(FIX, ALL, { phone: true }))
    expect(kept).toContain('pattern:2026-11-02:box')
    expect(kept).toContain('pattern:2026-11-02:pivot')
    expect(kept).toContain('sr:104.00')                       // nearest support to the 107.70 close
    expect(kept).toContain('sr:112.00')                       // nearest resistance
    const m = (id, area, extra) => ({ id, area, type: 'marker', priority: 50, d0: '2026-01-01', ...extra })
    const many = Array.from({ length: 10 }, (_, i) => m(`cycle:${i}`, 'cycle', { d0: `2026-01-${String(i + 10)}` }))
    const out = globalCap([...many, { id: 'pattern:x', area: 'pattern', type: 'box', priority: 1 }], 3, 100)
    expect(out.map((x) => x.id)).toEqual(['cycle:8', 'cycle:9', 'pattern:x'])   // oldest cycle marks go first
  })
})

describe('yields_to (C3, C4): hidden only while the winner is visible', () => {
  it('the PEG marker hides behind the gap band that prints PEG and comes back when Gaps is switched off', () => {
    expect(visibleIds(FIX, defaultAreas())).not.toContain('pattern:2026-11-10:peg')
    expect(visibleIds(FIX, { ...defaultAreas(), gap: false })).toContain('pattern:2026-11-10:peg')
  })
  it('a plain-gap candle keeps its glyph but loses its text while the gap is drawn', () => {
    const on = selectMarks(FIX, { ...defaultAreas(), candle: true }).find((x) => x.m.id === 'candle:2026-11-10')
    expect(on).toMatchObject({ textHidden: true, geomHidden: false })
    const off = selectMarks(FIX, only('candle')).find((x) => x.m.id === 'candle:2026-11-10')
    expect(off.textHidden).toBe(false)
  })
  it('a gap behind an S/R band keeps its label and hover but draws no band (C4)', () => {
    const p = clone()
    p.areas.gap[0].yields_to = ['sr:104.00']
    const g = selectMarks(p, defaultAreas()).find((x) => x.m.area === 'gap')
    expect(g).toMatchObject({ geomHidden: true, textHidden: false })
    expect(selectMarks(p, only('gap')).find((x) => x.m.area === 'gap').geomHidden).toBe(false)
    const plan = buildMarks(p, TIMES, defaultAreas())
    expect(plan.bands.find((b) => b.kind === 'gap').geomHidden).toBe(true)
    expect(plan.labels.some((l) => l.area === 'gap')).toBe(true)
  })
})

describe('label rules (C5, C6)', () => {
  const sel = (p, areas) => selectMarks(p, areas)
  const k = (d) => TIMES.indexOf(d)
  it('one label per bar, in priority order (cycle beats candle on the same bar)', () => {
    const p = clone()
    p.areas.candle[1].d0 = p.areas.cycle[1].d0               // Shooting star onto the Exhaustion ext. bar
    const L = planLabels(sel(p, only('candle', 'cycle')), (d) => k(d), TIMES.length)
    const bars = L.map((l) => l.k)
    expect(new Set(bars).size).toBe(bars.length)
    expect(L.find((l) => l.k === k(p.areas.cycle[1].d0)).area).toBe('cycle')
  })
  it('one turn, one label: a candle with a cycle mark on its side within 3 bars gives up its text', () => {
    const L = planLabels(sel(FIX, only('candle', 'cycle')), (d) => k(d), TIMES.length)
    expect(L.some((l) => l.text === 'Hammer')).toBe(false)    // 1 bar before the Wedge pop, both under the bar
    expect(L.some((l) => l.text === 'Wedge pop')).toBe(true)
    expect(L.some((l) => l.text === 'Shooting star')).toBe(true)
  })
  it('labels on the last 10 bars are flagged edge; a gap in the last 8 bars is labelled in the gutter', () => {
    const L = planLabels(sel(FIX, ALL), (d) => k(d), TIMES.length)
    expect(L.find((l) => l.text === 'Doji').zone).toBe('edge')
    const p = clone()
    p.areas.gap[0].d0 = TIMES[56]
    expect(planLabels(sel(p, only('gap')), (d) => k(d), TIMES.length)[0].zone).toBe('gutter')
  })
  it('v11: two trend lines with the same words write them once (compose.view_labels mirrors it)', () => {
    const p = clone()
    const tr = p.areas.trend.find((x) => x.type === 'line')
    const twin = { ...tr, id: `${tr.id}:twin`, priority: (tr.priority ?? 50) - 1,
      pts: [{ d: TIMES[8], p: tr.pts[0].p - 5 }, { d: TIMES[18], p: tr.pts[0].p - 6 }] }
    p.areas.trend = [tr, twin]
    const L = planLabels(sel(p, only('trend')), (d) => k(d), TIMES.length).filter((l) => l.area === 'trend')
    expect(L.length).toBe(1)
    expect(L[0].id).toBe(tr.id)
  })
  it('S/R and the pivot are tags, never at-mark labels; on a phone only the pattern name is written', () => {
    const L = planLabels(sel(FIX, ALL), (d) => k(d), TIMES.length)
    expect(L.some((l) => l.area === 'sr' || /^Pivot/.test(l.text))).toBe(false)
    const P = planLabels(selectMarks(FIX, ALL, { phone: true }), (d) => k(d), TIMES.length, { phone: true })
    expect(P.map((l) => l.text)).toEqual(['Flat base 3w'])
  })
})

describe('buildMarks / buildPlan', () => {
  it('the default view: S/R + pivot in the tag column, the base box, the trendline, the gap band; markers only from candles and cycle, no EMAs', () => {
    const m = buildMarks(FIX, TIMES, defaultAreas())
    expect(m.markers.length).toBeGreaterThan(0)                         // owner 12/08: candles and cycle are on by default
    const quiet = buildMarks(FIX, TIMES, { ...defaultAreas(), candle: false, cycle: false })
    expect(quiet.markers).toEqual([])
    expect(quiet.series).toEqual([])                                     // the cycle's EMAs come with the cycle switch
    expect(m.tags.map((t) => t.text)).toEqual(['S 104.00', 'R 112.00–113.50', 'S 98.00', 'R 125.00', 'Pivot 110.00'])
    expect(m.tags.find((t) => t.text.startsWith('R 112')).price).toBe(112)   // a zone is tagged at its near edge
    expect(m.shapes.map((s) => s.kind)).toEqual(['box'])
    expect(m.lines.map((l) => l.kind).sort()).toEqual(['level', 'level', 'level', 'line', 'pivot'])
    expect(m.bands.map((b) => b.kind).sort()).toEqual(['gap', 'zone'])
    // v7 lab visual spec (render7.area_sr): a zone is filled from its FIRST counted test (d0), not from d_fill
    const zone = m.bands.find((b) => b.kind === 'zone')
    expect(FIX.areas.sr.find((x) => x.id === zone.id).d_fill).toBe(TIMES[40])
    expect(zone).toMatchObject({ t0: TIMES[10], halfBar: false, lo: 112, hi: 113.5 })
    expect(zone.t0).not.toBe(TIMES[40])
    expect(m.read).toBe(FIX.read_line)
  })
  it('colours come from chartIqStyle.json (C11)', () => {
    const m = buildMarks(FIX, TIMES, ALL)
    expect(m.tags.find((t) => t.role === 'support').color).toBe(STYLE.sr.support)
    expect(m.tags.find((t) => t.role === 'pivot').color).toBe(STYLE.pattern.pivot)
    expect(m.lines.find((l) => l.kind === 'line').color).toBe(STYLE.trend.color)
    expect(buildMarks(FIX, TIMES, only('candle')).markers.find((x) => x.role === 'bear').color).toBe(STYLE.candle_mark.bear)
    expect(m.markers.find((x) => x.id === 'candle:2026-11-20').outline).toBe(STYLE.candle_mark.pending_ring)
    expect(m.series.map((s) => s.key)).toEqual(['ema10', 'ema20'])
  })
  it('phone tags show the price only', () => {
    const m = buildMarks(FIX, TIMES, defaultAreas(), { phone: true })
    expect(m.tags.map((t) => t.text)).toEqual(['104.00', '112.00', '110.00'])
  })
  it('weekly: horizontals only (levels, bands, the pivot) and the read says it is the daily read', () => {
    const m = buildMarks(FIX, TIMES, ALL, { weekly: true })
    expect(m.lines.every((l) => l.kind === 'level' || l.kind === 'pivot')).toBe(true)
    expect(m.shapes).toEqual([]); expect(m.markers).toEqual([]); expect(m.series).toEqual([])
    expect(m.bands.length).toBeGreaterThan(0)
    expect(m.read).toBe(`${FIX.read_line} · daily read`)
    expect(readLine(FIX, { weekly: true }).endsWith('· daily read')).toBe(true)
  })
  it('log scale hides the trend area and every mark drawn for a linear scale', () => {
    expect(buildMarks(FIX, TIMES, ALL, { log: true }).lines.some((l) => l.kind === 'line' || l.kind === 'channel')).toBe(false)
    expect(buildMarks(FIX, TIMES, ALL).lines.some((l) => l.kind === 'line')).toBe(true)
  })
  it('buildPlan serves the host: desktop marks plus a phone / log variant; levelsOnly is a no-op; a non-v6 payload draws nothing', () => {
    const plan = buildPlan(FIX, TIMES, defaultAreas())
    expect(plan.tags).toHaveLength(5)
    expect(plan.variant({ phone: true }).tags).toHaveLength(3)
    expect(plan.variant({ phone: true })).toBe(plan.variant({ phone: true }))   // cached
    expect(levelsOnly(plan)).toBe(plan)
    const old = buildPlan({ engine: 'v5', clean: [{ kind: 'hline', price: 1 }] }, TIMES, defaultAreas())
    expect(old.tags.length + old.lines.length + old.bands.length + old.markers.length).toBe(0)
    expect(buildMarks(FIX, [], ALL).lines).toEqual([])
    expect(buildMarks(null, TIMES, ALL).lines).toEqual([])
  })
  it('px: 2 decimals at $1 and over, 4 under', () => {
    expect(px(338.3)).toBe('338.30'); expect(px(0.5)).toBe('0.5000'); expect(px('x')).toBe('')
  })
})

describe('gate and fetch key', () => {
  it('only the server flag on a signed-in viewer opens it', () => {
    expect(chartIqAllowed(null)).toBe(false)
    expect(chartIqAllowed({ user: { id: 1 }, chartIqEnabled: false })).toBe(false)
    expect(chartIqAllowed({ user: null, chartIqEnabled: true })).toBe(false)
    expect(chartIqAllowed({ user: { id: 1 }, chartIqEnabled: true })).toBe(true)
  })
  it('asks for v6 on the daily and weekly timeframes only, and only when enabled', () => {
    expect(CHART_IQ_TFS).toEqual(['D', 'W'])
    expect(chartIqKey('cvlt', 'D', true)).toBe('/api/chart-iq/CVLT?engine=v6')
    expect(chartIqKey('CVLT', 'W', true)).toBe('/api/chart-iq/CVLT?engine=v6')
    expect(chartIqKey('CVLT', '5', true)).toBeNull()
    expect(chartIqKey('CVLT', 'D', false)).toBeNull()
    expect(chartIqKey('CVLT', 'D', true, 'bogus')).toBe('/api/chart-iq/CVLT?engine=v6')
    expect(chartIqKey('CVLT', 'D', true, 'v5')).toBe('/api/chart-iq/CVLT?engine=v5')
  })
  it('the admin override: ?ciq=v5 is remembered, ?ciq=v6 clears it, and the removed member switch\'s stored v4 reads as v6', () => {
    expect(getChartIqEngine('')).toBe(CHART_IQ_ENGINE)
    expect(getChartIqEngine('?ciq=v5')).toBe('v5')
    expect(getChartIqEngine('')).toBe('v5')
    expect(getChartIqEngine('?ciq=v6')).toBe('v6')
    expect(getChartIqEngine('')).toBe('v6')
    window.localStorage.setItem('uct.chartIq.engine', 'v4')
    expect(getChartIqEngine('')).toBe('v6')
  })
  it('chartIqRetry: only a busy (503) read is retried, at most twice', () => {
    vi.useFakeTimers()
    const rv = vi.fn()
    chartIqRetry({ status: 503 }, 'k', {}, rv, { retryCount: 1 }); vi.advanceTimersByTime(4000)
    expect(rv).toHaveBeenCalledTimes(1)
    chartIqRetry({ status: 503 }, 'k', {}, rv, { retryCount: 3 }); vi.advanceTimersByTime(4000)
    chartIqRetry({ status: 404, detail: 'not enough daily bars' }, 'k', {}, rv, { retryCount: 1 }); vi.advanceTimersByTime(4000)
    expect(rv).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })
})

describe('ChartIqPanel', () => {
  const open = (props = {}) => {
    const seen = []
    const r = render(<ChartIqPanel data={FIX} layers={defaultAreas()} onLayer={(id, on) => seen.push([id, on])} onClose={() => {}} {...props} />)
    fireEvent.click(screen.getByTestId('chart-iq-strip'))
    return { seen, ...r }
  }
  it('collapsed: one strip, ◆ Chart IQ + the engine\'s read line, and nothing else', () => {
    render(<ChartIqPanel data={FIX} layers={defaultAreas()} onLayer={() => {}} onClose={() => {}} />)
    expect(screen.getByTestId('chart-iq-read').textContent).toBe(FIX.read_line)
    expect(screen.getByText('Chart IQ')).toBeTruthy()
    expect(screen.queryByTestId('chart-iq-switches')).toBeNull()
    expect(screen.getByRole('button', { expanded: false })).toBe(screen.getByTestId('chart-iq-strip'))
  })
  it('open: Detail, one on/off per area (each with its glyph), the key, the feedback row and the one-line disclaimer', () => {
    const { seen } = open()
    const rows = screen.getAllByRole('switch')
    expect(rows.map((r) => r.getAttribute('data-area'))).toEqual(AREAS.map((a) => a.id))
    expect(rows.every((r) => r.getAttribute('aria-checked') === 'true')).toBe(true)
    for (const a of AREAS) expect(screen.getByRole('switch', { name: new RegExp(a.label.replace('&', '\\&')) })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Detail: Standard' })).toBeTruthy()       // every area at the default level 3
    expect(document.querySelectorAll('[data-glyph]').length).toBe(8)
    expect(screen.queryByRole('radiogroup')).toBeNull()                                   // UCT Signature: no segmented controls
    fireEvent.click(screen.getByRole('switch', { name: /Candlesticks/ }))
    expect(seen).toEqual([['candle', 0]])
    expect(loadAreas().candle).toBe(0)                       // the level persists
    expect(screen.queryByTestId('chart-iq-key')).toBeNull()
    fireEvent.click(screen.getByText('What the marks mean'))
    expect(screen.getByTestId('chart-iq-key').querySelectorAll('li')).toHaveLength(KEY.length)
    expect(screen.getByText('Education only, not advice.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Yes' })).toBeTruthy()
  })
  it('no plan, stop, target, record, odds, ATR, random, style picker or persona anywhere in the panel', () => {
    const { container } = open()
    fireEvent.click(screen.getByText('What the marks mean'))
    expect(container.textContent).not.toMatch(/Plan|Stop|Target|Record|odds|ATR|random|Minervini|Qullamaggie|Kell|Drendel|Chart like/i)
    expect(screen.queryByTestId('chart-iq-plan')).toBeNull()
    expect(screen.queryByTestId('chart-iq-lenses')).toBeNull()
    expect(screen.queryByTestId('chart-iq-engine')).toBeNull()
  })
  it('weekly: the read says it is the daily read', () => {
    render(<ChartIqPanel data={FIX} layers={defaultAreas()} onLayer={() => {}} weekly />)
    expect(screen.getByTestId('chart-iq-read').textContent).toBe(`${FIX.read_line} · daily read`)
  })
  it('says so while loading or on an error', () => {
    const { rerender } = render(<ChartIqPanel data={null} loading layers={defaultAreas()} onLayer={() => {}} />)
    expect(screen.getByTestId('chart-iq-read').textContent).toBe('reading the chart…')
    rerender(<ChartIqPanel data={null} error={{ status: 404, detail: 'x' }} layers={defaultAreas()} onLayer={() => {}} />)
    expect(screen.getByTestId('chart-iq-read').textContent).toBe('could not read this chart')
  })
  it('the old engine (admin compare) is labelled and shows its first sentence', () => {
    render(<ChartIqPanel data={{ ticker: 'X', asof: '2026-10-30', engine: 'v5', thesis: 'X is basing. More.' }} layers={defaultAreas()} onLayer={() => {}} />)
    expect(screen.getByTestId('chart-iq-old-engine').textContent).toBe('v5 compare')
    expect(screen.getByTestId('chart-iq-read').textContent).toBe('X is basing')
  })
  it('on a non-daily chart: reads daily charts, with the switch and the close', () => {
    const show = vi.fn(); const close = vi.fn()
    render(<ChartIqPanel notDaily onShowDaily={show} onClose={close} />)
    expect(screen.getByTestId('chart-iq-not-daily').textContent).toMatch(/daily/)
    fireEvent.click(screen.getByRole('button', { name: 'Show daily' }))
    fireEvent.click(screen.getByRole('button', { name: 'Turn Chart IQ off' }))
    expect(show).toHaveBeenCalledTimes(1); expect(close).toHaveBeenCalledTimes(1)
  })
  it('the close is its own button and never opens the switches', () => {
    const onClose = vi.fn()
    render(<ChartIqPanel data={FIX} layers={defaultAreas()} onLayer={() => {}} onClose={onClose} />)
    const strip = screen.getByTestId('chart-iq-strip')
    const close = screen.getByRole('button', { name: 'Turn Chart IQ off' })
    expect(strip.contains(close)).toBe(false)
    fireEvent.click(close)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('chart-iq-switches')).toBeNull()
  })
  it('at the touch tier the switches open as a named bottom sheet with 44 px rows', () => {
    const real = window.matchMedia
    window.matchMedia = vi.fn((q) => ({ matches: q === '(max-width: 1024px)', media: q, addEventListener() {}, removeEventListener() {},
      addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }))
    try {
      open()
      const sheet = screen.getByRole('dialog', { name: 'Chart IQ switches' })
      expect(sheet.classList.contains(switchesCss.sheet)).toBe(true)      // the fixed bottom sheet (ChartIqSwitches.module.css)
      expect(sheet.classList.contains(switchesCss.pop)).toBe(false)
      expect(sheet.parentElement).toBe(document.body)                 // above the phone's floating controls, not in the strip
      expect(screen.getByTestId('chart-iq-panel').contains(sheet)).toBe(false)
      const rows = screen.getAllByRole('switch')
      expect(rows).toHaveLength(AREAS.length)                          // not vacuous: one row per area
      for (const r of rows) expect(r.classList.contains(switchesCss.tall)).toBe(true)   // every row a 44 px target
    } finally { window.matchMedia = real }
  })
})

describe('ChartIqFeedback: Yes · Partly · No', () => {
  const DATA = { ticker: 'TEST', asof: '2026-11-23', version: 'v6.0', my_feedback: null }
  it('Yes posts at once with no note box; the note appears only for Partly / No', async () => {
    const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => ({ vote: 'useful', note: '' }) })
    render(<ChartIqFeedback data={DATA} markIds={['sr:104.00']} />)
    expect(screen.queryByLabelText(/get wrong or miss/i)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Saved/))
    expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ asof: '2026-11-23', vote: 'useful', note: '', version: 'v6.0', mark_ids: ['sr:104.00'] })
    expect(screen.queryByLabelText(/get wrong or miss/i)).toBeNull()
  })
  it('No reveals the note; Save note posts it with the visible mark ids', async () => {
    const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => ({ vote: 'noise', note: 'missed the gap' }) })
    render(<ChartIqFeedback data={DATA} markIds={['gap:2026-11-10']} />)
    fireEvent.click(screen.getByRole('button', { name: 'No' }))
    await waitFor(() => expect(f).toHaveBeenCalledTimes(1))
    fireEvent.change(screen.getByLabelText(/get wrong or miss/i), { target: { value: 'missed the gap' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save note' }))
    await waitFor(() => expect(f).toHaveBeenCalledTimes(2))
    expect(JSON.parse(f.mock.calls[1][1].body)).toMatchObject({ vote: 'noise', note: 'missed the gap', mark_ids: ['gap:2026-11-10'] })
    expect(f.mock.calls[0][0]).toBe('/api/chart-iq/TEST/feedback')
  })
  it('shows a saved vote and reports a failure', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: false, status: 429, json: async () => ({}) })
    render(<ChartIqFeedback data={{ ...DATA, my_feedback: { vote: 'partly', note: 'busy' } }} />)
    expect(screen.getByRole('button', { name: 'Partly' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByLabelText(/get wrong or miss/i).value).toBe('busy')
    fireEvent.click(screen.getByRole('button', { name: 'Save note' }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Not saved: Daily limit/))
  })
  it('the panel passes the ids of the marks on screen', async () => {
    const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => ({ vote: 'useful', note: '' }) })
    render(<ChartIqPanel data={FIX} layers={defaultAreas()} onLayer={() => {}} />)
    fireEvent.click(screen.getByTestId('chart-iq-strip'))
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }))
    await waitFor(() => expect(f).toHaveBeenCalled())
    expect(JSON.parse(f.mock.calls[0][1].body).mark_ids).toEqual(visibleIds(FIX, defaultAreas()))
  })
})

describe('words', () => {
  it('errorText maps the engine reasons and keeps everything else generic', () => {
    expect(errorText({ status: 404, detail: 'NEWCO: not enough daily bars as of 2026-10-30 (20)' })).toBe('needs ~6 weeks of daily history')
    expect(errorText({ status: 404, detail: 'no daily bars available' })).toMatch(/no daily bars/)
    expect(errorText({ status: 404, detail: 'CFLT: no daily bars since 2026-03-16' })).toBe('no recent trading for this symbol (last bar 2026-03-16)')
    expect(errorText({ status: 503 })).toMatch(/still reading/)
    expect(errorText({ status: 404, detail: 'ABC: KeyError' })).toBe('could not read this chart')
    expect(errorText(null)).toBe('')
  })
  it('closeLabel and marketHours (pinned dates, never the wall clock)', () => {
    expect(closeLabel('2026-01-02')).toBe('Jan 2 close')
    expect(closeLabel('bad')).toBe('')
    expect(marketHours(new Date('2026-12-07T15:00:00Z'))).toBe(true)     // Mon 10:00 New York
    expect(marketHours(new Date('2026-12-07T22:00:00Z'))).toBe(false)    // Mon 17:00
    expect(marketHours(new Date('2026-12-05T15:00:00Z'))).toBe(false)    // Saturday
  })
})

describe('found on the live site 2026-11-02', () => {
  it('the toolbar button sizes to its label and names the six areas', async () => {
    const { default: ChartIqToolbarButton } = await import('./ChartIqToolbarButton')
    render(<ChartIqToolbarButton active={false} onToggle={() => {}} />)
    const b = screen.getByTestId('chart-iq-toggle')
    expect(b.style.width).toBe('auto')
    expect(b.style.whiteSpace).toBe('nowrap')
    expect(b.title).toBe('Chart IQ: support/resistance, trendlines, patterns, candles, cycle, gaps, AVWAP and weekly levels')
  })
  it('the Patterns and Team toolbar buttons size to their labels too (they overlapped each other)', async () => {
    const { default: PatternToolbarButton } = await import('../PatternToolbarButton')
    render(<PatternToolbarButton active={false} onToggle={() => {}} />)
    expect(screen.getByRole('button', { name: /pattern/i }).style.width).toBe('auto')
  })
})

// v9 display round (judge 12/08; owner: Deepvue's full gap set in the Gaps view, only the key gaps in the All view)
describe('v9 display rules (compose.py "View" + C13 are the reference)', () => {
  const withKeys = () => {
    const p = clone()
    const g = p.areas.gap[0]
    const far = { ...JSON.parse(JSON.stringify(g)), id: 'gap:2026-10-01', d0: TIMES[20], detail: { ...g.detail, key: false } }
    g.detail = { ...g.detail, key: true, key_why: 'near' }
    p.areas.gap = [g, far]
    return p
  }
  it('the All view draws only the key gaps; the Gaps view alone draws the full Deepvue set', () => {
    const p = withKeys()
    expect(idsOf(selectMarks(p, defaultAreas())).filter((id) => id.startsWith('gap:'))).toEqual([p.areas.gap[0].id])
    expect(idsOf(selectMarks(p, only('gap'))).filter((id) => id.startsWith('gap:')).sort()).toEqual(p.areas.gap.map((m) => m.id).sort())
    expect(gapViewMarks(p.areas.gap, only('sr', 'gap')).map((m) => m.id)).toEqual([p.areas.gap[0].id])
  })
  it('a payload whose gaps carry no key field (an older engine) keeps them all', () => {
    const p = withKeys()
    for (const g of p.areas.gap) delete g.detail.key
    expect(gapViewMarks(p.areas.gap, defaultAreas())).toHaveLength(2)
  })
  it('the default frame is 126 sessions, widened to hold the current pattern, at most 200, never more than the bars', () => {
    expect([DEFAULT_VIEW_BARS, VIEW_MAX_BARS, VIEW_PAD_BARS, PROJ_MAX_BARS, EDGE_BARS]).toEqual([126, 200, 8, 10, 10])   // v11: projection 15 -> 10
    const day = (k) => new Date(Date.UTC(2020, 0, 1) + k * 86400000).toISOString().slice(0, 10)
    const bars = Array.from({ length: 400 }, (_, k) => ({ t: day(k), o: 1, h: 1, l: 1, c: 1 }))
    const base = (start, current = true) => ({ id: 'pattern:x:box', area: 'pattern', type: 'box', detail: { start: day(start), current } })
    expect(defaultViewBars({ bars, areas: { pattern: [] } })).toBe(126)
    expect(defaultViewBars({ bars, areas: { pattern: [base(400 - 150)] } })).toBe(158)        // 150 sessions + 8
    expect(defaultViewBars({ bars, areas: { pattern: [base(10)] } })).toBe(200)               // capped
    expect(defaultViewBars({ bars, areas: { pattern: [base(10, false)] } })).toBe(126)        // a past base never widens it
    expect(defaultViewBars({ bars: bars.slice(0, 60), areas: {} })).toBe(60)
    expect(buildMarks(FIX, TIMES, defaultAreas()).viewBars).toBe(TIMES.length)
  })
  const P = (list) => (Array.isArray(list) ? list.map((q) => ({ t: q.d, p: q.p })) : [])
  it('a base is a box, never the zigzag of its legs', () => {
    const legs = [{ d: TIMES[10], p: 110 }, { d: TIMES[14], p: 100 }, { d: TIMES[18], p: 108 }, { d: TIMES[22], p: 101 }, { d: TIMES[26], p: 110 }]
    const g = shapeGeometry({ type: 'box', pts: legs.slice(0, 2), detail: { draw: 'legs', path: legs, start: TIMES[10], end: TIMES[26], low: 99, pivot: 110 } }, P)
    expect(g.draw).toBe('box')
    expect(g.paths).toHaveLength(1)
    expect(g.paths[0]).toEqual([{ t: TIMES[10], p: 99 }, { t: TIMES[10], p: 110 }, { t: TIMES[26], p: 110 }, { t: TIMES[26], p: 99 }, { t: TIMES[10], p: 99 }])
  })
  it('a double bottom (W) is a box too; an H&S keeps its neckline inside the box', () => {
    const w = [{ d: TIMES[10], p: 110 }, { d: TIMES[14], p: 100 }, { d: TIMES[18], p: 106 }, { d: TIMES[22], p: 100 }, { d: TIMES[26], p: 109 }]
    expect(shapeGeometry({ type: 'w', pts: w, detail: { draw: 'w', path: w } }, P).draw).toBe('box')
    const neck = [{ d: TIMES[12], p: 106 }, { d: TIMES[24], p: 107 }]
    const hs = shapeGeometry({ type: 'w', pts: w, detail: { draw: 'lines', lines: [neck] } }, P)
    expect(hs.draw).toBe('box'); expect(hs.paths).toHaveLength(2); expect(hs.paths[1]).toHaveLength(2)
  })
  it('a flag / wedge / triangle is its two rails, each one straight line', () => {
    const top = [{ d: TIMES[40], p: 110 }, { d: TIMES[45], p: 108 }, { d: TIMES[50], p: 107 }]
    const bot = [{ d: TIMES[40], p: 104 }, { d: TIMES[50], p: 103 }]
    const g = shapeGeometry({ type: 'box', pts: top, detail: { draw: 'lines', lines: [top, bot] } }, P)
    expect(g.draw).toBe('rails')
    expect(g.paths).toEqual([[{ t: TIMES[40], p: 110 }, { t: TIMES[50], p: 107 }], [{ t: TIMES[40], p: 104 }, { t: TIMES[50], p: 103 }]])
  })
  it('a cup is an arc: left lip, bottom, right lip', () => {
    const cup = [{ d: TIMES[5], p: 120 }, { d: TIMES[15], p: 104 }, { d: TIMES[25], p: 100 }, { d: TIMES[35], p: 106 }, { d: TIMES[45], p: 119 }]
    const g = shapeGeometry({ type: 'bowl', pts: cup, detail: { draw: 'u' } }, P)
    expect(g.draw).toBe('arc'); expect(g.paths).toEqual([])
    expect(g.arc).toEqual({ l: { t: TIMES[5], p: 120 }, m: { t: TIMES[25], p: 100 }, r: { t: TIMES[45], p: 119 } })
  })
  it('the plan never asks the overlay for pivot dots, and caps a projection at PROJ_MAX_BARS', () => {
    const m = buildMarks(FIX, TIMES, ALL)
    expect(m.shapes.every((s) => s.dots === false)).toBe(true)
    const p = clone()
    const tr = p.areas.trend.find((x) => x.type === 'line')
    tr.detail = { ...(tr.detail || {}), extend_bars: 60 }
    expect(buildMarks(p, TIMES, ALL).lines.find((l) => l.kind === 'line').extendBars).toBe(PROJ_MAX_BARS)
  })
})
