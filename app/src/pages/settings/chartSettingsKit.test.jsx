// Settings > Charts' engine-backed kit loads with that section (Lane E2, 2026-12-23): not before it is wanted, the
// whole kit at once, and a failed load is a state with Retry, never a section that stays empty.
import { describe, it, expect, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'

let fail = 0
let loads = 0
const KIT = { mergeChartSettings: () => ({ preset: 'classic' }), keepIndicatorState: (a) => a, ShortcutsCard: () => null }

beforeEach(async () => {
  fail = 0
  loads = 0
  const { setChartSettingsKitImportForTest } = await import('./chartSettingsKit')
  setChartSettingsKitImportForTest(async () => {
    loads += 1
    if (fail > 0) { fail -= 1; throw new Error('chunk failed') }
    return KIT
  })
})

describe('useChartSettingsKit', () => {
  it('does not load until the Charts section wants it, then gives the whole kit', async () => {
    const { useChartSettingsKit } = await import('./chartSettingsKit')
    const { result, rerender } = renderHook(({ wanted }) => useChartSettingsKit(wanted), { initialProps: { wanted: false } })
    await new Promise((r) => setTimeout(r, 20))
    expect(result.current.kit).toBe(null)
    expect(loads).toBe(0)
    rerender({ wanted: true })
    await waitFor(() => expect(result.current.kit).not.toBe(null))
    expect(Object.keys(result.current.kit).sort()).toEqual(['ShortcutsCard', 'keepIndicatorState', 'mergeChartSettings'])
    expect(result.current.failed).toBe(false)
  })

  it('a failed load says so, and Retry asks again', async () => {
    fail = 1
    const { useChartSettingsKit } = await import('./chartSettingsKit')
    const { result } = renderHook(() => useChartSettingsKit(true))
    await waitFor(() => expect(result.current.failed).toBe(true))
    expect(result.current.kit).toBe(null)
    act(() => result.current.retry())
    await waitFor(() => expect(result.current.kit).not.toBe(null))
    expect(result.current.failed).toBe(false)
    expect(loads).toBe(2)
  })

  it('the real door is a dynamic import of the impl, which re-exports the chart\'s own functions', async () => {
    const impl = await import('./chartSettingsKitImpl')
    const { mergeChartSettings } = await import('../../components/chart/chartDefaults')
    const { keepIndicatorState } = await import('../../components/chart/indicatorPreservation')
    const { default: ShortcutsCard } = await import('./ShortcutsCard')
    expect(impl.mergeChartSettings).toBe(mergeChartSettings)
    expect(impl.keepIndicatorState).toBe(keepIndicatorState)
    expect(impl.ShortcutsCard).toBe(ShortcutsCard)
  })
})
