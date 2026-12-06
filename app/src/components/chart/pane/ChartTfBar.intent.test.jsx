// ⚡ (2026-12-03) A LEFT MOUSE PRESS ON A TIMEFRAME BUTTON NAMES ITS TIMEFRAME before the click (`onTfIntent`), so the
// double buffer prepares it (useDoubleBuffer `prepareTf`):
//   B1 a left mouse press on another timeframe calls onTfIntent with its code; the click still presses it
//   B2 the current timeframe, a touch press and a right press name nothing; no onTfIntent: no handler at all
// Mutation proof: the button's onPointerDown removed -> B1 red; its guard removed -> B2 red.
import React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import ChartTfBar, { TF_HOVER_REST_MS } from './ChartTfBar'
import { TF_ROW_REST_MS } from '../../../pages/charts/widgets/TimeframeMenu'

const TFS = [['15', '15m'], ['60', '1h'], ['D', '1D']]
const styles = { tfBar: 'b', tfBtn: 'btn', tfBtnActive: 'on' }
const btn = (c, label) => [...c.querySelectorAll('button')].find((b) => b.textContent === label)
const pd = (el, init) => fireEvent.pointerDown(el, { bubbles: true, ...init })
if (typeof window.PointerEvent !== 'function') {
  window.PointerEvent = class extends MouseEvent { constructor(t, i = {}) { super(t, i); this.pointerType = i.pointerType || '' } }
}

describe('ChartTfBar: a press on a timeframe button', () => {
  it('B1 a left mouse press on another timeframe names it; the click still presses it', () => {
    const onTf = vi.fn(); const onTfIntent = vi.fn()
    const { container } = render(<ChartTfBar tf="D" visibleTfs={TFS} onTf={onTf} onTfIntent={onTfIntent} showMenu={false} styles={styles} />)
    pd(btn(container, '1h'), { pointerType: 'mouse', button: 0 })
    expect(onTfIntent.mock.calls).toEqual([['60']])
    fireEvent.click(btn(container, '1h'))
    expect(onTf.mock.calls).toEqual([['60']])
  })

  it('B2 the current timeframe, a touch press and a right press name nothing', () => {
    const onTfIntent = vi.fn()
    const { container } = render(<ChartTfBar tf="D" visibleTfs={TFS} onTf={() => {}} onTfIntent={onTfIntent} showMenu={false} styles={styles} />)
    pd(btn(container, '1D'), { pointerType: 'mouse', button: 0 })
    pd(btn(container, '15m'), { pointerType: 'touch', button: 0 })
    pd(btn(container, '1h'), { pointerType: 'mouse', button: 2 })
    expect(onTfIntent).not.toHaveBeenCalled()
  })
})

describe('ChartTfBar: a press on a timeframe in the More timeframes menu', () => {
  it('B3 a left mouse press on a menu timeframe names it; the shown one names nothing', () => {
    const onTfIntent = vi.fn()
    const { container } = render(<ChartTfBar tf="D" visibleTfs={TFS} onTf={() => {}} onTfIntent={onTfIntent} showMenu styles={styles} />)
    fireEvent.click(container.querySelector('button[aria-label="More timeframes"]'))
    const target = [...document.querySelectorAll('[aria-label="Timeframes"] button')].find((b) => b.getAttribute('aria-current') !== 'true' && /\d|W|M/.test(b.textContent) && b.textContent.trim() !== '')
    expect(target).toBeTruthy()
    pd(target, { pointerType: 'mouse', button: 0 })
    expect(onTfIntent).toHaveBeenCalledTimes(1)
    const shown = [...document.querySelectorAll('[aria-label="Timeframes"] button[aria-current="true"]')][0]
    if (shown) pd(shown, { pointerType: 'mouse', button: 0 })
    expect(onTfIntent).toHaveBeenCalledTimes(1)
  })
})

