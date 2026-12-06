// (2026-12-06) ChartPane's handle passes `finishSplit` through to its chart's date-nav API (StockChart finishSplit: the
// rest of a hidden pass's split, set in the caller's task) and answers a STRICT boolean: the double buffer's flip probe
// counts a finished split only on `=== true` (useDoubleBuffer).
import { createRef } from 'react'
import { render, act } from '@testing-library/react'
import { vi, test, expect, beforeEach } from 'vitest'

const chart = vi.hoisted(() => ({ api: undefined, publish: null }))
vi.mock('../../StockChart', async () => {
  const { useEffect } = await import('react')
  return { default: (props) => {
    // StockChart's own contract: the API on mount (when it has one), null on unmount
    useEffect(() => { chart.publish = props.onDateNavApi; if (chart.api !== undefined) props.onDateNavApi?.(chart.api); return () => props.onDateNavApi?.(null) }, [])   // eslint-disable-line react-hooks/exhaustive-deps
    return <span data-testid="chart-sym">{props.sym}</span>
  } }
})
vi.mock('../SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return { default: forwardRef((_p, ref) => { useImperativeHandle(ref, () => ({ openWith: () => {} })); return <span /> }) }
})
vi.mock('../ChartSettingsModal', () => ({ default: () => null }))
vi.mock('../../../pages/charts/widgets/ChartMarketClock', () => ({ default: () => <span /> }))
vi.mock('../../../pages/charts/widgets/ChartDayGain', () => ({ default: () => <span /> }))
vi.mock('../../../pages/charts/widgets/TimeframeMenu', () => ({ default: () => <div /> }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, loading: false }) }))
vi.mock('../../../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: true, isPremarket: false, isExtended: false }) }))
vi.mock('../../../utils/extSession', () => ({ getExtSessionCached: () => ({ session: null }) }))

import ChartPane from './ChartPane'

beforeEach(() => { chart.api = undefined; chart.publish = null })
const mount = () => {
  const pane = createRef()
  const view = render(<ChartPane ref={pane} sym="NVDA" tf="60" stored={{ indicatorInstances: [] }} onStore={() => {}} onTfChange={() => {}} />)
  expect(typeof pane.current?.finishSplit, 'the handle carries finishSplit').toBe('function')
  return { pane, view }
}

test('C1 the chart has no API yet: false (a strict boolean), nothing thrown', () => {
  const { pane } = mount()
  expect(typeof chart.publish, 'NON-VACUITY: the pane hands its chart onDateNavApi').toBe('function')
  expect(pane.current.finishSplit()).toBe(false)
})

test("C2 passes through to the chart's API: called once per call, no arguments; true only for the API's true", () => {
  const fs = vi.fn(() => true)
  chart.api = { finishSplit: fs, getDateMeta: () => null }
  const { pane } = mount()
  expect(pane.current.finishSplit()).toBe(true)
  expect(fs).toHaveBeenCalledTimes(1)
  expect(fs.mock.calls[0]).toEqual([])
  fs.mockReturnValueOnce(false)
  expect(pane.current.finishSplit()).toBe(false)
  expect(fs).toHaveBeenCalledTimes(2)
})

test('C3 a strict boolean whatever the API answers (truthy is not true)', () => {
  const fs = vi.fn()
  chart.api = { finishSplit: fs }
  const { pane } = mount()
  for (const v of [1, 'yes', {}, undefined, null, 0]) {
    fs.mockReturnValueOnce(v)
    expect(pane.current.finishSplit(), String(v)).toBe(false)
  }
  expect(fs).toHaveBeenCalledTimes(6)
})

test('C4 an API without finishSplit (an older chart), and the API taken away (the chart unmounted): false', () => {
  chart.api = { getDateMeta: () => null }
  const { pane } = mount()
  expect(pane.current.finishSplit()).toBe(false)
  const fs = vi.fn(() => true)
  act(() => { chart.publish({ finishSplit: fs }) })
  expect(pane.current.finishSplit(), 'NON-VACUITY: the newest published API is the one asked').toBe(true)
  act(() => { chart.publish(null) })
  expect(pane.current.finishSplit()).toBe(false)
  expect(fs).toHaveBeenCalledTimes(1)
})
