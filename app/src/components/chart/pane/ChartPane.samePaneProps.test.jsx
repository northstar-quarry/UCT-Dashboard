// ⚡ (2026-11-30, the 40 ms flip program) A chart pane renders when what it is asked for changes (samePaneProps.js).
// ChartWidget hands every double-buffer layer's pane fresh `stockChartProps` / `slots` literals on every render; equal
// in structure, they no longer render the pane. A changed value, a new callback, or a slot element with a changed prop
// still does.
//   S1 fresh literals of the same structure (objects, arrays, JSX, the same callbacks): no render
//   S2 a changed value inside stockChartProps: a render
//   S3 a new inline callback inside stockChartProps: a render
//   S4 a slot element with a changed prop, a different element type, a different key: a render each
//   S5 any other prop by identity (a new `stored` object of the same content): a render
// The counter: the pane's SymbolSearch (mocked) renders once per pane render.
import { render, cleanup } from '@testing-library/react'
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'
import { sameStructure } from './samePaneProps'

const search = vi.hoisted(() => ({ n: 0 }))
vi.mock('../SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return { default: forwardRef((p, ref) => { search.n += 1; useImperativeHandle(ref, () => ({ openWith: () => {} })); return <span /> }) }
})
vi.mock('../barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../StockChart', () => ({ default: () => <div data-testid="chart" /> }))
vi.mock('../ChartSettingsModal', () => ({ default: () => null }))
vi.mock('../../../pages/charts/widgets/ChartMarketClock', () => ({ default: () => <span /> }))
vi.mock('../../../pages/charts/widgets/ChartDayGain', () => ({ default: () => <span /> }))
vi.mock('../../../pages/charts/widgets/TimeframeMenu', () => ({ default: () => <div /> }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, loading: false }) }))
vi.mock('../../../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))
vi.mock('../../../utils/extSession', () => ({ getExtSessionCached: () => ({ session: 'post' }) }))

import ChartPane from './ChartPane'

function Nav({ nav }) { return <i>{nav}</i> }
function Cue({ sym }) { return <b>{sym}</b> }
const onTfChange = () => {}
const onSymbolChange = () => {}
const onRange = () => {}
const stored = { chartType: 'candles' }

/** What ChartWidget's renderPane builds: fresh literals every call. */
const pane = ({ wmX = 10, range = onRange, navLabel = 'n', cueType = Cue, cueKey = 'c', st = stored } = {}) => (
  <ChartPane
    sym="AAPL" tf="D" onTfChange={onTfChange} onSymbolChange={onSymbolChange} stored={st}
    stockChartProps={{ watermarkX: wmX, onTimeRangeChange: range, tfBarCodes: ['1', 'D'], anchorDate: null, liveUpdates: undefined }}
    slots={{
      tfBarAfterTf: <Nav nav={navLabel} />,
      tfBarRight: <>{null}{false}</>,
      overlay: cueType ? <>{[<Nav key="x" nav="x" />]}{(() => { const T = cueType; return <T key={cueKey} sym="AAPL" /> })()}</> : null,
      symbolActionsSlot: true,
    }}
  />
)

beforeEach(() => { search.n = 0 })
afterEach(cleanup)

describe('a chart pane renders only when what it is asked for changes', () => {
  it('S1 fresh literals of the same structure: no render', () => {
    const view = render(pane())
    const n = search.n
    expect(n).toBeGreaterThan(0)
    for (let i = 0; i < 4; i++) view.rerender(pane())
    expect(search.n - n, 'a fresh-but-equal stockChartProps / slots rendered the pane').toBe(0)
  })
  it('S2 a changed value: a render', () => {
    const view = render(pane())
    const n = search.n
    view.rerender(pane({ wmX: 11 }))
    expect(search.n).toBeGreaterThan(n)
  })
  it('S3 a new callback: a render', () => {
    const view = render(pane())
    const n = search.n
    view.rerender(pane({ range: () => {} }))
    expect(search.n).toBeGreaterThan(n)
  })
  it('S4 a slot element with a changed prop, another type, another key: a render each', () => {
    const view = render(pane())
    let n = search.n
    view.rerender(pane({ navLabel: 'm' })); expect(search.n).toBeGreaterThan(n); n = search.n
    view.rerender(pane({ navLabel: 'm', cueType: Nav })); expect(search.n).toBeGreaterThan(n); n = search.n
    view.rerender(pane({ navLabel: 'm', cueType: Nav, cueKey: 'd' })); expect(search.n).toBeGreaterThan(n)
  })
  it('S5 any other prop compares by identity: a new stored object renders', () => {
    const view = render(pane())
    const n = search.n
    view.rerender(pane({ st: { ...stored } }))
    expect(search.n).toBeGreaterThan(n)
  })
})

describe('sameStructure', () => {
  it('class instances and functions by identity; plain shapes by value; a deep structure is unequal', () => {
    expect(sameStructure(new Date(1), new Date(1))).toBe(false)
    expect(sameStructure({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true)
    expect(sameStructure({ a: 1 }, { a: 1, b: undefined })).toBe(false)
    let deepA = 1, deepB = 1
    for (let i = 0; i < 20; i++) { deepA = { x: deepA }; deepB = { x: deepB } }
    expect(sameStructure(deepA, deepB)).toBe(false)
  })
})
