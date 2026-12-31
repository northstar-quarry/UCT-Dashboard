import { useEffect, useState } from 'react'
import { render, act } from '@testing-library/react'
import { vi, test, expect } from 'vitest'


const seen = vi.hoisted(() => ({ modal: null, firstAdd: null }))
vi.mock('../../StockChart', () => ({
  default: (props) => {
    if (props.toolbarApiRef) props.toolbarApiRef.current = { indicatorFirstAdd: seen.firstAdd }
    return <div data-testid="chart" />
  },
}))
vi.mock('../SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return { default: forwardRef((_p, ref) => { useImperativeHandle(ref, () => ({ openWith: () => {} })); return <span /> }) }
})
vi.mock('../ChartSettingsModal', () => ({ default: (props) => { seen.modal = props; return null } }))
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


// The host as a board is: settings and timeframe live in ONE options object, each write built from the options the host
// was last rendered with. A template and its timeframe pressed together must both be there afterwards.
function Host() {
  const [o, setO] = useState({ settings: null, tf: 'W' })
  useEffect(() => { seen.opts = o }, [o])
  return <ChartPane sym="NVDA" tf={o.tf} chartId="w1" stored={o.settings} onStore={(settings) => setO({ ...o, settings })} onTfChange={(tf) => setO({ ...o, tf })} />
}

test('a template from a picture and its timeframe both land, neither overwriting the other', () => {
  render(<Host />)
  act(() => {
    seen.modal.onChange({ ...seen.modal.settings, chartType: 'hollow', preset: 'custom' })
    seen.modal.onPickTimeframe('D')
  })
  expect(seen.opts.settings?.chartType).toBe('hollow')
  expect(seen.opts.tf).toBe('D')
})
