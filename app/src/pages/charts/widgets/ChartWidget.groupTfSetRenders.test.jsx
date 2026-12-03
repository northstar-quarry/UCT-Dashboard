// ── A COLOUR GROUP'S TIMEFRAME SET CHANGING RE-RENDERS NO CHART (the tf press's after-paint work, 2026-12-03) ──────────
//
// A timeframe press publishes the pressed chart's new timeframe into its colour group's SET (groupTfRegistry, every
// linked chart's timeframe). ChartWidget read that set in its render (`useGroupTfSet`) and handed it to ChartPane as
// `typedIntentTfs`, a new array each time, so EVERY chart of the colour (the pressed one a second time, and each linked
// chart) re-rendered ChartWidget -> ChartPane -> StockChart after the press's paint. Nothing they draw reads the set: the
// typed warm (ChartPane handleTypedIntent) and the date warm (ChartWidget dateWarmCtx) read it when they run. The set is
// now read when those run (a getter onto the board's store), never in a render.
//
// Real: ChartWidget, ChartPane, ChartIdentityRow, the group's timeframe store and registry. The pane's renders are counted
// per timeframe INSIDE its own memo (its real comparator, samePaneProps), so a count is a render the pane really does
// (ChartPane keeps StockChart's element when its props hold, so a count at the chart alone sees nothing: run 47016433468
// was green on master that way); the search is a stand-in whose button is a typed intent.
//   G1 (red first) the colour's set changes (a third chart of the colour moves to 60): neither chart renders
//   G2 the typed warm, run after that change, warms the NEW set's timeframes (the getter reads the store at that moment)
//   G3 CONTROL: a chart's own timeframe changing still renders that chart (the counter can see a render)
import { render, screen, act, fireEvent } from '@testing-library/react'
import { useMemo } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { vi, beforeEach, afterEach, test, expect } from 'vitest'
import { WorkspaceContext } from '../WorkspaceContext'

const R = vi.hoisted(() => ({ byTf: {}, paneByTf: {}, warms: [] }))

