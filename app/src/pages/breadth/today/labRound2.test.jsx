/** (owner 2026-12-06, round 2) the member's lists / scans as a source, index universes, medians and ratios. Synthetic. */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { sourceOf, sourceParts } from './useCustomMetrics'
import { customDefOf, fmtPanel, fmtChange, fmtAxis, universeShort, UNIVERSE_CHOICES } from './intradayPanels'
import { UniverseMenu } from './MetricMenu'
import { sectorRows, fmtValue } from './sectorRows'

afterEach(cleanup)

describe('what a metric counts across', () => {
  it('reads a list / scan / universe in and out of the dropdown value', () => {
    expect(sourceParts('list:w1')).toEqual({ universe: 'us', within: { list: 'w1' } })
    expect(sourceParts('scan:s9')).toEqual({ universe: 'us', within: { scan: 's9' } })
    expect(sourceParts('sp500')).toEqual({ universe: 'sp500', within: null })
    expect(sourceOf({ universe: 'us', within: { list: 'w1', name: 'Leaders' } })).toBe('list:w1')
    expect(sourceOf({ universe: 'r2k' })).toBe('r2k')
    expect(sourceOf(undefined)).toBe('uct')
  })

  it('offers the index universes and names them', () => {
    expect(UNIVERSE_CHOICES.map(u => u.value)).toEqual(expect.arrayContaining(['sp500', 'ndx', 'dow', 'r2k']))
    expect(universeShort('r2k')).toBe('Russell 2000')
  })

  it("a card counting the member's list shows the list's name on its chip", () => {
    const def = customDefOf({ key: 'custom:0123456789ab', name: 'x', measure: 'pct', readback: 'x',
      universe: 'us', within: { list: 'w1', name: 'Leaders' } })
    render(<UniverseMenu value="uct" def={def} onChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Universe: Leaders' })).toBeTruthy()
  })
})

describe('medians and ratios', () => {
  it('read as signed two-decimal values and two-decimal ratios', () => {
    expect(customDefOf({ key: 'custom:0123456789ab', name: 'x', measure: 'median', readback: 'x' }).kind).toBe('avg')
    expect(customDefOf({ key: 'custom:0123456789ab', name: 'x', measure: 'ratio', readback: 'x' }).kind).toBe('ratio')
    expect(fmtPanel('avg', 0.4213)).toBe('+0.42')
    expect(fmtPanel('avg', -1.5)).toBe('−1.50')
    expect(fmtChange('avg', -0.25)).toBe('−0.25')
    expect(fmtAxis('avg', 0.5)).toBe('0.5')
    expect(fmtValue(1.234, 'ratio')).toBe('1.23')
  })

  it('a split ratio reads strong at 1 or more', () => {
    const out = sectorRows([{ name: 'A', value: 1.8, open: 1.2 }, { name: 'B', value: 0.6, open: 0.9 }], { kind: 'ratio' })
    expect(out.map(r => r.tone)).toEqual(['up', 'down'])
  })
})
