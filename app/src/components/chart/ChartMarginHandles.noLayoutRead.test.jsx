// @vitest-environment jsdom
// THE MARGIN HANDLES READ NO LAYOUT IN A FRAME (2026-12-02, cloud scoreboard 46816861929: `getBoundingClientRect <- tick`
// was 12.2 s of self time inside 80 arrow presses) AND, SINCE THE SAME DAY'S OWNER ASK, ARE ALWAYS ON SCREEN.
//
// Owner 12-02: the arrows were hard to see ("we should have it be standard easier to see and fit whatever color the
// user has as their canvas settings") and the gap arrow belongs in the PRICE pane. So every chart is followed (no hover
// gate), the hidden double-buffer layer included (so a revealed chart is already right), and the price of that is held
// at: no layout read in any frame, ever; the box is measured only by the ResizeObserver and at a drag's start.
//
//   A  every chart is followed: mount, range change, size change, saved value; never a read in a frame
//   H  a chart in a hidden layer is followed too, from the cached box, reading nothing
//   G  the gap arrow sits on the bottom edge of the candles' own pane, whatever panes are below
//   I  each arrow wears an ink fitted to the canvas at its height (or the member's color), with a canvas halo
//   R  a right-click (or a touch long-press) on an arrow reports it and reaches nothing behind it
//   S  the stylesheet: arrows and the bar count always show; set = filled, Auto = outline; the guide only in a drag
//   C  the handles are placed where they always were, through every drag (one measurement at a drag's start)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { useRef } from 'react'
import { _sharedPending } from './adaptiveFrameLoop'
import { BOARD_LAYER_CLASS } from './boardLayer'
import ChartMarginHandles from './ChartMarginHandles'
import { contrastRatio, canvasAt } from './marginArrowInk'
import { parseColor } from '../../utils/dividerColor'

const styles = new Proxy({}, { get: (_, k) => String(k) })

// ── the page: a wrapper at (100, 50), the chart container 30 px below its top, 426 px tall ──
let rects, reads, frames, frameSeq, observers, chartState, subs, applied, commits
const rectOf = (el) => {
  const r = el.dataset.rect ? rects[el.dataset.rect] : { left: 0, top: 0, width: 0, height: 0 }
  return { ...r, right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top }
}
const flushFrame = () => act(() => { const due = [...frames.values()]; frames.clear(); for (const f of due) f(performance.now()) })
const fireResize = () => act(() => { for (const o of observers) o.cb([], o) })

function fakeChart() {
  const ts = {
    width: () => chartState.plotW,
    height: () => chartState.timeH,
    options: () => ({ barSpacing: chartState.barSpacing }),
    scrollPosition: () => chartState.scroll,
    scrollToPosition: (v) => { chartState.scroll = v },
    subscribeVisibleLogicalRangeChange: (fn) => subs.range.add(fn),
    unsubscribeVisibleLogicalRangeChange: (fn) => subs.range.delete(fn),
    subscribeSizeChange: (fn) => subs.size.add(fn),
    unsubscribeSizeChange: (fn) => subs.size.delete(fn),
  }
  return { timeScale: () => ts, priceScale: () => ({ width: () => chartState.axisW }),
    panes: () => (chartState.panes || []).map((h) => ({ getHeight: () => h })) }
}

function Harness({ hidden = false, inert = false, topPct = null, bottomPct = null, gapBars = null,
  canvasTop = '#0e0f0d', canvasBottom = '#0e0f0d', handleColor = null, onHandleMenu }) {
  const chartRef = useRef(null)
  if (chartRef.current == null) chartRef.current = fakeChart()
  const containerRef = useRef(null)
  // the candles' pane: chartState.panes (heights, top to bottom) and chartState.paneIndex, read when the component asks
  const seriesRef = useRef({ getPane: () => ({
    getHeight: () => (chartState.panes ? chartState.panes[chartState.paneIndex] : chartState.paneH),
    paneIndex: () => chartState.paneIndex || 0,
  }) })
  const mainPriceScale = () => ({
    options: () => ({ scaleMargins: chartState.sm }),
    applyOptions: (o) => { applied.push(o); chartState.sm = o.scaleMargins },
  })
  return (
    <div data-testid="layer" className={hidden ? BOARD_LAYER_CLASS : 'shown'} inert={inert || undefined}>
      <div data-testid="wrapper" data-rect="wrapper">
        <div ref={containerRef} data-rect="container" />
        <ChartMarginHandles styles={styles} chartRef={chartRef} containerRef={containerRef} candleSeriesRef={seriesRef}
          mainPriceScale={mainPriceScale} ready topPct={topPct} bottomPct={bottomPct} gapBars={gapBars}
          canvasTop={canvasTop} canvasBottom={canvasBottom} handleColor={handleColor} onHandleMenu={onHandleMenu}
          onVerticalStart={() => {}} onCommit={(f, v) => commits.push([f, v])} />
      </div>
    </div>
  )
}

