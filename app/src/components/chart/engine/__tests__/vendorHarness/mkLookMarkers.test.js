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
import { tradeMarkersOf } from '../../runtime/tradeMarkers.js'
import { MARKER_LOOK, markerHeightPx, textHiddenAt, TEXT_BLOCK_PX } from '../../tradeMarkerPaint.js'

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

describe('MK-LOOK — every marker, graded against the capture', () => {
  for (const id of MARKER_LOOK.captures) {
    it(`${id}: one marker per filled order, each field equal`, () => {
      const cap = load(id)
      const want = cap.provenance.markers
      expect(want.status).toBe('ok')
      expect(want.dropped).toEqual([])
      const run = runOurBroker(cap)
      expect(run.ok, JSON.stringify(run.refusal)).toBe(true)
      const got = tradeMarkersOf(run.record, { isPinned: () => true })
      expect(got.status, JSON.stringify(got)).toBe('ok')
      expect(got.markers.length).toBe(want.markers.length)
      // ⛔ NON-VACUITY: the captures between them hold every bucket, both sides of each, and a stack
      if (id.startsWith('mk-look')) {
        expect(new Set(want.markers.map((m) => `${m.bucket}|${m.side}`))).toEqual(new Set(['entryBuy|buy', 'entrySell|sell', 'exit|sell', 'exit|buy']))
        expect(want.markers.some((m) => m.stackPx !== 0)).toBe(true)
      }
      want.markers.forEach((w, i) => {
        const g = got.markers[i]
        const at = `${id} marker ${i} (${w.label})`
        expect(g.time, at).toBe(w.time)
        expect([g.bucket, g.side, g.pos, g.label, g.qtyText], at).toEqual([w.bucket, w.side, w.pos, w.label, w.qty])
        expect(near(g.price, w.fillPrice), `${at}: fill ${g.price} vs ${w.fillPrice}`).toBe(true)
        expect(near(g.stackPx, w.stackPx), `${at}: stack ${g.stackPx} vs ${w.stackPx}`).toBe(true)
        // the anchor: a buy's tip at the bar's low, a sell's at its high (`tipAt`, read off TradingView's view)
        expect(w.tipAt, at).toBe(g.pos === 'lower' ? 'low' : 'high')
      })
    }, 120000)
  }
  it('process_orders_on_close moves every marker to its signal bar (an earlier bar than without it)', () => {
    const a = load('mk-look-markers-all-rddt-1d-2026-12-10').provenance.markers.markers
    const b = load('mk-look-markers-all-pooc-rddt-1d-2026-12-10').provenance.markers.markers
    expect(a.length).toBe(b.length)
    a.forEach((m, i) => expect(b[i].time, m.label).toBeLessThan(m.time))
  })
})
