// (2027-01-02, `uct.press.replayDay`) The replay's step bar over a ticker press that shows the widget's other chart: one seat, one look
// (chart/replaySeat.js, chart/ReplayStepBar.jsx).
//   T1 the seat: the first chart's under the same box, another box a new one
//   T2 the bar put up by such a press is as bright as the one taken down, and asks nothing of the browser for it
//   T3 CONTROL: the first bar of a replay, and a bar without a seat (the phone chart): bright until it knows where the pointer is
//   T4 the pointer over the chart or off it is told to the seat
//   T5 the bar goes with the keyboard in it (a press, the replay's end): the keyboard is its chart's, never the page's
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, act, fireEvent, screen } from '@testing-library/react'
import { createReplaySeat } from './replaySeat'
import ReplayStepBar from './ReplayStepBar'
import styles from './ReplayStepBar.module.css'

afterEach(() => { cleanup(); vi.restoreAllMocks() })
const bar = () => screen.getByRole('toolbar', { name: 'Replay controls' })
const rests = () => bar().classList.contains(styles.rest)
const frame = () => act(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))))

it('T1 one seat for both charts of a widget under one box', () => {
  const s = createReplaySeat()
  expect(s.geom()).toBe(null)
  const first = { bottom: 40, left: 500 }
  expect(s.take('D|1000|600|40', first)).toBe(first)
  // the other chart, its price scale 8 px wider: the bar stays
  expect(s.take('D|1000|600|40', { bottom: 40, left: 496 })).toBe(first)
  expect(s.geom()).toBe(first)
  // the pane made wider, or another timeframe: measured anew, by whoever shows the bar
  const wide = { bottom: 40, left: 600 }
  expect(s.take('D|1200|600|40', wide)).toBe(wide)
  expect(s.take('D|1200|600|40', { bottom: 40, left: 590 })).toBe(wide)
})

describe('how bright the bar is when it comes up', () => {
  const Host = ({ seat, k }) => <div data-testid="chart"><ReplayStepBar key={k} label="Mar 2, 2026" seat={seat} /></div>
  it('T2 after a press with the pointer on the list: at rest at once, as the bar before it', async () => {
    const seat = createReplaySeat()
    const { rerender } = render(<Host seat={seat} k="a" />)
    await frame()
    expect(rests(), 'the pointer is nowhere near the chart').toBe(true)
    expect(seat.hot()).toBe(false)
    const asked = vi.spyOn(Element.prototype, 'matches')
    rerender(<Host seat={seat} k="b" />)
    expect(rests(), 'the first picture of the other chart\'s bar').toBe(true)
    await frame()
    expect(asked.mock.calls.filter(([q]) => q === ':hover')).toEqual([])
    expect(rests()).toBe(true)
  })
  it('T2b after a press with the pointer on the chart: bright, and stays so', async () => {
    const seat = createReplaySeat()
    const { rerender } = render(<Host seat={seat} k="a" />)
    await frame()
    fireEvent.pointerEnter(screen.getByTestId('chart'))
    expect(rests()).toBe(false)
    rerender(<Host seat={seat} k="b" />)
    expect(rests()).toBe(false)
    await frame()
    expect(rests(), 'not asked of a chart that was shown a frame ago').toBe(false)
  })
  it('T3 CONTROL: the first bar, and one without a seat: bright for a frame, then what the pointer says', async () => {
    const { unmount } = render(<Host seat={createReplaySeat()} k="a" />)
    expect(rests()).toBe(false)
    await frame()
    expect(rests()).toBe(true)
    unmount()
    const again = render(<Host seat={null} k="a" />)
    expect(rests()).toBe(false)
    await frame()
    expect(rests()).toBe(true)
    again.rerender(<Host seat={null} k="b" />)
    expect(rests(), 'as before: each bar for itself').toBe(false)
  })
  it('T4 the seat hears where the pointer is', async () => {
    const seat = createReplaySeat()
    render(<Host seat={seat} k="a" />)
    fireEvent.pointerEnter(screen.getByTestId('chart'))
    expect(seat.hot()).toBe(true)
    fireEvent.pointerLeave(screen.getByTestId('chart'))
    expect(seat.hot()).toBe(false)
  })
})

describe('the keyboard in the bar when the bar goes', () => {
  const Desk = ({ up = true }) => (
    <><input aria-label="elsewhere" /><section role="region" aria-label="chart" tabIndex={0}>{up ? <ReplayStepBar label="Mar 2, 2026" /> : null}</section></>
  )
  const chart = () => screen.getByRole('region', { name: 'chart' })
  it.each(['Forward one candle', 'Replay speed'])('T5 it was on "%s": its own chart has it', (name) => {
    const { rerender } = render(<Desk />)
    const button = screen.getByRole('button', { name: new RegExp(name) })
    act(() => { button.focus() })
    expect(document.activeElement, 'NON-VACUITY').toBe(button)
    rerender(<Desk up={false} />)
    expect(screen.queryByRole('toolbar'), 'NON-VACUITY: the bar is gone').toBe(null)
    expect(document.activeElement).toBe(chart())
  })
  it('T5b CONTROL: a keyboard that is elsewhere, or on the chart already, is left alone', () => {
    const { rerender } = render(<Desk />)
    const box = screen.getByLabelText('elsewhere')
    act(() => { box.focus() })
    const told = vi.spyOn(HTMLElement.prototype, 'focus')
    rerender(<Desk up={false} />)
    expect(document.activeElement).toBe(box)
    rerender(<Desk />)
    act(() => { chart().focus() })
    told.mockClear()
    rerender(<Desk up={false} />)
    expect(document.activeElement).toBe(chart())
    expect(told).not.toHaveBeenCalled()
  })
  it('T5c a bar with no chart around it that takes the keyboard goes without a word', () => {
    const { unmount } = render(<ReplayStepBar label="Mar 2, 2026" />)
    act(() => { screen.getByRole('button', { name: 'Forward one candle' }).focus() })
    expect(() => unmount()).not.toThrow()
  })
})
