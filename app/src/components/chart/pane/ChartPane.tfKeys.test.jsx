// A press of the mouse above the chart gives the keyboard back to it (2027-01-02; chart/keysToChart.js), MOUNTED: the real ChartPane with its real
// timeframe bar and menus around the real StockChart (lightweight-charts and the live feeds stubbed).
//
// Measured in a browser: 5 of 44 tickers typed after D and 5 were lost, each with the focus on the timeframe button. The bar stands outside the
// region that hears a typed ticker; only a press shown by a flip of the prepared chart carried the keyboard over.
//   K1 (red first) a timeframe button pressed with the mouse: after the paint, not in the press, and the next letter opens the ticker search
//   K2 (red first) the same from the "More timeframes" menu, whose row goes away with it
//   K3 (red first) the press hid this pane (a flip): the front's own focus is asked for
//   K4 CONTROL     pressed with the keyboard the button keeps it; a field the member went to meanwhile keeps it; a pane with no ticker search
//                  leaves it where it is
// None of these flips, so each of them lost the ticker typed next:
//   K5 (red first) Extended Hours, a control of the host in the strip above, and the bare header itself
//   K6 (red first) a chart type picked in its menu; the button that opened it keeps the keyboard while the menu is there (CONTROL)
//   K7 CONTROL     what stands below the chart, and a menu that stays open after the press, keep it
//   K8             a dialog the host opens: while it is there the chart takes nothing, not even when the pressed row goes; closed, it does (red first)
//   K9 (red first) a row of the ticker's own menu, which is only hidden when it closes
//   K10            a page that is hidden while its popped-out chart is used: the menu a press opens keeps the keyboard, a timeframe gives it back
//   K11 (red first) the chart's own settings window gives the keyboard back to the gear when its cross closes it: the chart takes it from there
//   K12 (red first) beside a card that leaves the page live (the report window) a timeframe and a row of the menu give it back; a window the press
//                  opens over it keeps it
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { render, cleanup, fireEvent, act } from '@testing-library/react'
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

const openWith = vi.fn()
vi.mock('../SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return { default: forwardRef((_props, ref) => { useImperativeHandle(ref, () => ({ openWith: (...a) => openWith(...a) })); return <span>search</span> }) }
})

const { default: ChartPane } = await import('./ChartPane')
const { LayerFrontFocusContext } = await import('../layerPaint')

