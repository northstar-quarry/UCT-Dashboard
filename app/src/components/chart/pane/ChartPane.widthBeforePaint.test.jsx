// app/src/components/chart/pane/ChartPane.widthBeforePaint.test.jsx
//
// (2026-11-29, the cold first open: lane diag 46332266956) THE HEADER'S FIT IS FINISHED IN THE MOUNT'S OWN COMMIT CHAIN. The
// pane's width was read in a passive effect: the header painted at the unmeasured full row, then the width landed in a later
// task and the ladder re-climbed (13-20 ms of forced layout per level) after that paint, a header jump on every cold open.
// Browser-shaped, outside act: a real createRoot render on React's own scheduler. The mount's commit runs in one
// scheduler task; a state set in a LAYOUT effect renders synchronously inside it, before the task returns (before the
// browser can paint); a state set in a PASSIVE effect renders in a later task. As in the browser (the header's forced
// layouts make the commit long), the commit takes longer than the scheduler's 5 ms slice, so the scheduler yields after
// it: "the paint" is the first macrotask queued from inside the commit. The ResizeObserver never calls back, so the first
// width can only come from the mount itself.
//   W1 at the paint, the ladder has settled AT THE PANE'S MEASURED WIDTH (the memory holds it at 466) and the header
//      shows that level
//   W2 nothing after the paint reads the row again or moves the level
//   W3 no clip answer is read at an unknown width (the ladder waits for the mount's measure: a fit at width null was a whole
//      climb of forced layouts thrown away)
import { useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { vi, test, expect, beforeAll, afterAll } from 'vitest'

vi.mock('../../StockChart', () => ({ default: () => <div /> }))
vi.mock('../SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return {
    default: forwardRef(({ displayLabel }, ref) => {
      useImperativeHandle(ref, () => ({ openWith: () => {} }))
      return <span data-testid="sym-label">{displayLabel}</span>
    }),
  }
})
vi.mock('../ChartSettingsModal', () => ({ default: () => null }))
vi.mock('../../../pages/charts/widgets/ChartMarketClock', () => ({ default: () => <span data-testid="market-clock">10:00:05</span> }))
vi.mock('../../../pages/charts/widgets/ChartDayGain', () => ({ default: () => <span data-testid="day-gain">+1.23</span> }))
vi.mock('../../../pages/charts/widgets/TimeframeMenu', () => ({ default: () => <div /> }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, loading: false }) }))
vi.mock('../../../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => ({ name: 'Zed Corp' }) }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))
vi.mock('../../../utils/extSession', () => ({ getExtSessionCached: () => ({ session: 'post' }) }))

import ChartPane, { __ladderFitsForTests } from './ChartPane'
import { uctHeaderZoom } from '../../../pages/charts/uctHeaderSlot'

const F = __ladderFitsForTests()
// (owner 12-01) a board pane's header is drawn zoomed (default text size: 0.88), so its fits are keyed on the width in
// HEADER units: the 466 px pane is a 530-unit header row
const HW = Math.round(466 / uctHeaderZoom(1))
const READS = { n: 0 }
const restore = []
let actEnv
beforeAll(() => {
  actEnv = globalThis.IS_REACT_ACT_ENVIRONMENT
  globalThis.IS_REACT_ACT_ENVIRONMENT = false
  globalThis.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} }   // never calls back
  const sw = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollWidth')
  // the row clips while it shows the clock (shed at level 1): the fit settles at 1
  Object.defineProperty(Element.prototype, 'scrollWidth', { configurable: true, get() { READS.n++; return this.querySelector?.('[data-testid="market-clock"]') ? 1000 : sw.get.call(this) } })
  const gb = Element.prototype.getBoundingClientRect
  Element.prototype.getBoundingClientRect = function () { return { x: 0, y: 0, top: 0, left: 0, right: 466, bottom: 300, width: 466, height: 300 } }
  restore.push(() => Object.defineProperty(Element.prototype, 'scrollWidth', sw), () => { Element.prototype.getBoundingClientRect = gb })
})
afterAll(() => { restore.forEach((f) => f()); globalThis.IS_REACT_ACT_ENVIRONMENT = actEnv })

// a sibling after the pane: its layout effect runs after the pane's in the mount commit; it makes the commit long (as the
// header's forced layouts do) and queues "the paint" (the scheduler's own macrotask kind)
const macrotask = typeof globalThis.setImmediate === 'function' ? (f) => globalThis.setImmediate(f) : (f) => setTimeout(f, 0)
function PaintProbe({ onPaint }) {
  useLayoutEffect(() => {
    const t = performance.now()
    while (performance.now() - t < 12) { /* a long commit */ }
    macrotask(onPaint)
  }, [])   // eslint-disable-line react-hooks/exhaustive-deps
  return null
}

test('W1/W2 the fit is settled at the measured width before the paint, and nothing re-fits after it', async () => {
  F.clear()
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  READS.n = 0
  let atPaint = null
  const painted = new Promise((resolve) => {
    root.render(
      <>
        <ChartPane chartId="wbp" tf="D" sym="ZZZQ" onSymbolChange={() => {}} onTfChange={() => {}} slots={{ identityDragClass: 'drag' }} stored={{ header: { titleMode: 'both' } }} />
        <PaintProbe onPaint={() => { atPaint = { reads: READS.n, fit: F.at('wbp', HW, 'ZZZQ', 'both'), clock: !!host.querySelector('[data-testid="market-clock"]') }; resolve() }} />
      </>,
    )
  })
  await painted
  expect(atPaint.reads, 'NON-VACUITY: the mount read the row').toBeGreaterThan(0)
  expect(atPaint.fit, 'the ladder had not settled at the pane width when the browser could paint').toBe(1)
  expect(atPaint.clock, 'the painted header is not the fitted one').toBe(false)
  expect(F.clipKeys().filter((k) => k.startsWith('wbp|null|')), 'a row read at an unmeasured width').toEqual([])
  expect(F.clipKeys().some((k) => k.startsWith(`wbp|${HW}|`)), 'NON-VACUITY: the row was read at the pane width').toBe(true)
  await new Promise((r) => setTimeout(r, 50))   // the passive effects and any later work
  expect(READS.n - atPaint.reads, 'the row was read again after the paint (a second fit)').toBe(0)
  expect(host.querySelector('[data-testid="market-clock"]')).toBeNull()
  root.unmount()
  host.remove()
})