// ⚡ (2026-12-03) B4/B5 THE RESTING POINTER: a mouse resting TF_HOVER_REST_MS on another timeframe names it; one that leaves
// sooner, a touch, or the shown timeframe names nothing. Mutation proof: the rest timer's call removed -> B4 red; the
// leave's cancel removed -> B5 red.
describe('ChartTfBar: the pointer resting on a timeframe button', () => {
  it('B4 a mouse resting on another timeframe names it once, after the rest', () => {
    vi.useFakeTimers()
    try {
      const onTfIntent = vi.fn()
      const { container } = render(<ChartTfBar tf="D" visibleTfs={TFS} onTf={() => {}} onTfIntent={onTfIntent} showMenu={false} styles={styles} />)
      fireEvent.pointerEnter(btn(container, '1h'), { pointerType: 'mouse' })
      vi.advanceTimersByTime(TF_HOVER_REST_MS - 5)
      expect(onTfIntent).not.toHaveBeenCalled()
      vi.advanceTimersByTime(10)
      expect(onTfIntent.mock.calls).toEqual([['60']])
    } finally { vi.useRealTimers() }
  })
  it('B5 a pointer that leaves before the rest, a touch, and the shown timeframe name nothing', () => {
    vi.useFakeTimers()
    try {
      const onTfIntent = vi.fn()
      const { container } = render(<ChartTfBar tf="D" visibleTfs={TFS} onTf={() => {}} onTfIntent={onTfIntent} showMenu={false} styles={styles} />)
      fireEvent.pointerEnter(btn(container, '1h'), { pointerType: 'mouse' })
      vi.advanceTimersByTime(TF_HOVER_REST_MS / 2)
      fireEvent.pointerLeave(btn(container, '1h'), { pointerType: 'mouse' })
      fireEvent.pointerEnter(btn(container, '15m'), { pointerType: 'touch' })
      fireEvent.pointerEnter(btn(container, '1D'), { pointerType: 'mouse' })
      vi.advanceTimersByTime(TF_HOVER_REST_MS * 3)
      expect(onTfIntent).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })
})

// ⚡ (2026-12-04) B6/B7 THE POINTER RESTING ON A MENU ROW names its timeframe as a bar button's does (TimeframeMenu
// TF_ROW_REST_MS). Mutation proof: the row's rest call removed -> B6 red; the leave's cancel removed -> B7 red.
describe('ChartTfBar: the pointer resting on a row of the More timeframes menu', () => {
  const open = (onTfIntent) => {
    const { container } = render(<ChartTfBar tf="D" visibleTfs={TFS} onTf={() => {}} onTfIntent={onTfIntent} showMenu styles={styles} />)
    fireEvent.click(container.querySelector('button[aria-label="More timeframes"]'))
    const rows = [...document.querySelectorAll('[aria-label="Timeframes"] button')].filter((b) => /^\d+ ?(m|h|D|W|M)|minute|hour|day|week|month/i.test(b.textContent.trim()))
    return { other: rows.find((b) => b.getAttribute('aria-current') !== 'true'), shown: rows.find((b) => b.getAttribute('aria-current') === 'true') }
  }
  it('B6 a mouse resting on another row names it once, after the rest; a touch and the shown row name nothing', () => {
    vi.useFakeTimers()
    try {
      const onTfIntent = vi.fn()
      const { other, shown } = open(onTfIntent)
      expect(other).toBeTruthy()
      fireEvent.pointerEnter(other, { pointerType: 'mouse' })
      vi.advanceTimersByTime(TF_ROW_REST_MS - 1)
      expect(onTfIntent).not.toHaveBeenCalled()
      vi.advanceTimersByTime(2)
      expect(onTfIntent).toHaveBeenCalledTimes(1)
      fireEvent.pointerLeave(other)
      fireEvent.pointerEnter(other, { pointerType: 'touch' })
      if (shown) fireEvent.pointerEnter(shown, { pointerType: 'mouse' })
      vi.advanceTimersByTime(TF_ROW_REST_MS * 3)
      expect(onTfIntent).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })
  it('B7 a pointer that leaves the row before the rest names nothing', () => {
    vi.useFakeTimers()
    try {
      const onTfIntent = vi.fn()
      const { other } = open(onTfIntent)
      fireEvent.pointerEnter(other, { pointerType: 'mouse' })
      vi.advanceTimersByTime(TF_ROW_REST_MS - 10)
      fireEvent.pointerLeave(other)
      vi.advanceTimersByTime(TF_ROW_REST_MS * 3)
      expect(onTfIntent).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })
})
