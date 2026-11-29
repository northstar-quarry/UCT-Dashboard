import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import WhyFiredPanel from './WhyFiredPanel'

const closes = [10, 11, 12, 13, 14, 15, 14, 13, 16, 17]
const BARS = closes.map((c, i) => ({ t: `2026-01-${String(5 + i).padStart(2, '0')}`, o: c, h: c + 1, l: c - 1, c, v: 1000 }))
const close = { type: 'series', name: 'close' }
const num = (value) => ({ type: 'num', value })
const op = (name, ...args) => ({ type: 'op', name, args })
const defOf = (ast) => ({ id: 'd', compute: { kind: 'ast', ast }, inputs: [] })

function openIt() {
  const d = screen.getByTestId('why-fired')
  d.open = true
  fireEvent(d, new Event('toggle'))
}

describe('WhyFiredPanel', () => {
  it('⭐ lists the bars it fired on, newest first, and explains a picked one clause by clause', () => {
    render(<WhyFiredPanel definition={defOf(op('&&', op('>', close, num(12)), op('<', close, num(15))))} bars={BARS} />)
    openIt()
    const bars = screen.getAllByTestId('why-fired-bar').map((b) => b.textContent)
    expect(bars).toEqual(['2026-01-12', '2026-01-11', '2026-01-09', '2026-01-08'])   // closes 13, 14, 14, 13
    fireEvent.click(screen.getByTestId('why-fired-newest'))
    const lines = screen.getByTestId('why-fired-lines').textContent
    expect(lines).toContain('It does not hold on this bar.')                        // close 17 is not below 15
  })
  it('a number formula says it does not fire', () => {
    render(<WhyFiredPanel definition={defOf(op('+', close, num(1)))} bars={BARS} />)
    openIt()
    expect(screen.getByTestId('why-fired-number')).toBeTruthy()
  })
  it('nothing renders without bars', () => {
    const { container } = render(<WhyFiredPanel definition={defOf(close)} bars={[]} />)
    expect(container.innerHTML).toBe('')
  })
  it('⭐ H5 — any bar, picked by its date, can be marked "should fire here" / "should not fire here"', () => {
    const onMark = vi.fn()
    render(<WhyFiredPanel definition={defOf(op('>', close, num(15)))} bars={BARS} onMark={onMark} markOf={() => null} />)
    openIt()
    fireEvent.change(screen.getByTestId('why-fired-date'), { target: { value: '2026-01-07' } })   // close 12: did not fire
    fireEvent.click(screen.getByTestId('why-fired-date-go'))
    expect(screen.getByTestId('why-fired-lines').textContent).toContain('It does not hold on this bar.')
    fireEvent.click(screen.getByTestId('mark-should-fire'))
    expect(onMark).toHaveBeenCalledWith(2, true)
    fireEvent.click(screen.getByTestId('mark-should-not-fire'))
    expect(onMark).toHaveBeenLastCalledWith(2, false)
  })
  it('a date the chart does not hold says so', () => {
    render(<WhyFiredPanel definition={defOf(op('>', close, num(15)))} bars={BARS} onMark={() => {}} />)
    openIt()
    fireEvent.change(screen.getByTestId('why-fired-date'), { target: { value: '2025-03-01' } })
    fireEvent.click(screen.getByTestId('why-fired-date-go'))
    expect(screen.getByTestId('why-fired-date-miss').textContent).toContain('does not hold a bar on 2025-03-01')
  })
  it('without onMark there are no mark buttons (H6 unchanged)', () => {
    render(<WhyFiredPanel definition={defOf(op('>', close, num(12)))} bars={BARS} />)
    openIt()
    fireEvent.click(screen.getAllByTestId('why-fired-bar')[0])
    expect(screen.getByTestId('why-fired-lines')).toBeTruthy()
    expect(screen.queryByTestId('why-fired-mark')).toBeNull()
    expect(screen.queryByTestId('why-fired-date')).toBeNull()
  })
})
