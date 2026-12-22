// app/src/components/chart/engine/__tests__/vendorHarness/vendorHarness.showLast.test.js
//
// ─── `show_last` AGAINST TRADINGVIEW'S OWN RECORD OF IT (pine/show-last-drawn) ──────────────────────────────────
//
// Twelve committed captures (five scripts) hold a `plot` or a `plotshape` written with `show_last`. Each records
// two things about it, and this file holds the member door's document to both (four of the five scripts are served;
// the fifth is refused for its request and is here for TradingView's record only):
//
//   1. THE WINDOW. TradingView's study state carries `showLast: N` on exactly the plots written with it (in
//      `styles` for a literal, in `styleState` for one a setting decides, at the capture's settings). The rows this
//      engine carries a window on must be as many, with the same numbers.
//   2. THE VALUES ARE EVERY BAR'S. The captured series of such a plot has a value on bars far outside its window
//      (position-size-calculator: 632 and 1,800 bars valued under `show_last = 20`). So `show_last` limits the
//      DRAWING and never the series: the column, the legend, a scan and an alert keep reading every bar.
//
// ⛔ NOT WITNESSED HERE: the pixels. A capture records values and style state, not the canvas, so "only the last N
// bars are drawn" is pinned by Pine's documented behaviour and by the same rule a paint draws by (captured), in
// `showLastDrawn.test.js`. A capture of the drawing itself is still wanted.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { memberPaneDefinition } from '../../../builder/memberPane/memberPaneDefinition'
import { loadCapture, HARNESS_DIR } from './harness'
import { runOurSide } from './ourSide'
import { compareCapture } from '../../../../../../../tools/vendor_harness/compare.mjs'

const DIR = path.resolve(process.cwd(), '..', 'tests', 'fixtures', 'vendor', 'harness')
const CAPTURES = [
  ['keltner-center-of-gravity-channel-rddt-1d-2026-09-30', [20]],
  ['keltner-center-of-gravity-channel-spy-1d-2026-10-03', [20]],
  ['liquidation-levels-rddt-1d-2026-09-28', Array(10).fill(1)],
  ['liquidation-levels-spy-1d-2026-10-03', Array(10).fill(1)],
  ['opening-range-initial-balance-opening-price-rddt-1d-2026-10-02', Array(7).fill(1)],
  ['opening-range-initial-balance-opening-price-rddt-1d-2026-11-15', Array(7).fill(1)],
  ['opening-range-initial-balance-opening-price-spy-1d-2026-10-03', Array(7).fill(1)],
  ['opening-range-initial-balance-opening-price-spy-1d-2026-11-15', Array(7).fill(1)],
  ['position-size-calculator-rddt-1d-2026-09-28', [20, 20, 20]],
  ['position-size-calculator-spy-1d-2026-10-03', [20, 20, 20]],
  ['previous-n-daysweeksmonths-high-low-rddt-1d-2026-11-14', Array(6).fill(50)],
  ['previous-n-daysweeksmonths-high-low-spy-1d-2026-11-14', Array(6).fill(50)],
]
/** Refused at the door today (its request is not one this engine serves): a witness of the record, not of a drawing. */
const NOT_SERVED = ['previous-n-daysweeksmonths-high-low']
const load = (id) => JSON.parse(fs.readFileSync(path.join(DIR, `${id}.json`), 'utf8'))

/** TradingView's own windows: every `showLast` its study state records, by plot id. */
function capturedWindows(capture) {
  const byPlot = new Map()
  for (const block of [capture.study.styles, capture.study.styleState]) {
    for (const [id, st] of Object.entries(block || {})) {
      if (st && Number.isInteger(st.showLast)) byPlot.set(id, st.showLast)
    }
  }
  return byPlot
}

describe('the windows this engine carries are the windows TradingView records', () => {
  for (const [id, expected] of CAPTURES) {
    it(id, () => {
      const capture = load(id)
      const theirs = [...capturedWindows(capture).values()].sort((a, b) => a - b)
      // the table above is the capture's own, read here and not trusted
      expect(theirs).toEqual([...expected].sort((a, b) => a - b))
      // the member door's own answer: the document a chart draws
      const d = memberPaneDefinition({ source: capture.source.text, id: 'u_member-pane-showlast', name: 'show last' })
      if (NOT_SERVED.some((slug) => id.startsWith(slug))) {
        // nothing is drawn for this script, so there is no window to compare; the day it is served this line goes red
        // and the comparison below applies to it
        expect(d.ok).toBe(false)
        return
      }
      expect(d.ok, d.reason).toBe(true)
      const ours = (d.definition.plots || []).filter((p) => Number.isInteger(p.showLast)).map((p) => p.showLast).sort((a, b) => a - b)
      expect(ours).toEqual(theirs)
    })
  }
})

describe('a windowed plot keeps a value on every bar in TradingView\'s own series', () => {
  for (const id of ['position-size-calculator-rddt-1d-2026-09-28', 'position-size-calculator-spy-1d-2026-10-03']) {
    it(`${id}: three plots under show_last = 20, each valued on every captured bar`, () => {
      const capture = load(id)
      const { fields, rows } = capture.plotValues
      const windows = capturedWindows(capture)
      expect(windows.size).toBe(3)
      expect(rows.length).toBeGreaterThan(600)
      for (const plotId of windows.keys()) {
        const at = fields.indexOf(plotId)
        expect(at).toBeGreaterThan(0)
        const valued = rows.filter((r) => typeof r[at] === 'number' && Number.isFinite(r[at])).length
        expect(valued).toBe(rows.length)
        // and far outside the window: the first bar
        expect(Number.isFinite(rows[0][at])).toBe(true)
      }
    })
  }
})

describe('the grade: a colour before the window is nobody\'s drawing, a colour inside it is compared', () => {
  // TradingView's study data holds the series before its window, colours included; this engine's renderer is handed no
  // point before the window. The harness reads our colours off what the renderer was handed, so before the window
  // there is no reading on our side to compare (`ourSide.js`, beside the displacement rule). ⚰️ Read as "ours none",
  // these four captures graded DIVERGE on every bar before the window with every value right.
  for (const id of ['position-size-calculator-rddt-1d-2026-09-28', 'position-size-calculator-spy-1d-2026-10-03',
    'liquidation-levels-rddt-1d-2026-09-28', 'liquidation-levels-spy-1d-2026-10-03']) {
    it(`${id}: MATCH, as it graded before the window was drawn`, () => {
      const { capture } = loadCapture(path.join(HARNESS_DIR, `${id}.json`))
      const r = compareCapture(capture, runOurSide(capture))
      expect(r.plots.filter((p) => p.verdict === 'DIVERGE').map((p) => `${p.title}: ${p.reason}`)).toEqual([])
      expect(r.verdict).toBe('MATCH')
    })
  }
})
