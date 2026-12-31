// Every pane of the picture, in its place and at its size; the volume average on the bars' own scale; an indicator UCT has
// no built-in for, rebuilt by the real script engine (owner 2026-12-31). Real writers and registry throughout.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { templateFromPicture } from './pictureTemplate'
import { buildIndicators, drawable, keepIndicators } from './pictureIndicators'
import { ZETA, ma, ind } from './__tests__/zetaPicture.fixture'
import { resolvePaneOrder } from '../engine/paneOrder'
import { volumePaneRequired } from '../engine/volumePresentation'
import { resolveDisplayTarget } from '../engine/displayTarget'
import { parseSource } from '../engine/sourceRef'
import { withDrawnColours } from '../engine/drawnColours'
import { getDefinition } from '../engine/nativeRegistry'
import { computeCustomStat } from '../engine/customStatCompute'
import { DEFAULT_LINE_WIDTH_CHOICE } from '../engine/presentation'
import { headerStatKeys } from '../headerStatCatalog'
import { makeBars } from '../engine/__tests__/fakeChart'

const picture = (patch) => { const z = JSON.parse(JSON.stringify(ZETA)); patch(z.read, z.measured); return z }
const live = (cs) => cs.indicatorInstances.filter((i) => !i.deleted)
const of = (cs, id) => live(cs).find((i) => i.defId === id)
const own = (id, n, numbers = [], more = {}) => ({ ...ind(id, numbers), pane: 'own', pane_number: n, ...more })
/** MACD over RSI, volume bars in the price pane with their 50 average, as on a TradingView chart. */
const TWO_PANES = picture((r, m) => {
  r.volume = { ...r.volume, visible: true, on_price_pane: true }
  r.indicators = [{ ...ma('sma', 50, '#ff8000'), pane_number: 0 }, { ...ma('sma', 50, '#2962ff'), of: 'volume', pane: 'price', pane_number: 0 },
    own('rsi', 2, [14]), { ...ma('sma', 14, '#ffd000'), pane: 'own', pane_number: 2 }, own('macd', 1, [12, 26, 9])]
  r.lower_panes = [{ box: [0, 400, 900, 600], holds: ['indicator'] }, { box: [0, 600, 900, 700], holds: ['indicator'] }]
  m.price_pane = [0, 0, 900, 400]; m.lower_panes = [[0, 400, 900, 600], [0, 600, 900, 700]]
})

describe('the panes of the picture', () => {
  const { settings: cs, missing } = templateFromPicture(TWO_PANES)
  const macd = of(cs, 'macd').instanceId, rsi = of(cs, 'rsi').instanceId

  it('stand in the picture\'s order, each with its share of the height', () => {
    expect(resolvePaneOrder(cs, [rsi, macd], { volumePane: false })).toEqual(['price', macd, rsi])
    expect(cs.paneSizes.price).toBeCloseTo(400 / 700, 3)
    expect(cs.paneSizes[macd]).toBeCloseTo(200 / 700, 3)
    expect(cs.paneSizes[rsi]).toBeCloseTo(100 / 700, 3)
    expect(missing).toEqual([])
  })

  it('volume on the price pane with its average opens no pane of its own', () => {
    expect([cs.volume.maPeriod, cs.volume.maColor]).toEqual([50, '#2962ff'])
    expect(volumePaneRequired({ cs, instances: cs.indicatorInstances, volumePaneByDefault: true })).toBe(false)
  })

  it('an average drawn in the RSI pane averages the RSI, in that pane', () => {
    const line = live(cs).find((i) => i.defId === 'movingAverage' && i.inputs.period === 14)
    expect(parseSource(line.inputs.source)).toMatchObject({ kind: 'instance', instanceId: rsi })
    expect(resolveDisplayTarget(line, cs)).toBe(`@${rsi}`)
  })

  it('a value the picture only prints is a header stat and no pane', () => {
    const out = templateFromPicture(picture((r) => { r.indicators = [own('dollarVolume', 0)] }))
    expect(of(out.settings, 'dollarVolume')).toBeUndefined()
    expect(out.settings.header.fields).toContain('dolvol')
  })
})

