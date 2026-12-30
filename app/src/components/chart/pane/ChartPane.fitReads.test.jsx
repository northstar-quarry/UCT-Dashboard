// app/src/components/chart/pane/ChartPane.fitReads.test.jsx
//
// ─── THE HEADER'S FIT CHECKS READ LAYOUT ONLY WHEN THE ROW CAN HAVE CHANGED (2026-11-21) ───────────────────
//
// The header sheds timeframes / abbreviates / steps its one-row ladder when it is clipped, measured with
// `scrollWidth > clientWidth` in layout effects that run on EVERY ChartPane render. Each read after a commit is a
// forced layout of the page, and a switch commits ChartPane many times: the post-paint trace on the owner's board
// (2026-11-21) found 62-78 forced layouts from the ladder's `clipped` over 8 switches, inside the switch task.
// Now each check reads layout only when the row's text / elements / classes (`rowFitSig`), the pane width or its own
// steps moved since the last read. This file pins: a ChartPane render that changes nothing in the header reads no
// layout; a symbol change (different text) still reads. Mutation-proved: the signature check removed (one-row ladder
// and the identity row, each restored from a saved copy).
import { render, cleanup } from '@testing-library/react'
import { vi, test, expect, afterEach } from 'vitest'

const { stockChartSpy } = vi.hoisted(() => ({ stockChartSpy: vi.fn() }))
// (2026-11-27) the chart reports what it drew inside its pass (StockChart onSymbolPainted), as the real one does: the
// pane's header follows the drawn symbol
vi.mock('../../StockChart', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    default: (props) => {
      stockChartSpy(props)
      useLayoutEffect(() => { props.onSymbolPainted?.(props.sym) }, [props.sym])   // eslint-disable-line react-hooks/exhaustive-deps
      return <div><span data-testid="chart-sym">{props.sym}</span></div>
    },
  }
})
vi.mock('../SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return {
    default: forwardRef(({ displayLabel }, ref) => {
      useImperativeHandle(ref, () => ({ openWith: () => {} }))
      return <span data-testid="sym-label">{displayLabel}</span>
    }),
  }
})
vi.mock('../ChartSettingsModal', () => ({
  default: ({ open }) => (open ? <div data-testid="settings-modal" /> : null),
}))
vi.mock('../../../pages/charts/widgets/ChartMarketClock', () => ({
  default: () => <span data-testid="market-clock">clock</span>,
}))
// The day gain, as the real one reads its quote (hooks/useRealtimePrices): while its layer is hidden the leaf holds the
// snapshot it had and the stream does not render it (boardVisibility forwardWhileShown); the show hands it what it
// missed. It renders by itself and never commits the pane. `QUOTE.land(text)`: a quote lands in the stream.
const QUOTE = vi.hoisted(() => ({ text: '', subs: new Set(), land(t) { this.text = t; for (const cb of [...this.subs]) cb() } }))
vi.mock('../../../pages/charts/widgets/ChartDayGain', async () => {
  const React = await import('react')
  const bv = await import('../boardVisibility')
  function DayGain({ sym }) {
    const layer = bv.useLayerBoard()
    const held = React.useRef(null)
    const subscribe = React.useCallback((onStoreChange) => {
      const f = bv.forwardWhileShown(layer, onStoreChange)
      QUOTE.subs.add(f.cb)
      return () => { f.stop(); QUOTE.subs.delete(f.cb) }
    }, [layer])
    const get = React.useCallback(() => (layer && held.current != null && bv.boardHiddenNow(layer) ? held.current : QUOTE.text), [layer])
    const text = React.useSyncExternalStore(subscribe, get, get)
    if (held.current === null || !layer || !bv.boardHiddenNow(layer)) held.current = text
    return <span data-testid="day-gain">{sym + text}</span>
  }
  return { default: DayGain }
})
vi.mock('../../../pages/charts/widgets/TimeframeMenu', () => ({
  default: () => <div data-testid="tf-menu" />,
}))
vi.mock('../../../hooks/useFlagged', () => ({
  useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }),
}))
// Real-shaped fundamentals so the meta row renders VALUES, not em-dashes.
// Wrapped in vi.fn() (not just a plain factory) so Task-1's new tests can
// assert on the call arguments (the enabled/disabled flag) without changing
// what it returns for the three pre-existing tests below.
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({
  default: vi.fn(() => ({
    data: { metrics: { market_cap: '$1.2T' }, next_earnings: '2026-08-28', composite: 61 },
    isLoading: false,
  })),
}))
// Mutable so individual tests can shape `prefs` (in particular
// `charts_workspace_layout`) without re-mocking the module — mirrors the
// pattern in useChartSurfaceSettings.test.js. Reset to `{}` in beforeEach so
// pre-existing tests (which never touch this) see the same empty prefs as
// before.
let mockPrefs = {}
vi.mock('../../../hooks/usePreferences', () => ({
  default: () => ({ prefs: mockPrefs, setPref: () => {}, loading: false }),
}))
vi.mock('../../../hooks/useThemeIndexBars', () => ({
  default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }),
}))
// null meta => the header label falls back to the raw ticker, so the identity
// label is assertable as "NVDA" in either the search or the static branch.
vi.mock('../../../hooks/useTickerMeta', () => ({ default: vi.fn(() => null) }))
vi.mock('../../../hooks/useMarketOpen', () => ({
  default: () => ({ isOpen: false, isPremarket: false, isExtended: false }),
}))
vi.mock('../../../utils/extSession', () => ({ getExtSessionCached: () => ({ session: 'post' }) }))


