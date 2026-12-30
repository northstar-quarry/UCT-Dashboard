// ⚡⚡ (2026-12-30, the live page: a timeframe button pressed by a hand's mouse, its chart there 24-63 ms after the click and its current
// candle 84-879 ms behind) THE MOUSE ON THE TIMEFRAME BUTTONS NAMES THEM ALL (`onTfsNear`), so their candles are asked for before one of
// them is pressed:
//   N1 (red first) the mouse on the row TFS_NEAR_MS long: every timeframe of the row, once
//   N2 a mouse on its way across the row, and one that left it: nothing
//   N3 a finger or a pen (it is on the button when it presses it): nothing
//   N4 (red first) a button pressed sooner: at once
//   N5 (red first) on to the next button: named again; the row left and entered anew: from the start
//   N6 (red first) a timeframe in the More timeframes menu, rested on or pressed: that one
//   N7 a host that does not ask: no handler, and the buttons work as ever; the row gone: its wait is over
//   N8 (red first) a chart too narrow for its buttons: the menu's timeframes with those on the row, from a button and from the arrow
import React from 'react'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { cleanup, render, fireEvent } from '@testing-library/react'
import ChartTfBar, { TFS_NEAR_MS, TF_HOVER_REST_MS } from './ChartTfBar'
import { TF_ROW_REST_MS } from '../../../pages/charts/widgets/TimeframeMenu'

const TFS = [['5', '5m'], ['15', '15m'], ['60', '1h'], ['D', '1D']]
const ALL = ['5', '15', '60', 'D']
const styles = { tfBar: 'b', tfBtn: 'btn', tfBtnActive: 'on' }
if (typeof window.PointerEvent !== 'function') {
  window.PointerEvent = class extends MouseEvent { constructor(t, i = {}) { super(t, i); this.pointerType = i.pointerType || '' } }
}
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { cleanup(); vi.useRealTimers() })

function row(props = {}) {
  const onTfsNear = vi.fn(), onTf = vi.fn(), onTfIntent = vi.fn()
  const view = render(<ChartTfBar tf="5" visibleTfs={TFS} onTf={onTf} onTfIntent={onTfIntent} onTfsNear={onTfsNear} showMenu={false} styles={styles} {...props} />)
  const btn = (label) => [...view.container.querySelectorAll('button')].find((b) => b.textContent === label)
  const group = () => view.container.querySelector('[data-guide="chart.timeframe"]')
  const over = (label, pointerType = 'mouse') => fireEvent.pointerOver(btn(label), { pointerType, bubbles: true })
  const leave = () => fireEvent.pointerLeave(group(), { pointerType: 'mouse' })
  const down = (label, init = {}) => fireEvent.pointerDown(btn(label), { pointerType: 'mouse', button: 0, bubbles: true, ...init })
  return { ...view, onTfsNear, onTf, onTfIntent, btn, over, leave, down }
}