const CLOUD = `//@version=5
indicator("Trend Cloud", overlay=true)
len = input.int(20, "Length")
mult = input.float(1.5, "Multiplier")
basis = ta.ema(close, len)
rng = ta.atr(14) * mult
up = plot(basis + rng, "Upper", color=#26a69a)
dn = plot(basis - rng, "Lower", color=#ef5350)
fill(up, dn, color=color.new(#26a69a, 80))`
const WAVE = `//@version=5
indicator("Signal Wave", overlay=false)
len = input.int(14, "Length")
r = ta.rsi(close, len)
s = ta.ema(r, 9)
plot(r, "Wave", color=r > s ? #32e4b4 : #8f1315, linewidth=2)
plot(s, "Signal", color=#ffffff)
plot(r - s, "Histogram", color=r - s >= 0 ? color.new(#32e4b4, 40) : color.new(#8f1315, 40), style=plot.style_columns)
hline(50, "Middle", color=#4d515a)`

describe('an indicator UCT has no built-in for', () => {
  afterEach(() => vi.unstubAllGlobals())
  const answer = picture((r, m) => {
    r.indicators = [{ ...ind('not_available', [20]), label: 'Trend Cloud', pane: 'price', pane_number: 0, colors: ['#26a69a'] },
      { ...ind('not_available', []), label: 'Signal Wave', pane: 'own', pane_number: 1, colors: ['#32e4b4'] }]
    r.volume = { ...r.volume, visible: false }
    r.lower_panes = [{ box: [0, 400, 900, 600], holds: ['indicator'] }]
    m.price_pane = [0, 0, 900, 400]; m.lower_panes = [[0, 400, 900, 600]]
  })

  it('is rebuilt by the real engine, a script that does not run is asked for once more, and both land in their place', async () => {
    expect([drawable(CLOUD, 'a'), drawable(WAVE, 'b')].map((d) => d.why)).toEqual([undefined, undefined])
    const { unmatched, missing } = templateFromPicture(answer)
    expect([unmatched.map((u) => u.index), missing]).toEqual([[0, 1], ['Trend Cloud', 'Signal Wave']])
    const sent = []
    const replies = [[{ number: 1, name: 'Trend Cloud', script: CLOUD }, { number: 2, name: 'Signal Wave', script: 'indicator("x"\nplot(nope(' }],
      [{ number: 1, name: 'Signal Wave', script: WAVE }]]
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      if (url === '/api/chart-picture/custom') { sent.push(JSON.parse(init.body.get('indicators'))); return { ok: true, json: async () => ({ ok: true, indicators: replies.shift() }) } }
      const n = String(sent.saved = (sent.saved || 0) + 1)
      const body = JSON.parse(init.body)
      expect(body.pine_source).toMatch(/@version=5/)
      return { ok: true, status: 200, json: async () => ({ def_id: `u_${n.padStart(12, '0')}`, version: 1, rev: 1 }) }
    }))
    const built = await buildIndicators(new File(['x'], 'a.png'), unmatched, undefined)
    expect(Object.keys(built)).toEqual(['0', '1'])
    expect(sent[1]).toHaveLength(1)
    expect(sent[1][0].why).toBeTruthy()
    const { custom, failed } = await keepIndicators(built)
    expect(failed).toBeNull()
    const out = templateFromPicture(answer, { custom })
    const [cloud, wave] = live(out.settings)
    expect([out.missing, out.unmatched]).toEqual([[], []])
    expect([resolveDisplayTarget(cloud, out.settings), resolveDisplayTarget(wave, out.settings)]).toEqual(['price', 'pane'])
    expect(out.settings.paneSizes[wave.instanceId]).toBeCloseTo(1 / 3, 3)
    expect(out.items.filter((i) => i.guess).map((i) => i.name)).toEqual(expect.arrayContaining(['Trend Cloud', 'Signal Wave']))
  })
})

