/** (owner 2026-12-06, the by-sector card) rows: change since the start, bar width, tone, order. Synthetic values. */
import { describe, it, expect } from 'vitest'
import { sectorRows, fmtDelta, withTip } from './sectorRows'

const rows = [
  { name: 'Energy', value: 38.5, open: 42.9, of: 10 },
  { name: 'Technology', value: 71.2, open: 64.9, of: 40 },
  { name: 'Utilities', value: 33.1, open: null, of: 5 },
]

describe('sectorRows', () => {
  it('sorts highest first, widths are the % itself, strong sectors read up', () => {
    const out = sectorRows(rows, { kind: 'pct' })
    expect(out.map(r => r.name)).toEqual(['Technology', 'Energy', 'Utilities'])
    expect(out[0].width).toBeCloseTo(71.2)
    expect(out[0].tone).toBe('up')
    expect(out[1].tone).toBe('down')
    expect(out[0].delta).toBeCloseTo(6.3)
    expect(out[2].delta).toBeNull()
  })

  it('sorts by the change, and a lower-is-better metric reads a drop as good', () => {
    expect(sectorRows(rows, { kind: 'pct', sort: 'drop' })[0].name).toBe('Energy')
    expect(sectorRows(rows, { kind: 'pct', sort: 'gain' })[0].name).toBe('Technology')
    const low = sectorRows(rows, { kind: 'pct', better: 'lower' })
    expect(low.find(r => r.name === 'Energy').deltaTone).toBe('up')
  })

  it('a count scales to the largest sector', () => {
    const out = sectorRows([{ name: 'A', value: 50, open: 40 }, { name: 'B', value: 25, open: 30 }], { kind: 'count' })
    expect(out.map(r => r.width)).toEqual([100, 50])
    expect(fmtDelta(-5, 'count')).toBe('−5')
  })
})

describe('withTip', () => {
  it('each bar takes its 2-second value; a sector the tip lacks keeps its stored minute', () => {
    const out = withTip(rows, { Energy: 40.1, Technology: 72.0 })
    expect(out.map(r => r.value)).toEqual([40.1, 72.0, 33.1])
    expect(out[0].open).toBe(42.9)                               // the start and counts stay the stored minute's
    expect(withTip(rows, null)).toBe(rows)
  })
})
