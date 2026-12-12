// The two facts only StockChart supplies (2026-12-12): the object layer's watcher follows the series its drawings are placed
// by, read on every paint, and what it calls is the same-frame `repaint`, not the next-frame `invalidate`.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const SRC = readFileSync(path.join(process.cwd(), 'src/components/StockChart.jsx'), 'utf8').replace(/\r\n/g, '\n')

describe('StockChart wires the price-scale watcher', () => {
  it('follows the host the drawings are placed by, repaints in the same frame, and lets go on clear', () => {
    const mapping = SRC.slice(SRC.indexOf('maps = drawingMaps(mine, series, rectOf)'), SRC.indexOf('priceToY: maps.own.toY'))
    expect(mapping).toMatch(/\n\s+scaleWatch\.follow\(\.\.\.maps\.follow\)\n/)
    expect(SRC).toMatch(/createScaleWatch\(\(\) => \{ if \(layer\) layer\.repaint\(\) \}, chart\)/)
    expect(SRC).toMatch(/onClear: scaleWatch\.stop,/)
  })
  it('an indicator that only draws is placed by its own pane\'s series, and its pane is known to the arrangement', () => {
    expect(SRC).toMatch(/const anchor = mine\.length \? null : engineRef\.current\?\.binder\?\.drawingAnchorOf\?\.\(/)
    expect(SRC).toMatch(/if \(anchor\) mine\.push\(\{ instanceId: inst\.instanceId, series: anchor \}\)/)
    // its name is pinned in that pane: the row is hidden where nothing of its indicator drew
    expect(SRC).toMatch(/rendererPaneIndexOf\(key,\n\s+engineRef\.current && engineRef\.current\.binder \? engineRef\.current\.binder\.paneBindings\(\) : null,/)
    expect(SRC).toMatch(/const only = hit \? hit\.series : engineRef\.current\.binder\.drawingAnchorOf\(key\)/)
  })
})