describe('the small things of the picture', () => {
  const made = (patch, opts) => templateFromPicture(picture((r, m) => { r.indicators = []; patch(r, m) }), opts)

  it('a histogram\'s two colors and the level lines are the picture\'s, as the renderer is handed them', () => {
    const cs = made((r) => { r.indicators = [own('macd', undefined, [12, 26, 9], { bar_colors: ['#00aa11', '#cc2233'] }), own('rsi', undefined, [14], { level_color: '#4d515a' })] }).settings
    const drawn = (id, key) => withDrawnColours(getDefinition(id).plots.find((p) => p.key === key), of(cs, id))
    expect([drawn('macd', 'histogram').colorUp, drawn('macd', 'histogram').colorDown].map((c) => c.toLowerCase())).toEqual(['#00aa11ff', '#cc2233ff'])
    expect(drawn('rsi', 'bands').color.toLowerCase().slice(0, 7)).toBe('#4d515a')
  })

  it('a line is as thick against the chart as in the picture', () => {
    const width = (thickness, w) => live(made((r, m) => { r.indicators = [{ ...ma('sma', 50, '#ff8000'), line_width: 1, ...(thickness ? { thickness } : {}) }]; m.price_pane = [0, 0, 1000, 560]; m.lower_panes = [] },
      { pane: { w, h: w * 0.56 } }).settings)[0].presentation?.lineWidth ?? DEFAULT_LINE_WIDTH_CHOICE
    expect([width(1.8, 1000), width(3.6, 500), width(0.4, 1000), width(null, 1000)]).toEqual([2, 2, 1, 1])
  })

  it('a stat over the picture\'s own number of days, in its place in the row, with a real value', () => {
    const out = made((r) => { r.header = { ...r.header, stats: ['price', 'avgvol', 'mcap', 'adr', 'avgdv'], stat_days: [{ stat: 'avgvol', days: 20 }, { stat: 'adr', days: 20 }, { stat: 'avgdv', days: 20 }] } })
    const h = out.settings.header
    expect(h.fields).toEqual(['price', 'cx:c1', 'mcap', 'adr', 'avgdv'])
    expect(headerStatKeys(h)).toEqual(h.fields)
    expect(h.statLabels['cx:c1']).toBe('Avg Vol 20d')
    const bars = makeBars(60)
    const got = computeCustomStat(h.customStats[0], bars)
    const mean = bars.slice(-20).reduce((s, b) => s + b.v, 0) / 20
    expect(got.value).toBeCloseTo(mean, 3)
    expect(got.text).toMatch(/[KMB]$/)
    expect(out.missing.join()).toMatch(/30 days here, 20 in the picture/)
  })

  it('every stat it can swap in is one the header computes', () => {
    for (const stat of ['rvol', 'adr', 'avgvol']) {
      const h = made((r) => { r.header = { ...r.header, stats: [stat], stat_days: [{ stat, days: 14 }] } }).settings.header
      expect(computeCustomStat(h.customStats[0], makeBars(60)).state, stat).toBe('value')
    }
  })

  it('the ticker is always in the title', () => {
    expect(made((r) => { r.header = { ...r.header, title: 'company' } }).settings.header.titleMode).toBe('both')
  })

  it('lines that measure nearly alike share one width', () => {
    const t = [0.69, 0.73, 1.05, 1.18, 1.27, 3.1]
    const m = made((r, m2) => {
      r.indicators = t.map((thickness, i) => ({ ...ma('sma', 10 * (i + 1), '#ff8000'), line_width: 1, thickness }))
      m2.price_pane = [0, 0, 1000, 560]; m2.lower_panes = []
    }, { pane: { w: 1200, h: 672 } })
    expect(m.items.filter((i) => i.line != null).map((i) => i.value)).toEqual(['1 px', '1 px', '1 px', '1 px', '1 px', '4 px'])
  })

  it('a dollar volume printed in the volume bars\' legend is a stat, not a line', () => {
    const m = made((r, m2) => {
      r.volume = { ...r.volume, visible: true, on_price_pane: false }
      r.lower_panes = [{ box: [0, 400, 1000, 560], holds: ['volume'] }]; m2.lower_panes = [[0, 400, 1000, 560]]; m2.price_pane = [0, 0, 1000, 399]
      r.indicators = [{ id: 'dollarVolume', label: '', numbers: [], average_type: 'none', of: 'price', colors: ['#f56c47'], pane: 'volume', pane_number: 1, certain: true }]
    })
    expect(m.items.some((i) => i.line != null)).toBe(false)
    expect(m.settings.header.fields).toContain('dolvol')
  })
})
