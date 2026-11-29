// (review of #3141, F1) THE PRESS'S FRESHENER (#3082) BRINGS THE STALE SHADOW CURRENT AS A SYNCHRONOUS PASS. It runs the
// shadow's waiting re-render inside flushSync and decides at once on the shadow's report, so that re-render must run
// inside chart/boardVisibility `runSyncPass`: StockChart then never splits it (StockChart.splitHidden H6), and the report
// the decision reads is in the same task.
//   F1 the freshener's flush runs inside a synchronous pass (syncPassRunning() is true for it), and only for it
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook } from '@testing-library/react'

const seen = vi.hoisted(() => ({ flushes: [] }))
vi.mock('./boardVisibility', async (orig) => {
  const m = await orig()
  return {
    ...m,
    hasPendingCurrent: () => true,
    flushCurrentNow: () => { seen.flushes.push(m.syncPassRunning()); return 1 },
  }
})
vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { fn(); return () => false } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))

const { useDoubleBuffer } = await import('./useDoubleBuffer')
const { freshenForFlip } = await import('./flipReady')
const { syncPassRunning } = await import('./boardVisibility')

const settings = { look: 1 }
const meta = () => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 })
let panes
const base = (member) => ({ eligible: true, sym: 'AAA', tf: 'D', tfBar: ['60', 'D', 'W'], settings, cutoff: null, scope: {}, member, parentVis: null, panes: () => panes, layerEls: () => [] })

beforeEach(() => {
  seen.flushes.length = 0
  panes = [0, 1].map(() => { const p = { m: meta(), focus: () => {} }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
})
afterEach(() => { vi.useRealTimers() })

describe('the freshener flush is a synchronous pass', () => {
  it('F1 its flush runs inside runSyncPass, and nothing else is one', () => {
    const member = {}
    const h = renderHook((p) => useDoubleBuffer(p), { initialProps: base(member) })
    expect(syncPassRunning()).toBe(false)
    expect(freshenForFlip(member, 'BBB'), 'NON-VACUITY: the freshener ran its flush').toBe(true)
    expect(seen.flushes).toEqual([true])
    expect(syncPassRunning(), 'the synchronous pass leaked past the freshener').toBe(false)
    h.unmount()
  })
})