const N = 40
const bars = Array.from({ length: N }, (_, i) => ({ t: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), o: 10 + i, h: 11 + i, l: 9 + i, c: 10 + i, v: 1000 }))
beforeEach(() => {
  cleanup()
  openWith.mockClear()
  vi.stubGlobal('fetch', vi.fn((url) => Promise.resolve({ ok: true, json: () => Promise.resolve(String(url).includes('/api/bars') ? { bars } : {}) })))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const menuOf = () => document.querySelector('[role="dialog"][aria-label="Timeframes"]')
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
/** The pane in a layer of its own, its region, its timeframe buttons, and how often the chart was asked to take the keyboard. */
function mount({ onSymbolChange = () => {}, front = null, tf = 'D', slots = undefined } = {}) {
  const onTf = vi.fn()
  const view = render(<LayerFrontFocusContext.Provider value={front}><div data-testid="layer">
    <ChartPane sym="AAPL" tf={tf} slots={slots} onTfChange={onTf} onSymbolChange={onSymbolChange} stored={{}} onStore={() => {}} />
  </div></LayerFrontFocusContext.Provider>)
  const region = view.container.querySelector('[role="region"][tabindex="0"]')
  const row = view.container.querySelector('[data-guide="chart.timeframe"]')
  const btn = [...row.querySelectorAll('button')].find((b) => b.textContent === '5m')
  expect([!!region, !!btn], 'NON-VACUITY: the chart and its 5m button').toEqual([true, true])
  return { ...view, onTf, region, btn, asked: vi.spyOn(region, 'focus') }
}
/** A press the way a browser makes it: the control takes the focus, then the click (`detail` 1 by the mouse, 0 by the keyboard). */
const press = (el, detail = 1) => { act(() => { el.focus() }); act(() => { fireEvent.click(el, { detail }) }) }

describe('a timeframe chosen by hand gives the keyboard back to the chart', () => {
  it('K1 (red first) pressed with the mouse: after the paint, and the next letter opens the ticker search', async () => {
    const { onTf, region, btn, asked } = mount()
    press(btn)
    expect(onTf).toHaveBeenCalledWith('5')
    expect([document.activeElement === btn, asked.mock.calls.length], 'nothing of it in the press').toEqual([true, 0])
    await vi.waitFor(() => expect(document.activeElement).toBe(region))
    expect(asked).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(document.activeElement, { key: 'N' })
    expect(openWith).toHaveBeenCalledWith('N')
  })

  it('K2 (red first) picked in the "More timeframes" menu', async () => {
    const { onTf, region, container } = mount()
    press(container.querySelector('[aria-label="More timeframes"]'))
    const row = [...menuOf().querySelectorAll('button')].find((b) => !b.getAttribute('aria-label') && !b.getAttribute('aria-current') && b.textContent.trim())
    press(row)
    expect(onTf).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(menuOf()).toBeNull())
    expect(document.activeElement).toBe(region)
    fireEvent.keyDown(document.activeElement, { key: 'a' })
    expect(openWith).toHaveBeenCalledWith('a')
  })

  it('K3 (red first) the press hid this pane: the front takes the keyboard', async () => {
    const front = vi.fn()
    const { btn, asked, getByTestId } = mount({ front })
    press(btn)
    getByTestId('layer').setAttribute('inert', '')   // (what a flip leaves of the layer that held the button)
    await vi.waitFor(() => expect(front).toHaveBeenCalledTimes(1))
    expect(asked).not.toHaveBeenCalled()
  })

  it('K4 CONTROL pressed with the keyboard, the button keeps it', async () => {
    const { onTf, btn, asked } = mount()
    press(btn, 0)
    expect(onTf).toHaveBeenCalledWith('5')
    await wait(400)
    expect([document.activeElement === btn, asked.mock.calls.length]).toEqual([true, 0])
  })

  it('K4 CONTROL a field the member went to meanwhile keeps it', async () => {
    const { btn, asked } = mount()
    const field = document.body.appendChild(document.createElement('input'))
    try {
      press(btn)
      act(() => { field.focus() })
      await wait(400)
      expect([document.activeElement === field, asked.mock.calls.length]).toEqual([true, 0])
    } finally { field.remove() }
  })

  it('K4 CONTROL a pane with no ticker search leaves it where it is', async () => {
    const { onTf, btn, asked } = mount({ onSymbolChange: null })
    press(btn)
    expect(onTf).toHaveBeenCalledWith('5')
    await wait(400)
    expect([document.activeElement === btn, asked.mock.calls.length]).toEqual([true, 0])
  })
})

describe('...and so does every other press of the mouse above the chart', () => {
  const typed = (key) => { fireEvent.keyDown(document.activeElement, { key }); expect(openWith).toHaveBeenLastCalledWith(key) }
  const top = { top: <div><button type="button" data-testid="tab">AAPL 2</button></div> }

  it.each([
    ['Extended Hours', (c) => [...c.querySelectorAll('[data-guide="chart.session"] button')].find((b) => /ext/i.test(b.textContent))],
    ['a control of the host in the strip above', (c) => c.querySelector('[data-testid="tab"]')],
  ])('K5 (red first) %s', async (_, find) => {
    const { region, container, asked } = mount({ tf: '5', slots: top })
    const el = find(container)
    expect(el, 'NON-VACUITY: it is there').toBeTruthy()
    press(el, 0)
    await wait(300)
    expect([document.activeElement === el, asked.mock.calls.length], 'CONTROL: pressed with the keyboard it keeps it').toEqual([true, 0])
    press(el)
    expect([document.activeElement === el, asked.mock.calls.length], 'nothing of it in the press').toEqual([true, 0])
    await vi.waitFor(() => expect(document.activeElement).toBe(region))
    typed('N')
  })

  it('K5 (red first) the bare header: the press leaves the keyboard nowhere, the chart takes it', async () => {
    const { region, container } = mount()
    act(() => { region.focus(); region.blur() })   // (what a browser does with a press on something that takes no focus)
    act(() => { fireEvent.click(container.querySelector('[data-chrome="chart-head"]'), { detail: 1 }) })
    await vi.waitFor(() => expect(document.activeElement).toBe(region))
    typed('N')
  })

  it('K6 (red first) a chart type picked in its menu; while the menu is open its button keeps the keyboard', async () => {
    const { region, container, asked } = mount()
    const opener = container.querySelector('button[aria-haspopup="menu"][aria-expanded]')
    expect(opener, 'NON-VACUITY: the chart type button').toBeTruthy()
    press(opener)
    await wait(300)
    expect([opener.getAttribute('aria-expanded'), document.activeElement === opener, asked.mock.calls.length]).toEqual(['true', true, 0])
    const rows = [...document.querySelectorAll('[role="menu"] button')].filter((b) => !container.contains(b))
    expect(rows.length, 'NON-VACUITY: its menu').toBeGreaterThan(2)
    press(rows.find((b) => /line/i.test(b.textContent)) || rows[rows.length - 1])
    await vi.waitFor(() => expect(document.activeElement).toBe(region))
    expect(document.querySelector('[role="menu"]')).toBeNull()
    typed('a')
  })

  it('K7 CONTROL below the chart, and in a menu that stays open, nothing changes', async () => {
    const { region, container, asked } = mount()
    const below = region.parentElement.appendChild(document.createElement('button'))
    press(below)
    await wait(300)
    expect([document.activeElement === below, asked.mock.calls.length]).toEqual([true, 0])
    press(container.querySelector('[aria-label="More timeframes"]'))
    await wait(300)
    expect(asked, 'the arrow that opened the menu').not.toHaveBeenCalled()
    const star = [...menuOf().querySelectorAll('button[aria-label]')].find((b) => /favo|star|bar/i.test(b.getAttribute('aria-label')))
    expect(star, 'NON-VACUITY: a star in the menu').toBeTruthy()
    press(star)
    await wait(600)
    expect([!!menuOf(), document.activeElement === region, asked.mock.calls.length]).toEqual([true, false, 0])
  })

  function Host() {
    const [step, setStep] = useState(0)
    return (<>
      <button type="button" data-testid="open" onClick={() => setStep(1)}>Open</button>
      {step > 0 && createPortal(<div role="dialog" aria-modal="true">
        {step === 1 ? <button key="a" type="button" data-testid="next" onClick={() => setStep(2)}>Next</button>
          : <button key="b" type="button" data-testid="done" onClick={() => setStep(0)}>Done</button>}
      </div>, document.body)}
    </>)
  }
  it('K8 a dialog: nothing while it is there, the chart when it has closed (red first)', async () => {
    const { region, asked, getByTestId } = mount({ slots: { top: <Host /> } })
    press(getByTestId('open'))
    await wait(300)
    press(getByTestId('next'))   // (its row goes away with the press, the dialog stays)
    await wait(600)
    expect([!!getByTestId('done'), document.activeElement === document.body, asked.mock.calls.length]).toEqual([true, true, 0])
    press(getByTestId('done'))
    await vi.waitFor(() => expect(document.activeElement).toBe(region))
    typed('N')
  })

  it("K9 (red first) a row of the ticker's own menu", async () => {
    const { region, container, asked } = mount({ slots: { identityDragClass: 'drag', symbolActions: <><button type="button" data-testid="stays">Show funds</button><button type="button" data-close-menu="" data-testid="closes">Open AAPU</button></> } })
    const caret = container.querySelector('[data-guide="chart.symbolActions"]')
    expect(caret, 'NON-VACUITY: the ticker has its menu').toBeTruthy()
    press(caret)
    press(document.querySelector('[data-testid="stays"]'))
    await wait(600)
    expect([document.querySelector('[data-symbol-actions-menu]').hidden, asked.mock.calls.length], 'still open').toEqual([false, 0])
    press(document.querySelector('[data-testid="closes"]'))
    await vi.waitFor(() => expect(document.activeElement).toBe(region))
    expect(document.querySelector('[data-symbol-actions-menu]').hidden).toBe(true)
    typed('a')
  })

  it('K10 of a hidden page (its chart popped out): the menu keeps it, a timeframe gives it back', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    try {
      const { region, container, btn, asked } = mount()
      const more = container.querySelector('[aria-label="More timeframes"]')
      press(more)
      await wait(100)
      expect([!!menuOf(), document.activeElement === more, asked.mock.calls.length]).toEqual([true, true, 0])
      press(more)
      await vi.waitFor(() => expect(document.activeElement).toBe(region))
      expect(menuOf()).toBeNull()
      press(btn)
      await vi.waitFor(() => expect(document.activeElement).toBe(region))
    } finally { hidden.mockRestore() }
  })

  it("K11 (red first) the chart's own settings window, closed by its cross", async () => {
    const { region, container } = mount()
    const win = () => document.querySelector('[role="dialog"][aria-label="Chart settings"]')
    press(container.querySelector('button[aria-label="Chart settings"]'))
    await vi.waitFor(() => expect(win()?.querySelector('[data-modal-close]')).toBeTruthy(), { timeout: 15000 })
    await wait(300)
    expect(document.activeElement === region, 'the window is there').toBe(false)
    press(win().querySelector('[data-modal-close]'))
    await vi.waitFor(() => expect(document.activeElement).toBe(region))
    expect(win()).toBeNull()
    typed('N')
  }, 40000)

  it('K12 (red first) beside a card that leaves the page live; a window the press opens keeps it', async () => {
    const card = document.body.appendChild(document.createElement('div'))
    card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'false')
    try {
      const { region, container, btn, asked, getByTestId } = mount({ slots: { top: <Host /> } })
      press(btn)
      await vi.waitFor(() => expect(document.activeElement).toBe(region))
      press(container.querySelector('[aria-label="More timeframes"]'))
      press([...menuOf().querySelectorAll('button')].find((b) => !b.getAttribute('aria-label') && !b.getAttribute('aria-current') && b.textContent.trim()))
      await vi.waitFor(() => expect(document.activeElement).toBe(region))
      expect(menuOf()).toBeNull()
      asked.mockClear()
      press(getByTestId('open'))
      await wait(600)
      expect([!!getByTestId('next'), asked.mock.calls.length]).toEqual([true, 0])
    } finally { card.remove() }
  })
})