const q = (c, which) => c.querySelector(`[data-which="${which}"]`)
const tf = (c, which) => q(c, which).style.transform
const pointer = (el, type, init = {}) => act(() => {
  const e = new MouseEvent(type, { bubbles: type !== 'pointerenter' && type !== 'pointerleave', cancelable: true, button: 0, ...init })
  Object.defineProperty(e, 'pointerId', { value: 1 })
  Object.defineProperty(e, 'pointerType', { value: init.pointerType || 'mouse' })
  el.dispatchEvent(e)
})
const rangeChange = () => act(() => { for (const fn of [...subs.range]) fn() })
const sizeChange = () => act(() => { for (const fn of [...subs.size]) fn() })
// mounted, measured by the observer's first callback, placed in the next frame
const mountPlaced = async (ui) => { const r = render(ui); await flushFrame(); await fireResize(); await flushFrame(); return r }

beforeEach(() => {
  rects = { wrapper: { left: 100, top: 50, width: 860, height: 470 }, container: { left: 100, top: 80, width: 860, height: 426 } }
  reads = { rect: 0, offset: 0 }
  frames = new Map()
  frameSeq = 0
  observers = []
  subs = { range: new Set(), size: new Set() }
  applied = []
  commits = []
  chartState = { plotW: 800, axisW: 60, timeH: 26, paneH: 400, barSpacing: 10, scroll: 5, sm: { top: 0.1, bottom: 0.1 } }
  vi.stubGlobal('requestAnimationFrame', (fn) => { const id = ++frameSeq; frames.set(id, fn); return id })
  vi.stubGlobal('cancelAnimationFrame', (id) => { frames.delete(id) })
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb) { this.cb = cb; this.els = []; observers.push(this) }
    observe(el) { this.els.push(el) }
    disconnect() { const i = observers.indexOf(this); if (i >= 0) observers.splice(i, 1) }
  })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function () { reads.rect++; return rectOf(this) })
  for (const k of ['offsetTop', 'offsetLeft', 'offsetWidth', 'offsetHeight', 'clientWidth', 'clientHeight']) {
    vi.spyOn(HTMLElement.prototype, k, 'get').mockImplementation(() => { reads.offset++; return 0 })
  }
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('A: every chart is followed, and no frame reads layout', () => {
  it('A1 the box comes from the observer, never a frame: the mount places once the observer has measured', async () => {
    const { getByTestId, container } = render(<Harness />)
    await flushFrame()                       // the mount's frame, before any measurement: nothing to place, nothing read
    expect(reads).toEqual({ rect: 0, offset: 0 })
    expect(getByTestId('chart-margin-handles').hasAttribute('data-off')).toBe(true)
    await fireResize()                       // the observer's first callback measures (after layout) and asks a frame
    expect(reads).toEqual({ rect: 2, offset: 0 })
    expect(_sharedPending()).toBe(1)
    await flushFrame()
    expect(reads).toEqual({ rect: 2, offset: 0 })
    expect(getByTestId('chart-margin-handles').hasAttribute('data-off')).toBe(false)
    expect(tf(container, 'top')).toBe('translate(800px, 70px)')
  })

  it('A2 a range change on a chart nobody points at is followed in one shared frame, reading nothing; an unchanged one writes nothing', async () => {
    const { container } = await mountPlaced(<Harness />)
    const before = { ...reads }
    chartState.scroll = 12
    await rangeChange()
    await sizeChange()
    expect(_sharedPending()).toBe(1)
    await flushFrame()
    expect(tf(container, 'gap')).toBe('translate(675px, 410px)')
    q(container, 'gap').style.transform = 'translate(1px, 1px)'
    await rangeChange()
    await flushFrame()
    expect(tf(container, 'gap')).toBe('translate(1px, 1px)')
    expect(reads).toEqual(before)
  })

  it('A3 a saved value changing re-marks the handle in the next frame, reading nothing', async () => {
    const { container, rerender } = await mountPlaced(<Harness />)
    const before = { ...reads }
    rerender(<Harness bottomPct={15} />)
    expect(_sharedPending()).toBe(1)
    await flushFrame()
    expect(q(container, 'bottom').hasAttribute('data-set')).toBe(true)
    expect(reads).toEqual(before)
  })

  it('A4 a resize re-measures in the observer and the next frame follows, with no pointer anywhere', async () => {
    const { container } = await mountPlaced(<Harness />)
    rects.container = { left: 110, top: 100, width: 850, height: 406 }
    chartState.plotW = 790; chartState.paneH = 380
    await fireResize()
    const afterObserver = { ...reads }
    await flushFrame()
    expect(reads).toEqual(afterObserver)
    expect(tf(container, 'top')).toBe('translate(800px, 88px)')
  })

  it('A5 frames asked for at unmount are dropped', async () => {
    const { rerender, unmount } = await mountPlaced(<Harness />)
    rerender(<Harness bottomPct={15} />)
    await rangeChange()
    expect(_sharedPending()).toBe(1)
    unmount()
    expect(_sharedPending()).toBe(0)
    expect(frames.size).toBe(0)
  })
  it('A6 no observer callback ever arrives (a popped-out window, an observer that never reports): a one-shot timer measures, outside any frame', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { container } = render(<Harness />)
    await flushFrame()
    expect(reads).toEqual({ rect: 0, offset: 0 })
    await act(() => { vi.advanceTimersByTime(300) })
    expect(reads).toEqual({ rect: 2, offset: 0 })
    await flushFrame()
    expect(tf(container, 'top')).toBe('translate(800px, 70px)')
    vi.useRealTimers()
  })

  it('A7 the bar count is rewritten only when it changes', async () => {
    const { container } = await mountPlaced(<Harness />)
    const label = q(container, 'gap').querySelector('span')
    const node = label.firstChild
    chartState.plotW = 790      // the chart moved, the count did not
    await sizeChange()
    await flushFrame()
    expect(tf(container, 'gap')).toBe('translate(735px, 410px)')
    expect(label.firstChild).toBe(node)
    expect(label.textContent).toBe('5')
  })

  it('A8 a mount asks for no frame before there is a box to place from', async () => {
    render(<Harness />)
    expect(_sharedPending()).toBe(0)
  })
})