vi.mock('../../../components/chart/barStoreSwitch', async (orig) => ({ ...(await orig()), BARSTORE: false }))
vi.mock('../../../utils/barsMemCache', () => ({ memPeek: () => null, memHas: () => false, memPut: () => {} }))
vi.mock('../../../utils/barsIDB', () => ({ idbGet: vi.fn(async () => undefined) }))
vi.mock('../../../utils/prefetchBars', () => ({
  prefetchBarsToIDB: () => {},
  prepareForDisplay: () => new Promise(() => {}),
  prepareDailyForDisplay: async () => 'current',
  prefetchReplayTimeframes: () => {},
  warmTypedSymbol: (s, tf, o) => { R.warms.push({ s, tf, alsoTfs: o?.alsoTfs ? [...o.alsoTfs] : null }); return null },
}))
vi.mock('../../../components/StockChart', () => ({
  default: ({ sym, tf }) => {
    R.byTf[tf] = (R.byTf[tf] || 0) + 1
    return <span data-testid={`chart-${tf}`}>{sym}</span>
  },
}))
vi.mock('../../../components/chart/pane/ChartPane', async (orig) => {
  const m = await orig()
  const { forwardRef, memo } = await import('react')
  const { samePaneProps } = await import('../../../components/chart/pane/samePaneProps')
  const Real = m.default
  return { ...m, default: memo(forwardRef((p, ref) => {
    R.paneByTf[p.tf] = (R.paneByTf[p.tf] || 0) + 1
    return <Real {...p} ref={ref} />
  }), samePaneProps) }
})
vi.mock('./ChartDetailDock', () => ({ default: ({ children }) => <>{children}</> }))
vi.mock('../../../components/chart/SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return {
    default: forwardRef((p, ref) => {
      useImperativeHandle(ref, () => ({ openWith: () => {} }))
      return <button type="button" data-testid="type-zzz" onClick={() => p.onTypedIntent?.('ZZZ')}>type</button>
    }),
  }
})
vi.mock('../../../components/community/ShareToFloor', () => ({ default: () => <span>share</span> }))
vi.mock('../../../components/chart/ChartSettingsModal', () => ({ default: () => null }))
vi.mock('./ChartMarketClock', () => ({ default: () => <span>clock</span> }))
vi.mock('./ChartDayGain', () => ({ default: () => <span>gain</span> }))
vi.mock('./AiSearchWidget', () => ({ default: () => null }))
vi.mock('./TimeframeMenu', () => ({ default: () => null }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useWatchlistAlerts', () => ({ default: () => ({ alerts: [], createAlert: () => {}, deleteAlert: () => {} }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, loading: false }) }))
vi.mock('../../../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))

import ChartWidget from './ChartWidget'
import { createGroupSymsStore } from '../groupSymsStore'
import { createGroupTfStore } from '../groupTfStore'
import { createGroupTfRegistry } from '../groupTfRegistry'

/** Two chart widgets of colour A (one on 5m, one daily) on a board with the real timeframe store and registry, the
 *  store telling its readers at once (the board's tells them after the paint: the same renders, one task later). */
function Board({ syms, tfStore, registry, opts }) {
  const value = useMemo(() => ({
    groupSymsStore: syms,
    groupSyms: syms.get(),
    setGroupSym: (c, s) => syms.set((prev) => ({ ...prev, [c]: s })),
    groupTfStore: tfStore,
    get groupTfs() { return tfStore.get().tfs },
    get groupTfSets() { return tfStore.get().sets },
    setGroupTf: tfStore.setTf,
    registerGroupTf: (c, id, tf) => registry.register(c, id, tf),
    chartsTheme: 'default',
    crosshairBus: { emit: () => {}, subscribe: () => () => {} },
    aiSearchBus: { subscribe: () => () => {}, request: () => false },
    activeChartRef: { current: null },
  }), [syms, tfStore, registry])
  return (
    <MemoryRouter>
      <WorkspaceContext.Provider value={value}>
        <ChartWidget color="A" chartId="w1" opts={opts.w1} />
        <ChartWidget color="A" chartId="w2" opts={opts.w2} />
      </WorkspaceContext.Provider>
    </MemoryRouter>
  )
}

const settle = async (ms = 50) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

let rig
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  vi.stubGlobal('requestAnimationFrame', (cb) => setTimeout(() => cb(Date.now()), 16))
  vi.stubGlobal('cancelAnimationFrame', (id) => clearTimeout(id))
  R.byTf = {}
  R.paneByTf = {}
  R.warms = []
  const syms = createGroupSymsStore({ A: 'AAA', B: null, C: null, D: null })
  const tfStore = createGroupTfStore({ defer: (fn) => fn() })
  const registry = createGroupTfRegistry(tfStore.setSets)
  rig = { syms, tfStore, registry, opts: { w1: { tf: '5' }, w2: { tf: 'D' } } }
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

test('G1 (red first): the colour\'s timeframe set changes and neither chart of the colour renders', async () => {
  render(<Board {...rig} />)
  await settle(200)
  expect(rig.tfStore.get().sets.A).toEqual(['5', 'D'])
  const before = { ...R.paneByTf }
  expect(before['5'] > 0 && before.D > 0, 'both panes drew').toBe(true)

  act(() => { rig.registry.register('A', 'a-third-chart', '60') })   // as a third chart's press publishes its timeframe
  await settle(200)
  expect(rig.tfStore.get().sets.A).toEqual(['5', '60', 'D'])
  expect(R.paneByTf['5'] - before['5'], 'the 5m chart's pane rendered for a set it does not draw').toBe(0)
  expect(R.paneByTf.D - before.D, 'the daily chart's pane rendered for a set it does not draw').toBe(0)
})

test('G2: the typed warm, run after the set changed, warms the NEW set (read when it runs, never a stale copy)', async () => {
  render(<Board {...rig} />)
  await settle(200)
  act(() => { rig.registry.register('A', 'a-third-chart', '60') })
  await settle(200)
  R.warms.length = 0
  fireEvent.click(screen.getAllByTestId('type-zzz')[0])
  await settle(50)
  expect(R.warms.length, 'the typed warm ran').toBeGreaterThan(0)
  expect(R.warms[0].alsoTfs).toEqual(['5', '60', 'D'])
})

test('G3 CONTROL: a chart\'s own timeframe changing renders that chart (the counter sees a render)', async () => {
  const { rerender } = render(<Board {...rig} />)
  await settle(200)
  const before = R.paneByTf.W || 0
  rerender(<Board {...rig} opts={{ w1: { tf: 'W' }, w2: { tf: 'D' } }} />)
  await settle(200)
  expect((R.paneByTf.W || 0) - before, 'the pane counter cannot see a render').toBeGreaterThan(0)
})
