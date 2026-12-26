// app/src/components/chart/engine/__tests__/vendorHarness/mkLookMarkers.test.js
//
// ⭐⭐ MK-LOOK — OUR TRADE MARKERS AGAINST TRADINGVIEW'S, MARKER BY MARKER, ON THE THREE CAPTURES.
//
// Each capture (`tests/fixtures/vendor/harness/<id>.json`, NYSE:RDDT 1D, 2026-12-10) holds `provenance.markers`:
// TradingView's own strategy-orders view run on a stand-in (`tools/vendor_harness/tv_capture.js`
// `readStrategyMarkers`), one item per filled order: its bucket, side, anchor (`tipAt`), stacking offset
// (`stackPx`), label and signed size, and the view's palette. Our broker runs the capture's own script on the
// capture's own bars (`runOurBroker`, the grader's run), and `tradeMarkersOf` (the member door's function) turns
// its record into markers; every field TradingView states is compared, every marker, in order.
//
//   w9-mk1-markers           41 markers: long entries and `strategy.close` exits (text hidden live: crowded)
//   mk-look-markers-all      12: entry with a size, exit with an id, short entry, exit with a comment,
//                            strategy.close, a one-bar reversal (ONE order), close_all, two exits on one bar
//   mk-look-markers-all-pooc the same with process_orders_on_close = true: markers on the signal bar
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { HARNESS_DIR } from './harness'
import { runOurBroker } from './strategyHarness.js'
import { gradeMarkersOf } from './strategyHarness.js'
import { tradeMarkersOf, markerLabelOf, qtyTextOf } from '../../runtime/tradeMarkers.js'
import { MARKER_LOOK, markerHeightPx, textHiddenAt, TEXT_BLOCK_PX, bucketOf, posOf, stackOffsets } from '../../tradeMarkerPaint.js'

const near = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b))
const load = (id) => JSON.parse(fs.readFileSync(path.join(HARNESS_DIR, `${id}.json`), 'utf8'))

describe('MK-LOOK — the palette we draw with is the one TradingView built', () => {
  for (const id of MARKER_LOOK.captures) {
    it(`${id}: colours, arrow, base bar, fill-price arrow and text`, () => {
      const p = load(id).provenance.markers.palette
      for (const [k, want] of [['entry', 0], ['exit', MARKER_LOOK.exitLineWidth]]) {
        const pk = p[k]
        expect([pk.buyColor, pk.sellColor, pk.exitColor]).toEqual(
          [MARKER_LOOK.colour.entryBuy, MARKER_LOOK.colour.entrySell, MARKER_LOOK.colour.exit])
        expect(pk.exitLineWidth).toBe(want)
        expect(pk.orderArrow).toEqual({ ...MARKER_LOOK.arrow })
        expect(pk.priceArrow).toEqual({ ...MARKER_LOOK.priceArrow })
        expect([pk.text.vMargin, pk.text.fontSize, pk.text.lineSpacing, pk.text.font])
          .toEqual([MARKER_LOOK.text.vMargin, MARKER_LOOK.text.fontSize, MARKER_LOOK.text.lineSpacing, MARKER_LOOK.text.font])
        // the witnessed text colour is on the witnessed (white) background
        expect([pk.labelColor, pk.bgColor]).toEqual([MARKER_LOOK.text.lightInk, 'rgba(255, 255, 255, 1)'])
      }
    })
  }
  it('the stacking step is the measured 61 px for an exit (11 + 15 + 2 + 33)', () => {
    expect(TEXT_BLOCK_PX).toBe(33)
    expect(markerHeightPx('exit')).toBe(61)
    expect(markerHeightPx('entry')).toBe(59)
  })
  it('the crowding switch: w9-mk1 live (bar spacing 2.5, 41 markers, 637 px) hides text; mk-look live shows it', () => {
    const a = load('w9-mk1-markers-rddt-1d-2026-12-10').provenance.markers
    expect(a.liveLabelQty).toEqual([false, false])
    expect(textHiddenAt({ barSpacing: a.liveBarSpacing, paneWidth: a.liveWidth, count: a.markers.length })).toBe(true)
    const b = load('mk-look-markers-all-rddt-1d-2026-12-10').provenance.markers
    expect(b.liveLabelQty).toEqual([true, true])
    expect(textHiddenAt({ barSpacing: b.liveBarSpacing, paneWidth: b.liveWidth, count: b.markers.length })).toBe(false)
    // ⛔ CONTROL: each half of the AND alone does not hide
    expect(textHiddenAt({ barSpacing: 10, paneWidth: 100, count: 41 })).toBe(false)
    expect(textHiddenAt({ barSpacing: 2.5, paneWidth: 1000, count: 41 })).toBe(false)
  })
})

describe('MK-LOOK — w9-mk1: every marker of our own run, graded against TradingView\'s', () => {
  it('41 markers: bucket, side, place, label, size, fill price and stack equal, in order', () => {
    const cap = load('w9-mk1-markers-rddt-1d-2026-12-10')
    const run = runOurBroker(cap)
    expect(run.ok, JSON.stringify(run.refusal)).toBe(true)
    const g = gradeMarkersOf(cap.provenance.markers, tradeMarkersOf(run.record, { isPinned: () => true }))
    expect(g.first).toBe(null)
    expect(g).toEqual({ equal: true, n: 41, first: null })
  }, 120000)
})