import ChartPane from './ChartPane'
import { act } from '@testing-library/react'
import { flushSync } from 'react-dom'
import { BoardVisibilityContext, createBoardVisibility } from '../boardVisibility'
import { owedFitsPending, __notePressForTests, owedFitStats, __resetOwedFitsForTests } from './useRowLadder'
import { __setPressEarlyFitForTests } from '../pressSwitch'

// count layout reads of the two properties the fit checks use
const READS = { n: 0, on: false }
for (const p of ['scrollWidth', 'clientWidth']) {
  const d = Object.getOwnPropertyDescriptor(Element.prototype, p)
  Object.defineProperty(Element.prototype, p, { configurable: true, get() { if (READS.on) READS.n++; return d.get.call(this) } })
}
afterEach(() => { cleanup(); READS.on = false; READS.n = 0; QUOTE.text = ''; QUOTE.subs.clear() })

const noop = () => {}
function readsOn(fn) { READS.n = 0; READS.on = true; fn(); READS.on = false; return READS.n }

for (const [label, slots] of [['the one-row ladder (/charts integrated header)', { identityDragClass: 'drag' }], ['the identity row (two-row header)', undefined]]) {
  test(`${label}: a render that changes nothing in the header reads no layout; a new symbol does`, () => {
    let view
    const first = readsOn(() => { view = render(<ChartPane sym="NVDA" tf="D" onSymbolChange={noop} onTfChange={noop} slots={slots} />) })
    expect(first, 'NON-VACUITY: the first render measures the header').toBeGreaterThan(0)
    // a host re-render with new callback identities only: the header shows exactly the same
    const same = readsOn(() => { view.rerender(<ChartPane sym="NVDA" tf="D" onSymbolChange={() => {}} onTfChange={() => {}} slots={slots} />) })
    expect(same, 'layout reads on a render that changed nothing in the header').toBe(0)
    // CONTROL: a symbol switch changes the row's text, so the fit is measured again (the one-row ladder reads a SWITCH in
    // the next frame, before its paint: useRowLadder deferMeasure, #3175; the frame callbacks are run here)
    const frames = []
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.push(cb); return frames.length })
    try {
      const switched = readsOn(() => {
        view.rerender(<ChartPane sym="AMD" tf="D" onSymbolChange={noop} onTfChange={noop} slots={slots} />)
        frames.splice(0).forEach((cb) => cb(0))
      })
      expect(switched, 'a new symbol re-measures').toBeGreaterThan(0)
    } finally { raf.mockRestore() }
  })
}