describe('ChartTfBar: the mouse on the timeframe buttons', () => {
  it('N1 (red first) names every timeframe of the row, once, TFS_NEAR_MS after it came', () => {
    const r = row()
    r.over('15m')
    vi.advanceTimersByTime(TFS_NEAR_MS - 1)
    expect(r.onTfsNear).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(r.onTfsNear.mock.calls).toEqual([[ALL]])
    vi.advanceTimersByTime(5000)
    expect(r.onTfsNear).toHaveBeenCalledTimes(1)
    expect(TFS_NEAR_MS, 'before the button itself is prepared').toBeLessThan(TF_HOVER_REST_MS)
  })

  it('N2 on its way across, over two buttons and away: nothing', () => {
    const r = row()
    r.over('15m'); vi.advanceTimersByTime(TFS_NEAR_MS / 2); r.over('1h'); vi.advanceTimersByTime(TFS_NEAR_MS / 2 - 1); r.leave()
    vi.advanceTimersByTime(5000)
    expect(r.onTfsNear).not.toHaveBeenCalled()
  })

  it('N3 a finger or a pen, on the row and pressing: nothing; the right button neither', () => {
    const r = row()
    for (const pointerType of ['touch', 'pen']) { r.over('15m', pointerType); r.down('15m', { pointerType }); vi.advanceTimersByTime(5000) }
    r.down('15m', { button: 2 }); vi.advanceTimersByTime(5000)
    expect(r.onTfsNear).not.toHaveBeenCalled()
  })

  it('N4 (red first) a button pressed before that: at once, once', () => {
    const r = row()
    r.over('1h'); r.down('1h')
    expect(r.onTfsNear.mock.calls).toEqual([[ALL]])
    vi.advanceTimersByTime(5000)
    expect(r.onTfsNear).toHaveBeenCalledTimes(1)
    fireEvent.click(r.btn('1h'))
    expect(r.onTf.mock.calls).toEqual([['60']])
  })

  it('N5 (red first) on to the next button: again at once; the row left and entered anew: from the start', () => {
    const r = row()
    r.over('15m'); vi.advanceTimersByTime(TFS_NEAR_MS)
    r.over('1h')
    expect(r.onTfsNear).toHaveBeenCalledTimes(2)
    r.leave(); r.over('1h')
    expect(r.onTfsNear).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(TFS_NEAR_MS)
    expect(r.onTfsNear).toHaveBeenCalledTimes(3)
  })

  it('N6 (red first) a timeframe in the More timeframes menu, rested on or pressed: that one, and it is prepared as before', () => {
    const r = row({ showMenu: true })
    fireEvent.click(r.container.querySelector('button[aria-label="More timeframes"]'))
    const rows = [...document.querySelectorAll('[aria-label="Timeframes"] button')].filter((b) => /^\d+ ?m/i.test(b.textContent.trim()))
    const other = rows.find((b) => b.getAttribute('aria-current') !== 'true')
    expect(other).toBeTruthy()
    fireEvent.pointerEnter(other, { pointerType: 'mouse' })
    vi.advanceTimersByTime(TF_ROW_REST_MS + 1)
    expect(r.onTfsNear.mock.calls).toEqual([[[expect.stringMatching(/^\d+$/)]]])
    expect(r.onTfIntent.mock.calls).toEqual([r.onTfsNear.mock.calls[0][0]])
    fireEvent.pointerDown(other, { pointerType: 'mouse', button: 0, bubbles: true })
    expect([r.onTfsNear.mock.calls.length, r.onTfIntent.mock.calls.length]).toEqual([2, 2])
  })

  it('N7 a host that does not ask, and a row that is gone: nothing', () => {
    const r = row({ onTfsNear: null })
    r.over('15m'); r.down('15m'); vi.advanceTimersByTime(5000); r.leave(); fireEvent.click(r.btn('15m'))
    expect(r.onTf.mock.calls).toEqual([['15']])
    const gone = row()
    gone.over('15m'); gone.unmount(); vi.advanceTimersByTime(5000)
    expect(gone.onTfsNear).not.toHaveBeenCalled()
  })

  it('N8 (red first) too narrow for its buttons, the others in the menu: they are named with the row, from a button and from the arrow', () => {
    const r = row({ showMenu: true, visibleTfs: [['5', '5m'], ['D', '1D']] })
    const all = ['5', 'D', '1', '15', '30', '60']
    r.over('1D'); vi.advanceTimersByTime(TFS_NEAR_MS)
    expect(r.onTfsNear.mock.calls).toEqual([[all]])
    r.leave(); r.onTfsNear.mockClear()
    const arrow = r.container.querySelector('button[aria-label="More timeframes"]')
    fireEvent.pointerOver(arrow, { pointerType: 'mouse', bubbles: true })
    vi.advanceTimersByTime(TFS_NEAR_MS - 1)
    expect(r.onTfsNear).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(r.onTfsNear.mock.calls).toEqual([[all]])
    r.leave(); r.onTfsNear.mockClear()
    fireEvent.pointerDown(arrow, { pointerType: 'mouse', button: 0, bubbles: true })
    expect(r.onTfsNear.mock.calls, 'the arrow pressed sooner').toEqual([[all]])
  })
})