describe('H: a chart in a hidden layer is followed too, so revealing it shows the right spot', () => {
  for (const [name, props] of [['a chart slot / bare layer', { hidden: true }], ['a kept board (inert)', { inert: true }]]) {
    it(`H1 ${name}: placed and followed from the cached box, reading nothing in a frame`, async () => {
      const { container, rerender } = render(<Harness {...props} />)
      await fireResize()
      const afterObserver = { ...reads }
      await flushFrame()
      expect(tf(container, 'gap')).toBe('translate(745px, 410px)')
      chartState.scroll = 12               // the flip retargets the hidden chart
      await rangeChange()
      await flushFrame()
      expect(tf(container, 'gap')).toBe('translate(675px, 410px)')
      rerender(<Harness />)                 // revealed: already right, no pointer move needed
      expect(tf(container, 'gap')).toBe('translate(675px, 410px)')
      expect(reads).toEqual(afterObserver)
    })
  }
})

describe('G: the gap arrow lives in the candles\' pane', () => {
  it('G1 one pane: its box ends on the price pane\'s bottom edge, not under the time axis', async () => {
    const { container } = await mountPlaced(<Harness />)
    expect(tf(container, 'gap')).toBe('translate(745px, 410px)')   // oy 30 + pane 400 - box 20
  })
  it('G2 candles in pane 1 with two panes below: still that pane\'s bottom', async () => {
    chartState.panes = [80, 300, 60, 50]; chartState.paneIndex = 1
    const { container } = await mountPlaced(<Harness />)
    // paneTop = 80 + 1 separator; y = 30 + 81 + 300 - 20
    expect(tf(container, 'gap')).toBe('translate(745px, 391px)')
    expect(tf(container, 'top')).toBe('translate(800px, 141px)')     // 30 + 81 + 0.1 * 300
  })
})