// ⚡ (2026-12-02, speed rig 46922771273 at 4x CPU: the one-row ladder's fit was read inside the commit of 40 of 72 timeframe
// presses, one forced layout of the whole board each, 160-230 ms) a TIMEFRAME press reads no layout in its commit: the
// strip's new active button is measured in the next frame, before its paint (useRowLadder `measureKey`)
test('(red first) the one-row ladder: a timeframe press reads no layout in its commit; the frame measures it', () => {
  const slots = { identityDragClass: 'drag' }
  let view
  readsOn(() => { view = render(<ChartPane sym="NVDA" tf="D" onSymbolChange={noop} onTfChange={noop} slots={slots} />) })
  const frames = []
  const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.push(cb); return frames.length })
  try {
    const inCommit = readsOn(() => { view.rerender(<ChartPane sym="NVDA" tf="5" onSymbolChange={noop} onTfChange={noop} slots={slots} />) })
    expect(inCommit, 'layout read inside the timeframe press commit').toBe(0)
    const inFrame = readsOn(() => { act(() => { frames.splice(0).forEach((cb) => cb(0)) }) })
    expect(inFrame, 'NON-VACUITY: the strip changed, so the frame measures the row').toBeGreaterThan(0)
  } finally { raf.mockRestore() }
})

// ⚡ (2026-12-01, the owner's session: the ladder's frame callback spent 3.9 s in forced layout on a board of many panes)
// a pane on a HIDDEN layer (a double-buffer shadow, a kept board) reads no layout for a switch, in its commit or its frame;
// it is fitted in idle time, or on the show before the paint
test('(red first) a hidden layer pane: a switch reads no layout in the commit or the frame; the show fits it', async () => {
  const slots = { identityDragClass: 'drag' }
  const vis = createBoardVisibility({ layer: true })
  vis.set('hidden')
  const frames = []
  const idles = []
  const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.push(cb); return frames.length })
  const savedIdle = window.requestIdleCallback
  window.requestIdleCallback = (cb) => { idles.push(cb); return idles.length }
  try {
    const tree = (sym) => (
      <BoardVisibilityContext.Provider value={vis}>
        <ChartPane sym={sym} tf="D" onSymbolChange={noop} onTfChange={noop} slots={slots} />
      </BoardVisibilityContext.Provider>
    )
    let view
    readsOn(() => { view = render(tree('NVDA')) })
    const switched = readsOn(() => {
      view.rerender(tree('AMD'))
      frames.splice(0).forEach((cb) => cb(0))
    })
    expect(switched, 'a hidden pane read layout for its header in a commit or a frame').toBe(0)
    // (2026-12-01) owed to the post-paint batch (useRowLadder OWED_FIT_QUIET_MS), no longer to an idle callback
    expect(owedFitsPending(), 'NON-VACUITY: the fit is owed').toBeGreaterThan(0)
    // the show: the owed fit runs before the paint
    READS.n = 0; READS.on = true
    await act(async () => { vis.set('visible'); await Promise.resolve() })
    READS.on = false
    expect(READS.n, 'the show did not fit the pane it showed').toBeGreaterThan(0)
  } finally { raf.mockRestore(); window.requestIdleCallback = savedIdle }
})

// ⚡ (2026-12-19) ...and the show of the layer a DECIDED TYPED NAME aims (useDoubleBuffer `typedAimUntil` on the layer's handle,
// read by ChartPane's ladder as `aimedNow`) fits it in the show's next frame, never in the show's own task (the Enter handler)
test('(red first) the show of a typed-aimed layer pane reads no layout in its own task; its next frame fits it', async () => {
  const slots = { identityDragClass: 'drag' }
  const vis = createBoardVisibility({ layer: true })
  vis.set('hidden')
  const frames = []
  const idles = []
  const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.push(cb); return frames.length })
  const savedIdle = window.requestIdleCallback
  window.requestIdleCallback = (cb) => { idles.push(cb); return idles.length }
  try {
    const tree = (sym) => (
      <BoardVisibilityContext.Provider value={vis}>
        <ChartPane sym={sym} tf="D" onSymbolChange={noop} onTfChange={noop} slots={slots} />
      </BoardVisibilityContext.Provider>
    )
    let view
    readsOn(() => { view = render(tree('NVDA')) })
    readsOn(() => {
      view.rerender(tree('AMD'))
      frames.splice(0).forEach((cb) => cb(0))
    })
    expect(owedFitsPending(), 'NON-VACUITY: the fit is owed').toBeGreaterThan(0)
    vis.typedAimUntil = performance.now() + 60_000   // the decided typed name aims this layer; Enter shows it
    // (the Enter press itself: the quiet batch of owed fits, a timer path of its own, waits OWED_FIT_QUIET_MS after it, so
    // what this test counts is the show's own read)
    __notePressForTests(Date.now())
    frames.length = 0
    READS.n = 0; READS.on = true
    await act(async () => { vis.set('visible'); for (let i = 0; i < 5; i++) await Promise.resolve() })
    const inTask = READS.n
    act(() => { frames.splice(0).forEach((cb) => cb(0)) })
    READS.on = false
    expect(inTask, 'the typed show read layout in its own task').toBe(0)
    expect(READS.n, 'the typed show was not fitted in its frame').toBeGreaterThan(0)
  } finally { raf.mockRestore(); window.requestIdleCallback = savedIdle }
})

