// (2026-12-28, `uct.press.tfUnsplit`) WHAT BOUNDS A TIMEFRAME LAYER'S UNSPLIT PASS (./tfUnsplit.js). The pass itself: StockChart.splitHidden
// H11 and H12, ChartPane.pressCommits PC4. The mark's writer: useDoubleBuffer.tfIntent I10 and I11.
//   U1 however deep the layer, at a view up to 500 bars wide a line is handed at most TF_UNSPLIT_MAX_ROWS rows: the depth never
//      decides it. A wider view, or the window off, can hand more, and is refused
//   U2 the mark answers for its row (any letter case), for its time and up to the row limit, and for no layer without one
import { describe, it, expect } from 'vitest'
import { plotWindowRows, plotWindowStart } from './engine/plotWindow'
import { tfAimNow, TF_UNSPLIT_MAX_ROWS } from './tfUnsplit'

describe('what bounds a timeframe layer drawn unsplit', () => {
  const handed = (n, span) => n - plotWindowStart(n, plotWindowRows(span, span))
  it('U1 the rows a line is handed do not follow the depth of the layer', () => {
    let most = 0
    for (let n = 1; n <= 45000; n += 37) for (const span of [60, 160, 300, 500]) most = Math.max(most, handed(n, span))
    expect(most).toBeLessThanOrEqual(TF_UNSPLIT_MAX_ROWS)
    expect(most, 'NON-VACUITY: the limit is not far above what is handed').toBeGreaterThan(TF_UNSPLIT_MAX_ROWS - 100)
    expect(handed(40000, 2000), 'CONTROL: a very wide view hands more').toBeGreaterThan(TF_UNSPLIT_MAX_ROWS)
  })
  it('U2 the mark is for its row, its time and up to the row limit', () => {
    const vis = { tfAim: { sym: 'AAA', tf: '60', until: performance.now() + 60000 } }
    expect(tfAimNow(vis, 'aaa', 60, TF_UNSPLIT_MAX_ROWS)).toBe(true)
    expect(tfAimNow(vis, 'AAA', '60', TF_UNSPLIT_MAX_ROWS + 1)).toBe(false)
    expect(tfAimNow(vis, 'BBB', '60', 10)).toBe(false)
    expect(tfAimNow(vis, 'AAA', 'D', 10)).toBe(false)
    expect(tfAimNow({ tfAim: { ...vis.tfAim, until: performance.now() - 1 } }, 'AAA', '60', 10)).toBe(false)
    for (const none of [null, {}, { tfAim: null }]) expect(tfAimNow(none, 'AAA', '60', 10)).toBe(false)
  })
})