describe('I: the ink fits the canvas at each arrow\'s height', () => {
  const lumOf = (c) => { const [r, g, b] = parseColor(c); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
  it('I1 a white-to-dark gradient: the top arrow is dark, the gap arrow light; both clear 4.5:1; vars and data-ink agree', async () => {
    const { container } = await mountPlaced(<Harness canvasTop="#ffffff" canvasBottom="#0e0f0d" />)
    const top = q(container, 'top'), gap = q(container, 'gap')
    expect(lumOf(top.dataset.ink)).toBeLessThan(lumOf(canvasAt('#ffffff', '#0e0f0d', (0.1 * 400) / 426)))
    expect(lumOf(gap.dataset.ink)).toBeGreaterThan(lumOf(canvasAt('#ffffff', '#0e0f0d', (400 - 9) / 426)))
    for (const [el, t] of [[top, (0.1 * 400) / 426], [gap, (400 - 9) / 426]]) {
      expect(el.style.getPropertyValue('--m-ink')).toBe(el.dataset.ink)
      expect(contrastRatio(parseColor(el.dataset.ink), parseColor(canvasAt('#ffffff', '#0e0f0d', t)))).toBeGreaterThanOrEqual(4.5)
      expect(el.style.getPropertyValue('--m-halo')).not.toBe('')
    }
  })
  it('I2 the member\'s color wins on every arrow; the canvas changing re-inks in the next frame', async () => {
    const { container, rerender } = await mountPlaced(<Harness canvasTop="#ffffff" canvasBottom="#ffffff" handleColor="#ff00aa" />)
    for (const w of ['top', 'bottom', 'gap']) expect(q(container, w).dataset.ink).toBe('rgb(255, 0, 170)')
    rerender(<Harness canvasTop="#0e0f0d" canvasBottom="#0e0f0d" />)
    expect(_sharedPending()).toBe(1)
    await flushFrame()
    expect(lumOf(q(container, 'top').dataset.ink)).toBeGreaterThan(lumOf('#0e0f0d'))
    expect(q(container, 'top').dataset.ink).not.toBe('rgb(255, 0, 170)')
  })
})

describe('R: right-click an arrow for its color', () => {
  it('R1 a right-click reports the arrow and its point, is prevented, and reaches nothing behind the arrow', async () => {
    const menus = []
    const { container, getByTestId } = await mountPlaced(<Harness onHandleMenu={(...a) => menus.push(a)} />)
    const behind = vi.fn()
    getByTestId('layer').addEventListener('contextmenu', behind)
    let ev
    await act(() => {
      ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 905, clientY: 440 })
      q(container, 'bottom').dispatchEvent(ev)
    })
    expect(menus).toEqual([['bottom', 905, 440, document]])
    expect(ev.defaultPrevented).toBe(true)
    expect(behind).not.toHaveBeenCalled()
  })
  it('R2 a touch held still for 450 ms opens it (and saves nothing); a touch that moves 10 px+ does not', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const menus = []
    const { container } = await mountPlaced(<Harness onHandleMenu={(...a) => menus.push(a)} />)
    const gap = q(container, 'gap')
    await pointer(gap, 'pointerdown', { clientX: 845, clientY: 470, pointerType: 'touch' })
    await act(() => { vi.advanceTimersByTime(460) })
    expect(menus).toEqual([['gap', 845, 470, document]])
    await pointer(gap, 'pointerup', { clientX: 845, clientY: 470, pointerType: 'touch' })
    expect(commits).toEqual([])
    await pointer(gap, 'pointerdown', { clientX: 845, clientY: 470, pointerType: 'touch' })
    await pointer(gap, 'pointermove', { clientX: 830, clientY: 470, pointerType: 'touch' })
    await act(() => { vi.advanceTimersByTime(460) })
    expect(menus.length).toBe(1)
    await pointer(gap, 'pointerup', { clientX: 830, clientY: 470, pointerType: 'touch' })
    vi.useRealTimers()
  })
  it('R3 a finger held on the TOP arrow with a few px of jitter opens the picker and moves no margin', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const menus = []
    const { container } = await mountPlaced(<Harness onHandleMenu={(...a) => menus.push(a.slice(0, 3))} />)
    const top = q(container, 'top')
    await pointer(top, 'pointerdown', { clientX: 905, clientY: 120, pointerType: 'touch' })
    await pointer(top, 'pointermove', { clientX: 906, clientY: 122, pointerType: 'touch' })
    await pointer(top, 'pointermove', { clientX: 904, clientY: 118, pointerType: 'touch' })
    await act(() => { vi.advanceTimersByTime(460) })
    expect(menus).toEqual([['top', 905, 120]])
    await pointer(top, 'pointerup', { clientX: 904, clientY: 118, pointerType: 'touch' })
    expect(applied).toEqual([])
    expect(commits).toEqual([])
    vi.useRealTimers()
  })
})

