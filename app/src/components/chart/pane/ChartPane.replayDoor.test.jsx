// The date replay's STEP BAR, MOUNTED (owner 12-08: it replaced the toolbar's index-based Replay / Time Machine bar): the
// real ChartPane around the real StockChart (lightweight-charts and the live feeds stubbed), inside a stand-in for the
// workspace's replay (pane/__tests__/replayHostHarness.jsx: the same three days and doors ChartsWorkspace + ChartWidget hand it).
// The step bar's buttons, ← / →, playback and the UCT Agent's door (ChartPane.viewDo('replay', …) → StockChart
// onDateNavApi.replay) all move the SAME shared day, and getDateMeta().replay (the Agent's read-back) sees each change only
// once the chart shows it.
import { createRef } from 'react'
import { render, cleanup, act, fireEvent, screen, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('lightweight-charts', async (importOriginal) => {
  const real = await importOriginal()
  const series = {
    setData: () => {}, update: () => {}, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {} }),
    createPriceLine: () => ({}), removePriceLine: () => {}, setMarkers: () => {}, attachPrimitive: () => {},
    detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0, options: () => ({}),
  }
  const chart = {
    addSeries: () => series, addCandlestickSeries: () => series, addHistogramSeries: () => series,
    addLineSeries: () => series, addAreaSeries: () => series, addBarSeries: () => series,
    removeSeries: () => {}, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
    timeScale: () => ({
      applyOptions: () => {}, fitContent: () => {}, setVisibleLogicalRange: () => {}, getVisibleLogicalRange: () => null,
      setVisibleRange: () => {}, scrollToPosition: () => {}, subscribeVisibleLogicalRangeChange: () => {},
      unsubscribeVisibleLogicalRangeChange: () => {}, timeToCoordinate: () => 0, coordinateToTime: () => null,
      resetTimeScale: () => {}, options: () => ({}), width: () => 600, getVisibleRange: () => null,
      subscribeVisibleTimeRangeChange: () => {}, unsubscribeVisibleTimeRangeChange: () => {},
    }),
    subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {}, subscribeClick: () => {}, unsubscribeClick: () => {},
    panes: () => [{ getHeight: () => 300, getHTMLElement: () => document.createElement('div') }],
    resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'),
  }
  return {
    ...real,
    createChart: () => chart,
    ColorType: { Solid: 'solid', VerticalGradient: 'gradient' },
    CrosshairMode: { Normal: 0, Magnet: 1 }, LineStyle: { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3 },
    CandlestickSeries: {}, HistogramSeries: {}, LineSeries: {}, AreaSeries: {}, BarSeries: {}, BaselineSeries: {}, createSeriesMarkers: () => ({ setMarkers: () => {}, detach: () => {} }),
  }
})
vi.mock('../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../../../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../../../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))
vi.mock('../../../hooks/usePreferences', async (importOriginal) => ({ ...(await importOriginal()), default: () => ({ prefs: {}, setPref: () => {}, loading: false }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))

const { default: ChartPane } = await import('./ChartPane')

const { ReplayHost } = await import('./__tests__/replayHostHarness')

// synthetic daily bars (no market values: flat placeholders)
const N = 40
const day = (i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10)
const bars = Array.from({ length: N }, (_, i) => ({ t: day(i), o: 10, h: 11, l: 9, c: 10, v: 1000 }))

beforeEach(() => {
  cleanup()
  vi.stubGlobal('fetch', vi.fn((url) => Promise.resolve({ ok: true, json: () => Promise.resolve(String(url).includes('/api/bars') ? { bars } : {}) })))
})
afterEach(() => { vi.unstubAllGlobals() })

async function mount(stockChartProps = { showDrawingTools: true }, extra = {}) {
  const pane = createRef()
  const state = { current: null }
  render(<ReplayHost ref={pane} stockChartProps={stockChartProps} onState={(s) => { state.current = s }} {...extra} />)
  // the door is published once StockChart's date-nav API exists, and the replay reads its bars
  await vi.waitFor(() => expect(pane.current?.getDateMeta?.()?.replay?.total).toBe(N), { timeout: 8000 })
  return { pane, state }
}
const meta = (pane) => pane.current.getDateMeta().replay
const door = (pane, arg) => act(() => { expect(pane.current.viewDo('replay', arg)).toBe(true) })
const bar = () => screen.queryByRole('toolbar', { name: 'Replay controls' })
const click = (el) => act(async () => { fireEvent.click(el) })
const key = (k, target = document.body) => act(async () => { fireEvent.keyDown(target, { key: k, code: k === ' ' ? 'Space' : k }) })

describe('the date replay through ChartPane.viewDo("replay") on the real StockChart', () => {
  it('enter, play, pause, step, jump, scrub to a date, speed and exit each move the shared day and are read back', async () => {
    const { pane, state } = await mount()
    expect(meta(pane)).toMatchObject({ can: true, mode: false, playing: false, speed: 1, index: null })
    expect(bar()).toBeNull()
    await door(pane, { op: 'enter' })
    // the replay starts at the bar ~70% through the history, paused; the step bar is up
    const start = Math.floor(N * 0.7)
    await vi.waitFor(() => expect(meta(pane)).toMatchObject({ mode: true, playing: false, index: start }))
    expect(state.current.replay).toEqual({ cutoff: day(start), load: day(start), origin: day(start) })
    expect(bar()).toBeTruthy()
    await door(pane, { op: 'speed', speed: 5 })
    await vi.waitFor(() => expect(meta(pane).speed).toBe(5))
    await door(pane, { op: 'play' })
    await vi.waitFor(() => expect(meta(pane).playing).toBe(true))
    await door(pane, { op: 'pause' })
    await vi.waitFor(() => expect(meta(pane).playing).toBe(false))
    const at = meta(pane).index
    await door(pane, { op: 'step', n: -10 })
    await vi.waitFor(() => expect(meta(pane).index).toBe(at - 10))
    await door(pane, { op: 'seek', index: 0 })
    await vi.waitFor(() => expect(meta(pane)).toMatchObject({ index: 0, dateMs: Date.UTC(2026, 0, 1) }))
    await door(pane, { op: 'seekDate', ms: Date.UTC(2026, 0, 15) })
    await vi.waitFor(() => expect(meta(pane)).toMatchObject({ index: 14, dateMs: Date.UTC(2026, 0, 15), playing: false }))
    // the day the replay STARTED at stays (the Scanner's chip keys on it); only the shown day moved
    expect(state.current.replay).toMatchObject({ cutoff: day(14), origin: day(start) })
    await door(pane, { op: 'exit' })
    await vi.waitFor(() => expect(meta(pane)).toMatchObject({ mode: false, playing: false, index: null }))
    expect(bar()).toBeNull()
    // an exit's Undo re-enters at the exact bar it left
    await door(pane, { op: 'restore', index: 14 })
    await vi.waitFor(() => expect(meta(pane)).toMatchObject({ mode: true, playing: false, index: 14 }))
  }, 30000)

  it('a play / pause / step outside replay does nothing (never enters it by accident); "play" never toggles the mode', async () => {
    const { pane } = await mount()
    for (const arg of [{ op: 'play' }, { op: 'pause' }, { op: 'step', n: 1 }, { op: 'speed', speed: 5 }, { op: 'exit' }]) await door(pane, arg)
    await new Promise(r => setTimeout(r, 50))
    expect(meta(pane)).toMatchObject({ mode: false, playing: false, index: null, speed: 1 })
    await door(pane, { op: 'enter' })
    await vi.waitFor(() => expect(meta(pane).mode).toBe(true))
    await door(pane, { op: 'play' })
    await vi.waitFor(() => expect(meta(pane).playing).toBe(true))
    await door(pane, { op: 'play' })                                   // already playing: not pressed again
    await new Promise(r => setTimeout(r, 30))
    expect(meta(pane)).toMatchObject({ mode: true })
    await door(pane, { op: 'pause' })
    const at = meta(pane).index
    await door(pane, { op: 'enter' })                                  // already on: nothing (it never re-starts the day)
    await new Promise(r => setTimeout(r, 30))
    expect(meta(pane)).toMatchObject({ mode: true, index: at })
  }, 30000)

  it('no Replay door on this chart (a grid cell\'s profile, a page without the workspace): can is false and the door changes nothing', async () => {
    for (const props of [{ showDrawingTools: false }, { showDrawingTools: true, hideReplay: true }]) {
      const { pane } = await mount(props)
      expect(meta(pane).can).toBe(false)
      await door(pane, { op: 'enter' })
      await new Promise(r => setTimeout(r, 50))
      expect(meta(pane).mode).toBe(false)
      cleanup()
    }
  }, 40000)
})

// ROUND-3 #7 (lane CH): the phone shell (mobileDrawBar) now gets the workspace's replayControls (usePhoneReplay), so the
// Agent's replay door works on the phone chart exactly as on the desktop one.
describe('the phone chart (mobileDrawBar) with the workspace replay', () => {
  it('has the Replay door: can is true, "enter" starts the shared replay and the step bar shows', async () => {
    const { pane } = await mount({ showDrawingTools: true, mobileDrawBar: true })
    expect(meta(pane).can).toBe(true)
    await door(pane, { op: 'enter' })
    await vi.waitFor(() => expect(meta(pane).mode).toBe(true))
    await vi.waitFor(() => expect(bar()).toBeTruthy())
  }, 30000)
})

describe('the step bar (owner 12-08: ‹ ▶ › speed │ date ✕)', () => {
  it('‹ / › step ONE candle (the shared day moves to the previous / next loaded bar\'s own date); the date label follows', async () => {
    const { pane, state } = await mount()
    await door(pane, { op: 'seek', index: 0 })                          // (not on: ignored)
    await door(pane, { op: 'enter' })
    const start = Math.floor(N * 0.7)
    await vi.waitFor(() => expect(bar()).toBeTruthy())
    expect(within(bar()).getByText('Jan 29, 2026')).toBeTruthy()
    await click(screen.getByRole('button', { name: 'Forward one candle' }))
    await vi.waitFor(() => expect(meta(pane).index).toBe(start + 1))
    expect(state.current.replay.cutoff).toBe(day(start + 1))
    expect(within(bar()).getByText('Jan 30, 2026')).toBeTruthy()
    await click(screen.getByRole('button', { name: 'Back one candle' }))
    await click(screen.getByRole('button', { name: 'Back one candle' }))
    await vi.waitFor(() => expect(meta(pane).index).toBe(start - 1))
    expect(state.current.replay).toMatchObject({ cutoff: day(start - 1), load: day(start), origin: day(start) })
    // ✕ exits the replay: every bar is back, the bar is gone
    await click(screen.getByRole('button', { name: 'Exit replay' }))
    await vi.waitFor(() => expect(meta(pane).mode).toBe(false))
    expect(bar()).toBeNull()
  }, 30000)

  it('▶ plays one candle per tick at the chosen speed and STOPS at the newest bar there is; the speed is a dropdown', async () => {
    const { pane } = await mount()
    await door(pane, { op: 'enter' })
    await vi.waitFor(() => expect(bar()).toBeTruthy())
    // speed: the Signature dropdown (ChoiceMenu), 10 candles a second
    await click(screen.getByRole('button', { name: 'Replay speed: 1x' }))
    await click(screen.getByRole('option', { name: /10x/ }))
    await vi.waitFor(() => expect(meta(pane).speed).toBe(10))
    await door(pane, { op: 'seek', index: N - 4 })
    await vi.waitFor(() => expect(meta(pane).index).toBe(N - 4))
    await click(screen.getByRole('button', { name: 'Play' }))
    await vi.waitFor(() => expect(meta(pane).playing).toBe(true))
    await vi.waitFor(() => expect(meta(pane)).toMatchObject({ index: N - 1, playing: false }), { timeout: 4000 })
    // at the newest bar: › and ▶ are off
    expect(screen.getByRole('button', { name: 'Forward one candle' }).disabled).toBe(true)
    expect(screen.getByRole('button', { name: 'Play' }).disabled).toBe(true)
  }, 30000)

  it('← / → step while replay is on; Space plays / pauses; a key typed in an input is not the replay\'s', async () => {
    const { pane } = await mount()
    await door(pane, { op: 'enter' })
    const start = Math.floor(N * 0.7)
    await vi.waitFor(() => expect(meta(pane).index).toBe(start))
    await key('ArrowRight')
    await vi.waitFor(() => expect(meta(pane).index).toBe(start + 1))
    await key('ArrowLeft')
    await key('ArrowLeft')
    await vi.waitFor(() => expect(meta(pane).index).toBe(start - 1))
    const input = document.createElement('input')
    document.body.appendChild(input)
    await key('ArrowRight', input)
    await key('ArrowLeft', input)
    await new Promise(r => setTimeout(r, 50))
    expect(meta(pane).index).toBe(start - 1)
    input.remove()
    await key(' ')
    await vi.waitFor(() => expect(meta(pane).playing).toBe(true))
    await key(' ')
    await vi.waitFor(() => expect(meta(pane).playing).toBe(false))
  }, 30000)

  it('outside replay ← / → are not the replay\'s (nothing starts)', async () => {
    const { pane } = await mount()
    await key('ArrowRight')
    await key('ArrowLeft')
    await new Promise(r => setTimeout(r, 50))
    expect(meta(pane).mode).toBe(false)
  }, 30000)
})

describe('the toolbar\'s Replay button (owner 12-08: "replace it")', () => {
  it('opens the workspace\'s date replay (Tools → Replay\'s dialog); the old index-based controls are gone', async () => {
    const onOpenReplay = vi.fn()
    await mount({ showDrawingTools: true }, { onOpenReplay })
    const btn = screen.getByRole('button', { name: 'Replay' })
    await click(btn)
    expect(onOpenReplay).toHaveBeenCalledTimes(1)
    for (const t of ['Back 10', 'Fwd 10', 'Restart from beginning', 'Skip to end', 'Scrub timeline']) expect(screen.queryByTitle(t)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Replay / Time Machine' })).toBeNull()
    expect(screen.queryByText(/^REPLAY \d+%$/)).toBeNull()
  }, 30000)

  it('no workspace replay (Model Book, a journal embed): no Replay button at all', async () => {
    await mount({ showDrawingTools: true }, { onOpenReplay: null })
    expect(screen.queryByRole('button', { name: 'Replay' })).toBeNull()
  }, 30000)
})