// ⚡⚡ (2026-12-28, the press profile, design A, part 3: the show's owed fit was a forced layout of the whole board inside the
// click, in 9 of 9 click swaps at 3x CPU) ...and a pane on the layer a list ROW aimed (a resting mouse or a press on the row:
// useDoubleBuffer `rowAimUntil` on the layer's handle, read by ChartPane's ladder as `earlyNow`, pane/earlyFit) is fitted in
// the task of the switch that owed the fit, even right after a press; the click that shows it then reads no layout at all
for (const on of [true, false]) {
  test(`(red first) a row-aimed hidden layer pane ${on ? 'is fitted in the task of its switch; the show reads no layout' : 'with the switch off waits, and the show fits it, as before'}`, async () => {
    __setPressEarlyFitForTests(on)
    __resetOwedFitsForTests()
    const slots = { identityDragClass: 'drag' }
    const vis = createBoardVisibility({ layer: true })
    vis.set('hidden')
    const frames = []
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.push(cb); return frames.length })
    try {
      const tree = (sym) => (
        <BoardVisibilityContext.Provider value={vis}>
          <ChartPane sym={sym} tf="D" onSymbolChange={noop} onTfChange={noop} slots={slots} />
        </BoardVisibilityContext.Provider>
      )
      let view
      readsOn(() => { view = render(tree('NVDA')) })
      vis.rowAimUntil = performance.now() + 60_000   // the resting mouse named the row this layer now takes
      __notePressForTests(Date.now())                // ...and the press on it: the quiet batch waits OWED_FIT_QUIET_MS from here
      READS.n = 0; READS.on = true
      view.rerender(tree('AMD'))
      const inCommit = READS.n
      await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })
      const inTask = READS.n
      READS.on = false
      expect(inCommit, 'a hidden pane read layout in its commit').toBe(0)
      if (on) {
        expect(inTask, 'the row-aimed pane was not fitted in the task of its switch').toBeGreaterThan(0)
        expect(owedFitsPending(), 'the fit is still owed').toBe(0)
        expect(owedFitStats().early).toBe(1)
      } else {
        expect(inTask, 'the fit ran in the task of the switch with the switch off').toBe(0)
        expect(owedFitsPending(), 'NON-VACUITY: the fit is owed').toBeGreaterThan(0)
      }
      // the click: the show
      frames.length = 0
      READS.n = 0; READS.on = true
      await act(async () => { vis.set('visible'); for (let i = 0; i < 5; i++) await Promise.resolve() })
      const inShow = READS.n
      READS.on = false
      if (on) {
        expect(inShow, 'the click read layout for a pane fitted before it').toBe(0)
        expect(owedFitStats().onShow).toBe(0)
      } else {
        expect(inShow, 'CONTROL: the show fits the pane it showed').toBeGreaterThan(0)
        expect(owedFitStats().onShow).toBe(1)
        expect(owedFitStats().early).toBe(0)
      }
    } finally { raf.mockRestore(); __setPressEarlyFitForTests(null) }
  })
}