describe('S: the stylesheet', () => {
  const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'StockChart.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }))
  const about = (cls) => rules.filter((r) => new RegExp(`\\.${cls}(?![\\w-])`).test(r.sel))

  it('S1 the arrows and the bar count always show: no rule makes them faint, nothing waits for a hover', () => {
    for (const cls of ['marginHandle', 'marginGapLabel']) {
      const mine = about(cls)
      expect(mine.length).toBeGreaterThan(0)   // the fixture can fail: the rules are really found
      for (const r of mine) {
        const m = /opacity:\s*([\d.]+)/.exec(r.body)
        if (m) expect(Number(m[1]), r.sel).toBe(1)
        expect(r.sel, r.sel).not.toMatch(/\.wrapper:hover/)
      }
    }
  })
  it('S2 set = filled, Auto = outline, both in the ink; the halo is the canvas', () => {
    const ink = about('marginInk'), halo = about('marginHalo')
    const base = ink.find((r) => r.sel === '.marginInk')
    expect(base.body).toMatch(/fill:\s*none/)
    expect(base.body).toMatch(/stroke:\s*var\(--m-ink/)
    expect(ink.some((r) => /\[data-set\]/.test(r.sel) && /fill:\s*var\(--m-ink/.test(r.body))).toBe(true)
    expect(halo.find((r) => r.sel === '.marginHalo').body).toMatch(/stroke:\s*var\(--m-halo/)
  })
  it('S4 the gap handle: only its arrow row takes the pointer; the bar count under it lets a click through to the chart, and the box fits both', () => {
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'ChartMarginHandles.jsx'), 'utf8')
    const boxH = Number(/const GAP_BOX_H = (\d+)/.exec(src)?.[1])
    const px = (body, prop) => Number(new RegExp(`(?:^|[;\\s])${prop}:\\s*(\\d+)px`).exec(body)?.[1])
    const handle = about('marginHandleX').find((r) => r.sel === '.marginHandleX').body
    const label = about('marginGapLabel').find((r) => r.sel === '.marginGapLabel').body
    expect(label).toMatch(/pointer-events:\s*none/)
    expect(label).toMatch(/position:\s*absolute/)
    const rowH = px(handle, 'height'), labelTop = px(label, 'top'), labelH = px(label, 'line-height')
    expect(rowH).toBeGreaterThanOrEqual(10)                 // the 10 px arrow fits its row
    expect(labelTop).toBeGreaterThanOrEqual(rowH)           // the count sits under the row, not over the arrow
    expect(labelTop + labelH).toBe(boxH)                    // and the reserved box ends exactly at the count's bottom
  })
  it('S3 the guide shows only while a handle is held (`data-show`, written only in a drag)', () => {
    const guide = about('marginGuide')
    expect(guide.find((r) => r.sel === '.marginGuide').body).toMatch(/display:\s*none/)
    for (const r of guide) if (/display:\s*block/.test(r.body)) expect(r.sel).toMatch(/\[data-show\]/)
  })
})

describe('C: the handles are where they always were', () => {
  it('C1 all three are placed from the one measurement the observer makes, then followed with no read', async () => {
    const { getByTestId, container } = await mountPlaced(<Harness topPct={10} />)
    expect(getByTestId('chart-margin-handles').hasAttribute('data-off')).toBe(false)
    // x = ox + plotW; top y = oy + top * paneH; bottom y = oy + (1 - bottom) * paneH
    expect(tf(container, 'top')).toBe('translate(800px, 70px)')
    expect(tf(container, 'bottom')).toBe('translate(800px, 390px)')
    // gap x = plotW - scroll * barSpacing - barSpacing / 2; y = oy + paneTop + paneH - 20 (the price pane's bottom)
    expect(tf(container, 'gap')).toBe('translate(745px, 410px)')
    expect(q(container, 'top').hasAttribute('data-set')).toBe(true)
    expect(q(container, 'bottom').hasAttribute('data-set')).toBe(false)
    expect(q(container, 'gap').textContent).toBe('5')
    expect(reads).toEqual({ rect: 2, offset: 0 })
    // a pan under the pointer follows, with no further read
    chartState.scroll = 12
    await rangeChange()
    await flushFrame()
    expect(tf(container, 'gap')).toBe('translate(675px, 410px)')
    expect(reads).toEqual({ rect: 2, offset: 0 })
  })

  it('C1c a saved value changing under the pointer re-marks the handle in the next frame', async () => {
    const { container, rerender } = await mountPlaced(<Harness />)
    expect(q(container, 'bottom').hasAttribute('data-set')).toBe(false)
    rerender(<Harness bottomPct={15} />)
    expect(_sharedPending()).toBe(1)
    await flushFrame()
    expect(q(container, 'bottom').hasAttribute('data-set')).toBe(true)
  })

  it('C2 a resize re-measures (in the observer, never in a frame) and the handles move with the chart', async () => {
    const { container } = await mountPlaced(<Harness />)
    expect(observers.length).toBe(1)
    expect(observers[0].els.length).toBe(2)   // the wrapper and the chart container
    expect(tf(container, 'top')).toBe('translate(800px, 70px)')
    // a toolbar row appears above the chart: the container sits 20 px lower and is 20 px shorter
    rects.container = { left: 110, top: 100, width: 850, height: 406 }
    chartState.plotW = 790; chartState.paneH = 380
    await fireResize()
    const afterObserver = { ...reads }
    await flushFrame()
    expect(reads).toEqual(afterObserver)   // the frame itself read nothing
    expect(tf(container, 'top')).toBe('translate(800px, 88px)')      // 10 + 790, 50 + 0.1 * 380
    expect(tf(container, 'bottom')).toBe('translate(800px, 392px)')  // 50 + 0.9 * 380
    expect(tf(container, 'gap')).toBe('translate(745px, 410px)')     // 10 + 735, 50 + 380 - 20
  })

  it('C3 a price-axis drag (the margins change with no chart event) is followed on the pointer move; a still chart is not rewritten', async () => {
    const { getByTestId, container } = await mountPlaced(<Harness />)
    const w = getByTestId('wrapper')
    const before = { ...reads }
    // nothing changed: the move writes nothing (a sentinel written by hand survives)
    q(container, 'top').style.transform = 'translate(1px, 1px)'
    await pointer(w, 'pointermove')
    expect(_sharedPending()).toBe(1)
    await flushFrame()
    expect(tf(container, 'top')).toBe('translate(1px, 1px)')
    // the axis drag moved the margins
    chartState.sm = { top: 0.25, bottom: 0.05 }
    await pointer(w, 'pointermove')
    await pointer(w, 'pointermove')
    expect(_sharedPending()).toBe(1)   // at most one frame however many moves
    await flushFrame()
    expect(tf(container, 'top')).toBe('translate(800px, 130px)')     // 30 + 0.25 * 400
    expect(tf(container, 'bottom')).toBe('translate(800px, 410px)')  // 30 + 0.95 * 400
    expect(reads).toEqual(before)
  })

  it('C4 a top-handle drag: measured once at its start, every move placed with no read, released into the saved margin', async () => {
    const { getByTestId, container } = await mountPlaced(<Harness />)
    // the page scrolled the wrapper since the last measurement: the drag must start from where the chart IS
    rects.wrapper = { ...rects.wrapper, top: 60 }
    rects.container = { ...rects.container, top: 90 }
    const top = q(container, 'top')
    const before = reads.rect
    await pointer(top, 'pointerdown', { clientX: 905, clientY: 130 })
    expect(reads.rect).toBe(before + 2)
    expect(getByTestId('chart-margin-handles').getAttribute('data-dragging')).toBe('top')
    for (const [y, frac] of [[150, 0.15], [190, 0.25], [170, 0.2]]) {
      await pointer(top, 'pointermove', { clientX: 905, clientY: y })   // pane top on the page = 60 + 30
      expect(applied[applied.length - 1]).toEqual({ autoScale: true, scaleMargins: { top: frac, bottom: 0.1 } })
      expect(tf(container, 'top')).toBe(`translate(800px, ${30 + frac * 400}px)`)
    }
    expect(reads.rect).toBe(before + 2)
    await pointer(top, 'pointerup', { clientX: 905, clientY: 170 })
    expect(commits).toEqual([['topMargin', 20]])
    expect(getByTestId('chart-margin-handles').hasAttribute('data-dragging')).toBe(false)
    expect(reads.offset).toBe(0)
  })

  it('C4b the page scrolling under a held handle: the next move still reads the pointer against where the chart is now', async () => {
    const { container } = await mountPlaced(<Harness />)
    const top = q(container, 'top')
    await pointer(top, 'pointerdown', { clientX: 905, clientY: 120 })
    rects.wrapper = { ...rects.wrapper, top: 10 }      // the page scrolled 40 px
    rects.container = { ...rects.container, top: 40 }
    await act(() => { window.dispatchEvent(new Event('scroll')) })
    await pointer(top, 'pointermove', { clientX: 905, clientY: 120 })   // pane top on the page = 10 + 30: 80 px in = 0.2
    expect(applied[applied.length - 1]).toEqual({ autoScale: true, scaleMargins: { top: 0.2, bottom: 0.1 } })
    await pointer(top, 'pointerup', { clientX: 905, clientY: 120 })
    // released: the page scrolling no longer measures anything
    const before = reads.rect
    await act(() => { window.dispatchEvent(new Event('scroll')) })
    expect(reads.rect).toBe(before)
  })

  it('C4c a held handle keeps the chart followed after the pointer leaves the chart (the pointer is captured)', async () => {
    const { getByTestId, container } = await mountPlaced(<Harness />)
    const w = getByTestId('wrapper')
    const top = q(container, 'top')
    await pointer(top, 'pointerdown', { clientX: 905, clientY: 120 })
    await pointer(w, 'pointerleave')
    chartState.scroll = 12
    await rangeChange()
    expect(_sharedPending()).toBe(1)
    await flushFrame()
    expect(tf(container, 'gap')).toBe('translate(675px, 410px)')
    await pointer(top, 'pointerup', { clientX: 905, clientY: 120 })
  })

  it('C5 a right-gap drag scrolls the chart to the bar under the pointer and saves it', async () => {
    const { container } = await mountPlaced(<Harness />)
    const gap = q(container, 'gap')
    const before = reads.rect
    await pointer(gap, 'pointerdown', { clientX: 845, clientY: 485 })
    await pointer(gap, 'pointermove', { clientX: 795, clientY: 485 })   // x in the plot = 795 - 100 = 695: (800 - 695) / 10 - 0.5 = 10
    expect(chartState.scroll).toBe(10)
    expect(tf(container, 'gap')).toBe('translate(695px, 410px)')
    await pointer(gap, 'pointerup', { clientX: 795, clientY: 485 })
    expect(commits).toEqual([['rightMargin', 10]])
    expect(reads.rect).toBe(before + 2)
  })

  it('C7 a chart with no price axis yet turns the handles off; the same geometry back turns them on again', async () => {
    const { getByTestId, container } = await mountPlaced(<Harness />)
    const w = getByTestId('wrapper'), layer = getByTestId('chart-margin-handles')
    chartState.axisW = 0
    await pointer(w, 'pointermove')
    await flushFrame()
    expect(layer.hasAttribute('data-off')).toBe(true)
    chartState.axisW = 60
    await pointer(w, 'pointermove')
    await flushFrame()
    expect(layer.hasAttribute('data-off')).toBe(false)
    expect(tf(container, 'top')).toBe('translate(800px, 70px)')
  })

  it('C6 an unmount unsubscribes and disconnects', async () => {
    const { unmount } = render(<Harness />)
    unmount()
    expect(subs.range.size).toBe(0)
    expect(subs.size.size).toBe(0)
    expect(observers.length).toBe(0)
  })
})