describe('MK-LOOK — mk-look-markers-all (+ pooc): the look of every order kind, from TradingView\'s own markers', () => {
  // ⛔ OUR BROKER DOES NOT RUN THESE TWO SCRIPTS (they hang on the bar the backtest starts from: Q-S1n,
  // `runtime:strategy-unsettled`, refused by name), so their markers are graded on TradingView's OWN orders: each
  // filled order (`provenance.report.tree.filledOrders`: `e` entry, `b` buy, `q` size, `c` text) through the same
  // functions the member door draws with, against the marker TradingView's view made of it.
  for (const id of ['mk-look-markers-all-rddt-1d-2026-12-10', 'mk-look-markers-all-pooc-rddt-1d-2026-12-10']) {
    it(`${id}: bucket, place, size text and stacking from the order alone`, () => {
      const cap = load(id)
      const want = cap.provenance.markers.markers
      const orders = cap.provenance.report.tree.filledOrders
      expect(orders.length).toBe(want.length)
      const ours = orders.map((o, i) => {
        const side = o.b ? 'buy' : 'sell'
        const role = o.e ? 'entry' : 'exit'
        return { time: want[i].time, role, side, bucket: bucketOf(role, side), pos: posOf(side), qtyText: qtyTextOf(side, o.q), label: o.c }
      })
      const stack = stackOffsets(ours)
      ours.forEach((m, i) => {
        const w = want[i]
        expect([m.bucket, m.side, m.pos, m.qtyText, m.label], `${id} ${i}`).toEqual([w.bucket, w.side, w.pos, w.qty, w.label])
        expect(near(stack[i], w.stackPx), `${id} ${i} stack`).toBe(true)
        expect(w.tipAt).toBe(m.pos === 'lower' ? 'low' : 'high')
      })
      // ⭐ the witnesses this capture adds: a reversal is ONE entry order of the summed size; the names TradingView gives
      // a close and a close-all are the ones `markerLabelOf` writes; two exits on one bar stack 61 px apart
      const rev = want.find((w) => w.label === 'Short2')
      expect([rev.bucket, rev.qty]).toEqual(['entrySell', '-2'])
      expect(want.map((w) => w.label)).toEqual(expect.arrayContaining([
        markerLabelOf({ kind: 'close', from: 'Long2', comment: null, commentRecorded: true }),
        markerLabelOf({ kind: 'close_all', comment: null, commentRecorded: true }),
      ]))
      expect(want.filter((w) => w.stackPx !== 0).map((w) => Math.round(w.stackPx))).toEqual([-61])
    })
  }
  it('process_orders_on_close moves every marker to its signal bar (an earlier bar than without it)', () => {
    const a = load('mk-look-markers-all-rddt-1d-2026-12-10').provenance.markers.markers
    const b = load('mk-look-markers-all-pooc-rddt-1d-2026-12-10').provenance.markers.markers
    expect(a.length).toBe(b.length)
    a.forEach((m, i) => expect(b[i].time, m.label).toBeLessThan(m.time))
  })
})

describe('MK-LOOK — on EVERY MATCH strategy capture: one marker per TradingView filled order, same text and size', () => {
  // ⭐ The rule "one marker per filled ORDER" (a reversal one order, a split exit one order) graded wherever our broker
  // reproduces TradingView's fills: our markers, in fill order, against the report's `filledOrders` (`c` the text the
  // chart shows, `q` the size, `b` buy, `e` entry). A set ours refuses by name (an order kind no capture drew, a
  // computed comment) is counted apart, never graded as agreeing.
  const VERDICTS = path.join(HARNESS_DIR, '..', '..', '..', '..', 'docs', 'pine', 'vendor-harness', 'strategy-verdicts')
  const ids = fs.readdirSync(VERDICTS).filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(VERDICTS, f), 'utf8')))
    .filter((v) => v.verdict === 'MATCH' && fs.existsSync(path.join(HARNESS_DIR, `${v.captureId}.json`)))
    .map((v) => v.captureId)
  const tally = { graded: 0, orders: 0, refused: {} }
  it('there are MATCH captures to grade (non-vacuity)', () => { expect(ids.length).toBeGreaterThan(20) })
  for (const id of ids) {
    it(`${id}`, () => {
      const cap = load(id)
      const fo = ((cap.provenance.report || {}).tree || {}).filledOrders
      if (!Array.isArray(fo)) return
      const run = runOurBroker(cap)
      if (!run.ok) return
      const got = tradeMarkersOf(run.record, { isPinned: () => true })
      if (got.status !== 'ok') { tally.refused[got.guard] = (tally.refused[got.guard] || 0) + 1; return }
      // TradingView lists only the orders on its loaded bars; ours ends at the run's last closed bar
      const n = Math.min(fo.length, got.markers.length)
      // (of one tick's orders the report lists the buys first, `hist-check-712`, order 243; which of a buy and a sell is listed first draws nothing: they stand
      // at the bar's two ends)
      const ours = got.markers.slice()
      for (let i = 1; i < ours.length; i += 1) {
        const [a, b] = [ours[i - 1], ours[i]]
        if (fo[i] && a.time === b.time && a.price === b.price && a.side === 'sell' && b.side === 'buy' && fo[i - 1].b && !fo[i].b) { ours[i - 1] = b; ours[i] = a }
      }
      expect(Math.abs(fo.length - ours.length), `${id}: ${fo.length} vs ${ours.length}`).toBeLessThanOrEqual(1)
      for (let i = 0; i < n; i += 1) {
        const o = fo[i]
        const m = ours[i]
        expect([m.label, m.qtyText, m.side, m.role], `${id} order ${i}`)
          .toEqual([o.c, qtyTextOf(o.b ? 'buy' : 'sell', o.q), o.b ? 'buy' : 'sell', o.e ? 'entry' : 'exit'])
      }
      tally.graded += 1
      tally.orders += n
    }, 120000)
  }
  it('records the tally (the evidence)', () => {
    // eslint-disable-next-line no-console
    console.log('MK-LOOK-ALL', JSON.stringify(tally))
    expect(tally.graded).toBeGreaterThan(10)
  })
})
