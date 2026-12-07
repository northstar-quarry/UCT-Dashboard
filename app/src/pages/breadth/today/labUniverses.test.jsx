/**
 * (owner 2026-12-06) A custom metric counts its own universe: its card reads it from the metric (the chip shows it and
 * cannot change it), its line starts when its range is set ("since 9:45"), and the Lab / builder send the universe the
 * member picked. Synthetic values only.
 */
import { describe as group, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { customDefOf, feedUniverse, metricInUniverse, sanitizePanel, setCustomDefs, startClock } from './intradayPanels'
import { UniverseMenu } from './MetricMenu'
import { describe } from './LabModule'

const ID = 'custom:0123456789ab'
const metric = extra => ({ key: ID, name: 'Above VWAP', measure: 'pct', readback: 'x', better: 'higher', ...extra })

afterEach(() => { cleanup(); setCustomDefs([]) })

group('a custom metric counts its own universe', () => {
  it('fits any card, reads its line from the UCT session path, and never stores a card universe', () => {
    setCustomDefs([metric({ universe: 'nasdaq' })])
    const def = customDefOf(metric({ universe: 'nasdaq' }))
    expect(def.universe).toBe('nasdaq')
    expect(def.uctOnly).toBeUndefined()
    expect(metricInUniverse(def, 'nyse')).toBe(true)
    expect(feedUniverse({ id: ID, universe: 'nyse' })).toBe('uct')
    expect(sanitizePanel({ id: ID, universe: 'nyse' })).toEqual({ id: ID })
  })

  it('a metric saved before universes existed is UCT', () => {
    expect(customDefOf(metric({})).universe).toBe('uct')
  })

  it("the card's chip shows the metric's universe and the others say it is set in the metric", () => {
    const onChange = vi.fn()
    render(<UniverseMenu value="uct" def={customDefOf(metric({ universe: 'us' }))} onChange={onChange} />)
    const chip = screen.getByRole('button', { name: 'Universe: U.S. stocks' })
    fireEvent.click(chip)
    const nyse = screen.getByRole('option', { name: /NYSE/ })
    expect(nyse.disabled).toBe(true)
    expect(nyse.textContent).toContain('Set in the metric')
    fireEvent.click(screen.getByRole('option', { name: /U\.S\. stocks/ }))
    expect(onChange).not.toHaveBeenCalled()
  })
})

group('when the line starts', () => {
  it('reads the start minute off the metric', () => {
    expect(customDefOf(metric({ late_start: true, start_min: 15 })).startMin).toBe(15)
    expect(customDefOf(metric({ late_start: true })).startMin).toBe(5)
    expect(customDefOf(metric({ late_start: false })).startMin).toBeUndefined()
    expect([5, 15, 30].map(startClock)).toEqual(['9:35', '9:45', '10:00'])
  })
})

group('the Lab list says what each metric counts', () => {
  it('keeps the universe and the narrowing in the short description', () => {
    expect(describe('Each minute, the number of stocks where price now is above today\'s VWAP.'))
      .toBe('Stocks where price now is above today\'s VWAP')
    expect(describe('Each minute, the % of U.S. stocks where price now is above the 50-day average.'))
      .toBe('% of U.S. stocks where price now is above the 50-day average')
    expect(describe('Each minute, the number of NYSE stocks where x.')).toBe('NYSE stocks where x')
    expect(describe('Each minute, among Nasdaq stocks where its sector is Technology, the % where x.'))
      .toBe('Among Nasdaq stocks where its sector is Technology: % where x')
  })
})
