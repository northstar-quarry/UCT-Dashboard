// (owner 2026-12-10) "the current yellow bar for today on this window is not working": a signed column's lowest day
// (today, −2,124) drew a sliver because bars rose from the range's own low. Signed bars now hang from a zero line.
import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { ScanHeader } from './ScanDeckParts'

const bars = (container) => [...container.querySelectorAll('svg rect[rx]')]
const ctx = (series) => ({ series, seriesDates: series.map((_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`) })

describe('the daily bars of a signed column', () => {
  it("draws today's big negative reading as a tall bar below zero, in gold", () => {
    const series = [800, 300, -400, 1200, -2124]
    const { container } = render(<ScanHeader label="Advancers vs decliners" count={-2124} ctx={ctx(series)} />)
    const rs = bars(container)
    const now = rs[rs.length - 1]
    expect(now.getAttribute('data-now')).toBe('true')
    const h = Number(now.getAttribute('height'))
    const y = Number(now.getAttribute('y'))
    const zero = 28 * (1200 / (1200 + 2124))
    expect(h).toBeGreaterThan(15)                              // the biggest move in the window: the tallest bar
    expect(y).toBeCloseTo(zero, 3)                             // hangs from the zero line
    const up = rs[3]                                           // +1,200 rises to the zero line from above
    expect(Number(up.getAttribute('y')) + Number(up.getAttribute('height'))).toBeCloseTo(zero, 3)
  })

  it('a plain count still rises from the bottom', () => {
    const { container } = render(<ScanHeader label="Up 4%" count={30} ctx={ctx([10, 20, 30])} />)
    const rs = bars(container)
    rs.forEach(r => expect(Number(r.getAttribute('y')) + Number(r.getAttribute('height'))).toBeCloseTo(28, 3))
  })
})
