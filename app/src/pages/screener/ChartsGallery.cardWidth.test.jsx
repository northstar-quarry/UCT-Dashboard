/**
 * The Charts view drew blank cards on the live site (found 2026-12-28; so since 2026-08-21): each card's chart was as wide as the
 * card's own words, "YSS -4.2%", 76 px, which its price scale alone fills, so no candle had room. The card's content sits in the
 * ticker popup's trigger, a box as wide as its text. The tests beside this one replace the popup and the chart, so none saw it:
 * here both are the real ones, under the real style sheets of the card and the popup.
 *   W1 every box between a card's chart and the card fills the card, whichever of the two sheets loads last
 *   W2 each card's chart is handed its own ticker's rows
 *   CONTROL the popup's trigger alone, without the card's rule, is still a box as wide as its text
 * Mutation proof: the card's `display: block` removed -> W1 red; its rule cut to one class -> W1 red in one of the two orders; the
 * trigger's className not passed -> W1 red; the card's `sym` not passed -> W2 red.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, renderWithProviders, waitFor } from '../../test-utils'

const log = vi.hoisted(() => ({ charts: [] })) // each chart made: { box, rows: [the closes of a set of candles] }
vi.mock('lightweight-charts', () => {
  const CandlestickSeries = { type: 'Candlestick' }, BarSeries = { type: 'Bar' }, LineSeries = { type: 'Line' }, AreaSeries = { type: 'Area' }, HistogramSeries = { type: 'Histogram' }, BaselineSeries = { type: 'Baseline' }
  const makeSeries = (entry, kind) => ({
    setData: rows => { if (kind === 'Candlestick') entry.rows = rows.map(r => r.close) },
    update: () => {}, applyOptions: () => {}, options: () => ({}), data: () => [], setMarkers: () => {},
    getPane: () => ({ getSeries: () => [] }), priceScale: () => ({ applyOptions: () => {}, width: () => 0 }), createPriceLine: () => ({}), removePriceLine: () => {},
    attachPrimitive: () => {}, detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0, priceFormatter: () => ({ format: v => String(v) }),
  })
  return {
    createChart: box => {
      const entry = { box, rows: null }
      log.charts.push(entry)
      return {
        addSeries: kind => makeSeries(entry, kind?.type), removeSeries: () => {}, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
        timeScale: () => ({
          applyOptions: () => {}, fitContent: () => {}, setVisibleLogicalRange: () => {}, getVisibleLogicalRange: () => null, setVisibleRange: () => {}, scrollToPosition: () => {},
          subscribeVisibleLogicalRangeChange: () => {}, unsubscribeVisibleLogicalRangeChange: () => {}, subscribeVisibleTimeRangeChange: () => {}, unsubscribeVisibleTimeRangeChange: () => {},
          timeToCoordinate: () => 0, coordinateToTime: () => null, resetTimeScale: () => {}, options: () => ({}), width: () => 600,
        }),
        subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {}, subscribeClick: () => {}, unsubscribeClick: () => {},
        panes: () => [{ getHeight: () => 300, getHTMLElement: () => document.createElement('div') }], resize: () => {}, remove: () => {},
        takeScreenshot: () => document.createElement('canvas'), chartElement: () => document.createElement('div'),
      }
    },
    ColorType: { Solid: 'solid', VerticalGradient: 'gradient' }, CrosshairMode: { Normal: 0, Magnet: 1 }, LineStyle: { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3 }, LineType: { Simple: 0, WithSteps: 1, Curved: 2 },
    CandlestickSeries, BarSeries, LineSeries, AreaSeries, HistogramSeries, BaselineSeries, createSeriesMarkers: () => ({ setMarkers: () => {}, detach: () => {} }),
  }
})
vi.mock('../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))

const { default: ChartsGallery } = await import('./ChartsGallery')
const { default: card } = await import('./ScannerPro.module.css')
const { default: popup } = await import('../../components/TickerPopup.module.css')

// The sheets as they are written, their classes under the names the page gives them.
const sheet = (f, names) => readFileSync(path.resolve(globalThis.process.cwd(), 'src', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\.([A-Za-z_][\w-]*)/g, (all, name) => (names[name] ? `.${names[name]}` : all))
const CARD = sheet('pages/screener/ScannerPro.module.css', card), POPUP = sheet('components/TickerPopup.module.css', popup)
const LEVEL = { AAA: 100, BBB: 200 }
const day = i => new Date(Date.UTC(2026, 5, 1) + i * 86400000).toISOString().slice(0, 10)
const barsOf = t => Array.from({ length: 60 }, (_, i) => ({ t: day(i), o: LEVEL[t], h: LEVEL[t] + 2, l: LEVEL[t] - 2, c: LEVEL[t] + (i % 2), v: 1000 }))

let sheets = []
const load = (...css) => { sheets = css.map(text => { const el = document.createElement('style'); el.textContent = text; document.head.appendChild(el); return el }) }
beforeEach(() => {
  log.charts.length = 0
  vi.stubGlobal('fetch', vi.fn(url => {
    const t = /\/api\/bars\/([A-Z]+)/.exec(String(url))?.[1]
    return Promise.resolve({ ok: true, status: 200, headers: new Headers(), json: () => Promise.resolve(t ? { bars: barsOf(t) } : {}), text: () => Promise.resolve('') })
  }))
})
afterEach(() => { cleanup(); sheets.forEach(el => el.remove()); sheets = []; vi.unstubAllGlobals() })

const show = () => renderWithProviders(<ChartsGallery rows={[{ ticker: 'AAA', chg_pct_1d: 1 }, { ticker: 'BBB', chg_pct_1d: -1 }]} livePrices={{}} />)
const cardOf = t => document.querySelector(`[data-testid="gallery-card-${t}"]`)
// The boxes from the card's grid cell down to where the chart is put, the cell itself left out.
const between = el => { const out = []; for (let at = el; !at.classList.contains(card.galleryCard); at = at.parentElement) out.push(at); return out }

describe('a card of the Charts view', () => {
  for (const [order, css] of [['the popup sheet last', [CARD, POPUP]], ['the card sheet last', [POPUP, CARD]]]) {
    test(`W1 its chart stands in boxes as wide as the card (${order})`, () => {
      load(...css)
      show()
      const boxes = between(cardOf('AAA').querySelector(`.${card.galleryChart}`))
      expect(boxes.some(b => b.classList.contains(popup.trigger)), 'NON-VACUITY: the popup trigger is one of them').toBe(true)
      for (const b of boxes) {
        const s = getComputedStyle(b)
        expect([b.className, s.display, s.float || 'none', s.position === 'absolute', s.width || 'auto']).toEqual([b.className, 'block', 'none', false, 'auto'])
      }
    })
  }

  test('W2 its chart is handed its own rows', async () => {
    show()
    for (const t of ['AAA', 'BBB']) {
      await waitFor(() => {
        const made = log.charts.find(c => cardOf(t).contains(c.box))
        const closes = (made?.rows || []).filter(Number.isFinite)
        expect(closes.length, `${t} was handed no candles`).toBeGreaterThanOrEqual(60)
        expect(closes.every(c => Math.abs(c - LEVEL[t]) <= 1), `${t} was handed another ticker's candles`).toBe(true)
      }, { timeout: 8000 })
    }
  }, 20000)

  test('CONTROL the trigger without the card rule is as wide as its text', () => {
    load(CARD, POPUP)
    const el = document.createElement('div')
    el.className = popup.trigger
    document.body.appendChild(el)
    expect(getComputedStyle(el).display).toBe('inline-block')
    el.remove()
  })
})
