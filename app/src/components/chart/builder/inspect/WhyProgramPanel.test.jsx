// (2026-12-30) "Why did it fire?" for a program, as a member uses it: the real sandbox, the real look (`lookInside`).
import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import WhyProgramPanel from './WhyProgramPanel'
import { lookInside } from './jsInspection'

const closes = [10, 11, 12, 11, 10, 9, 12, 14, 13, 15]
const BARS = closes.map((c, i) => ({ t: `2026-01-${String(5 + i).padStart(2, '0')}`, o: c, h: c + 1, l: c - 1, c, v: 1000 }))
const look = (source) => lookInside(source, { bars: BARS, symbol: 'SPY' })
const SRC = `indicator({ name: 'T', pane: 'price', outputs: { up: { type: 'marker', label: 'Up day' }, avg: { type: 'line', label: 'Average' } },
  compute(bar) {
    const avg = bar.ta.sma('close', 3)
    const up = avg !== null && bar.close > avg
    if (up && bar.close > 14) bar.alert('high')
    return { up, avg }
  } })`
const wait = { timeout: 15000 }
const rows = () => screen.getAllByTestId('why-program-lines')[0].textContent

describe('why did it fire, for a program', () => {
  it('WPP1 lists the bars it was on; picking one says every condition with its numbers', async () => {
    render(<WhyProgramPanel source={SRC} look={look} />)
    const bars = await screen.findAllByTestId('why-program-bar', undefined, wait)
    expect(bars).toHaveLength(4)                                      // 7, 11, 12 and 14 January, newest first
    fireEvent.click(bars[0])
    expect((await screen.findByTestId('why-program-answer', undefined, wait)).textContent).toContain('“Up day” was on.')
    expect(rows()).toContain('yes: close (15) is above avg (14)')
  }, 20000)

  it('WPP2 a bar by its date says why not; a date the chart does not hold says so', async () => {
    render(<WhyProgramPanel source={SRC} look={look} />)
    const box = await screen.findByTestId('why-program-date', undefined, wait)
    fireEvent.change(box, { target: { value: '2026-01-10' } })
    fireEvent.click(screen.getByTestId('why-program-date-go'))
    expect((await screen.findByTestId('why-program-answer', undefined, wait)).textContent).toContain('“Up day” was not on.')
    expect(rows()).toContain('no: close (9) is not above avg (10)')
    fireEvent.change(box, { target: { value: '2031-01-01' } })
    fireEvent.click(screen.getByTestId('why-program-date-go'))
    expect(screen.getByTestId('why-program-date-miss')).toBeTruthy()
  }, 20000)

  it('WPP3 the program\'s own alert is asked about like any signal', async () => {
    render(<WhyProgramPanel source={SRC} look={look} />)
    const asks = await screen.findAllByTestId('why-program-ask', undefined, wait)
    expect(asks.map((a) => a.textContent)).toEqual(['Up day', 'Alert'])
    fireEvent.click(asks[1])
    expect(screen.getAllByTestId('why-program-bar')).toHaveLength(1)
    fireEvent.click(screen.getByTestId('why-program-bar'))
    await screen.findByTestId('why-program-answer', undefined, wait)
    expect(rows()).toContain('yes: close (15) is above 14')
  }, 20000)

  it('WPP4 only the bar asked about last is answered', async () => {
    const held = []
    const slow = (source) => (source === SRC ? look(source) : new Promise((r) => { held.push(() => look(source).then(r)) }))
    render(<WhyProgramPanel source={SRC} look={slow} />)
    const bars = await screen.findAllByTestId('why-program-bar', undefined, wait)
    fireEvent.click(bars[0])
    await waitFor(() => expect(held).toHaveLength(1), wait)
    fireEvent.click(bars[3])
    await waitFor(() => expect(held).toHaveLength(2), wait)
    await held[1]()
    await waitFor(() => expect(rows()).toContain('close (12) is above avg (11)'), wait)
    await held[0]()
    await new Promise((r) => { setTimeout(r, 50) })
    expect(rows()).toContain('close (12) is above avg (11)')
  }, 20000)

  it('WPP5 a program that only draws values, and one that does not run, say so', async () => {
    const { rerender } = render(<WhyProgramPanel source={"indicator({ name: 'L', outputs: { a: { type: 'line' } }, compute(bar) { return { a: bar.close } } })"} look={look} />)
    expect(await screen.findByTestId('why-program-none', undefined, wait)).toBeTruthy()
    rerender(<WhyProgramPanel source={'indicator({'} look={look} />)
    expect(await screen.findByTestId('why-program-stopped', undefined, wait)).toBeTruthy()
  }, 20000)
})
