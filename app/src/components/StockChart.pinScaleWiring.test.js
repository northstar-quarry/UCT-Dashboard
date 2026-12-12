// app/src/components/StockChart.pinScaleWiring.test.js
//
// PIN TO SCALE (2026-11-26): the two facts only StockChart can supply. `placement.pinScale.test.js` proves the
// placement and `objectPriceHost` on a real chart; this pins that the chart actually WIRES them:
//   1. the object layer's `priceToY` maps through `drawingMaps(...)` (labels and dots on a pinned instance's own
//      scale), never straight through the candle series;
//   2. the placement context carries `mainScaleMargins` from `_mainMargins` (the "No scale" band is the candles').

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const SRC = readFileSync(path.join(process.cwd(), 'src/components/StockChart.jsx'), 'utf8')

describe('StockChart wires Pin to scale', () => {
  it('the object layer maps prices through the instance\'s own scale host', () => {
    expect(SRC).toMatch(/maps = drawingMaps\(mine, series, rectOf\)/)   // (12-12) which asks `objectPriceHost` first
    expect(SRC).toMatch(/priceToY: maps\.own\.toY,/)
    expect(SRC).not.toMatch(/priceToY: \(p\) => series\.priceToCoordinate\(p\)/)
  })

  it('the placement context carries the candles\' layout margins', () => {
    // (12-01) the bottom is `_priceBottomOverride`: the member's own bottom margin, else the volume-pane gap as before
    expect(SRC).toMatch(/mainScaleMargins: _mainMargins\(paneLayout, priceScaleTopMargin, _priceBottomOverride\)/)
    expect(SRC).toMatch(/const _priceBottomOverride = _memberBotM \?\? \(volumePaneExists \? priceScaleBottomMargin : null\)/)
  })
})
