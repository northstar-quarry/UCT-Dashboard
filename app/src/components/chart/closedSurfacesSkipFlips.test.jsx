// ⚡ (2026-11-30, the 40 ms flip program) A CLOSED Chart Settings modal, a CLOSED indicator library and a SymbolSearch
// handed equal props do not re-render when their host does. The React profile build (lib/reactProfHook.js) measured
// them re-rendering on every ChartPane / ChartToolbar render of a flip (13 + 3.5 + 13 a flip) while drawing nothing new.
// Each render is counted by a hook its body always calls (a wrapper around the real module), so the rail sees the
// RENDER, not the DOM. Controls: opening each still renders it with the newest props, and a SymbolSearch handed a new
// symbol still renders.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'

const H = vi.hoisted(() => ({ prefs: 0, tours: 0, markets: 0 }))

vi.mock('../../hooks/usePreferences', async (orig) => {
  const m = await orig()
  return { ...m, default: (...a) => { H.prefs += 1; return m.default(...a) } }
})
vi.mock('./useIndicatorTours', async (orig) => {
  const m = await orig()
  return { ...m, default: (...a) => { H.tours += 1; return m.default(...a) } }
})
vi.mock('../../hooks/marketIndicatorRegistry', async (orig) => {
  const m = await orig()
  return { ...m, default: (...a) => { H.markets += 1; return m.default(...a) } }
})

const { default: ChartSettingsModal } = await import('./ChartSettingsModal')
const { default: IndicatorLibraryDialog } = await import('./IndicatorLibraryDialog')
const { default: SymbolSearch } = await import('./SymbolSearch')
const { mergeChartSettings } = await import('./chartDefaults')

beforeEach(() => { cleanup(); H.prefs = 0; H.tours = 0; H.markets = 0 })

describe('closed chart surfaces skip their host\'s flip renders', () => {
  it('a closed Chart Settings modal handed new callbacks and objects does not render again; opening it does', () => {
    const cs = mergeChartSettings({})
    const { rerender } = render(<ChartSettingsModal open={false} settings={cs} onChange={() => {}} onClose={() => {}} volumeOpts={{}} />)
    const first = H.prefs
    expect(first).toBeGreaterThan(0)
    for (let i = 0; i < 5; i++) rerender(<ChartSettingsModal open={false} settings={cs} onChange={() => {}} onClose={() => {}} volumeOpts={{}} />)
    expect(H.prefs - first, 'a closed modal rendered on its host\'s renders').toBe(0)
    rerender(<ChartSettingsModal open settings={cs} onChange={() => {}} onClose={() => {}} volumeOpts={{}} />)
    expect(H.prefs).toBeGreaterThan(first)
  })

  it('a closed indicator library handed new callbacks does not render again; opening it does', () => {
    const cs = mergeChartSettings({})
    const { rerender } = render(<IndicatorLibraryDialog open={false} settings={cs} onChange={() => {}} onClose={() => {}} onFirstAdd={() => {}} />)
    const first = H.tours
    expect(first).toBeGreaterThan(0)
    for (let i = 0; i < 5; i++) rerender(<IndicatorLibraryDialog open={false} settings={cs} onChange={() => {}} onClose={() => {}} onFirstAdd={() => {}} />)
    expect(H.tours - first).toBe(0)
    rerender(<IndicatorLibraryDialog open settings={cs} onChange={() => {}} onClose={() => {}} onFirstAdd={() => {}} />)
    expect(H.tours).toBeGreaterThan(first)
  })

  it('a SymbolSearch handed equal props does not render again; a new symbol does', () => {
    const onSymbolChange = () => {}
    const { rerender } = render(<SymbolSearch sym="AAPL" onSymbolChange={onSymbolChange} />)
    const first = H.markets
    expect(first).toBeGreaterThan(0)
    for (let i = 0; i < 5; i++) rerender(<SymbolSearch sym="AAPL" onSymbolChange={onSymbolChange} />)
    expect(H.markets - first).toBe(0)
    rerender(<SymbolSearch sym="MSFT" onSymbolChange={onSymbolChange} />)
    expect(H.markets).toBeGreaterThan(first)
  })
})
