// (2026-12-06, production BTCUSD on the owner's board) A currency pair's forming candle moves with its store.
//
// Measured: the day candle stood at 46,113.59 (the price the chart opened with) for minutes while every 5 s poll answered
// the moving live price (46,060.01) and the bar store held it. Two gates kept it off the screen:
//   1. the store's developing-bar paint returned early on `!liveUpdates`, and a pair is mounted with `liveUpdates` false
//      (it has no stock tick feed): only a NEW ROW repainted it (the 1m candle once a minute, the day candle never);
//   2. the extended-hours session preview froze every D/W/M candle at the stock market's 4 PM close (`sessionFreezeActive`)
//      every evening and all weekend.
// StockChart cannot be mounted cheaply in jsdom with the bar store on, so this reads SOURCE (as
// StockChart.tfNotCarried.rail.test.js does). The live check is the owner's board after the deploy.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const src = fs.readFileSync(path.join(HERE, 'StockChart.jsx'), 'utf8').replace(/\r\n/g, '\n')
const paintAt = src.indexOf('_storeDevPaintRef.current = (afterSetData = false) => {')
const paint = src.slice(paintAt, src.indexOf('\n  }\n', paintAt))

describe('a pair\'s forming candle is painted from the store', () => {
  it('the paint is found once', () => {
    expect(paintAt).toBeGreaterThan(0)
    expect(src.split('_storeDevPaintRef.current = (afterSetData = false) => {').length).toBe(2)
    expect(paint.length).toBeGreaterThan(1500)
  })
  it('the live gate is liveUpdates OR a round-the-clock symbol', () => {
    expect(src).toMatch(/const _storeLive = liveUpdates \|\| !!roundTheClockProp \|\| \(_ratioId && liveUpdatesProp\)\n/)
    expect(paint).toMatch(/\} else if \(!_storeLive\) \{\n\s+return/)
    expect(paint).not.toMatch(/!liveUpdates\b/)
    expect(paint).toMatch(/!cs\.heikinAshi && _storeLive\)/)
  })
  it('a pair is one by its symbol on every surface, with every hour shown; a frozen chart is not woken by it', () => {
    expect(src).toMatch(/const _pairId = !studyMode && typeof sym === 'string' && isPairShaped\(sym\)\n/)
    expect(src).toMatch(/const roundTheClock = roundTheClockProp \|\| _pairId\n/)
    expect(src).toMatch(/const forceExtendedHours = _pairId \? true : forceExtendedHoursProp\n/)
    expect(src).not.toMatch(/_storeLive = [^\n]*(_pairId|roundTheClock\b(?!Prop))/)
    // (review) the bar polls' pace and the page's session are the host's word too: a frozen chart is not polled live, and a
    // coin beside regular-hours stocks does not move their warms to the extended keys
    expect(src).toMatch(/\n {4}roundTheClock: roundTheClockProp,/)
    expect(src).toMatch(/const pageShowExtended = resolveShowExtended\(cs, forceExtendedHoursProp\)\n/)
    expect(src).toMatch(/setPrefetchShowExtended\(pageShowExtended\)/)
    expect(src).not.toMatch(/setPrefetchShowExtended\(showExtended\)/)
  })
  it('the session preview (the 4 PM freeze, the ext candle, the Pre/Post tags) never runs for a pair', () => {
    expect(src).toMatch(/const _sessionActive = sessionView != null && _isDWM && !roundTheClock\n/)
    for (const f of ['sessionCandleActive', 'sessionFreezeActive', 'sessionTagsActive']) {
      expect(src).toMatch(new RegExp(`const ${f} = _sessionActive && `))
    }
  })
  it('the resting legend reads the volume of the bar it reads the prices of (2026-12-24: 4.6M beside an axis at 7.37M)', () => {
    const at = src.indexOf('const computeLatestCrosshair')
    const fn = src.slice(at, at + 6000)
    expect(at).toBeGreaterThan(0)
    expect(fn).toMatch(/let c = last\.c, vol = last\.v\n/)
    expect(fn).toMatch(/o = lb\.open; h = lb\.high; l = lb\.low; c = lb\.close\n\s+if \(!LEGACY_LIVE && lb\.volume > 0\) vol = lb\.volume/)
    expect(fn.split('vol = last.v').length).toBe(2)
  })
  it('CONTROL: a stock keeps its gates (the SSE subscription still follows liveUpdates alone)', () => {
    expect(src).toMatch(/useChartRealtimePrices\(liveUpdates && sym \? \[sym\] : \[\]/)
  })
})