// ⛔ (2026-12-29, the referee's reading of part 3 alone: a swapped chart's header clipped at its first frame and whole 2.1 s
// later) THE ROW AS IT STANDS AT THE SHOW. The header row holds leaves that render by themselves and never commit the pane
// (ChartDayGain: "ISOLATED on purpose", its extended-hours box; ChartMarketClock). Their price hooks are MUTED while the
// layer is hidden: a quote that lands after a hidden pane's EARLY fit is handed to the leaf by the show, and its commit
// changes the row AT the show, after the show's listeners have run. Before part 3 the show read the row as it stood at the
// show (its owed fit runs in the show's microtask, after that commit); with the early fit the show read nothing.
// The show of a pane fitted early now asks, IN ITS MICROTASK, whether the row is still the row its last read was taken
// on (the markup's signature, no layout) and fits it again when it is not (useRowLadder `rowMoved`, ChartPane's ladder).
// THE REAL ORDER here: hidden, the leaf's hook muted (the day gain above, on boardVisibility's own forwardWhileShown), the
// quote lands, the show is made as a press makes it (React commits the press's updates before it returns), then the
// show's microtasks. (review of 3630752fe8: a check made in the show's listener reads the row before the quote is in it)
for (const changed of [true, false]) {
  test(`(red first) a pane fitted early, ${changed ? 'a quote landed while it was hidden: the show hands it to the row, and the row is read again' : 'no quote since: the show reads no layout'}`, async () => {
    __setPressEarlyFitForTests(true)
    __resetOwedFitsForTests()
    const slots = { identityDragClass: 'drag' }
    const vis = createBoardVisibility({ layer: true })
    vis.set('hidden')
    const frames = []
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.push(cb); return frames.length })
    try {
      const tree = (sym) => (
        <BoardVisibilityContext.Provider value={vis}>
          <ChartPane sym={sym} tf="D" onSymbolChange={noop} onTfChange={noop} slots={slots} />
        </BoardVisibilityContext.Provider>
      )
      let view
      readsOn(() => { view = render(tree('NVDA')) })
      vis.rowAimUntil = performance.now() + 60_000
      __notePressForTests(Date.now())
      READS.n = 0; READS.on = true
      view.rerender(tree('AMD'))
      await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })
      READS.on = false
      expect(READS.n, 'NON-VACUITY: the row-aimed pane was fitted in the task of its switch').toBeGreaterThan(0)
      expect([owedFitStats().early, owedFitsPending()]).toEqual([1, 0])
      const gain = () => view.getByTestId('day-gain').textContent
      expect(gain(), 'NON-VACUITY: the day gain is in the row').toBe('AMD')
      if (changed) {
        // the quote lands while the layer is hidden: the leaf's hook is muted, the row is as the early fit read it
        act(() => { QUOTE.land(' +12.34 (+5.67%)') })
        expect(gain(), 'NON-VACUITY: a hidden leaf was rendered by the stream').toBe('AMD')
        expect(owedFitsPending(), 'NON-VACUITY: the quote owed no fit (the pane did not commit)').toBe(0)
      }
      frames.length = 0
      READS.n = 0; READS.on = true
      // the show, as a press makes it: React commits what the press's listeners handed it before the press returns
      act(() => { flushSync(() => { vis.set('visible') }) })
      const inListeners = READS.n
      expect(gain(), 'NON-VACUITY: the show handed the leaf the quote').toBe(changed ? 'AMD +12.34 (+5.67%)' : 'AMD')
      // ...and then the show's microtasks, before the paint
      await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })
      const inShow = READS.n
      READS.on = false
      expect(inListeners, 'layout was read inside the show own listeners').toBe(0)
      if (changed) {
        expect(inShow, 'the show kept an early fit taken on a row the quote has changed since: the header may be clipped at its first frame').toBeGreaterThan(0)
        expect([owedFitStats().earlyRefit, owedFitStats().onShow]).toEqual([1, 1])
      } else {
        expect(inShow, 'the show read layout for a row that is as its early fit left it').toBe(0)
        expect([owedFitStats().earlyRefit, owedFitStats().onShow]).toEqual([0, 0])
      }
    } finally { raf.mockRestore(); __setPressEarlyFitForTests(null) }
  })
}
