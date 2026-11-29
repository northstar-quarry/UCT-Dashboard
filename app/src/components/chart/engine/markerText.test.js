import { describe, it, expect } from 'vitest'
import { markersFor, compactValue } from './markerPrimitive'

describe('a marker label that shows a value (marker.textFrom)', () => {
  it('writes each marked bar\'s own value, compactly, after the fixed text', () => {
    const out = markersFor({ column: [0, 1, 1, 0], times: [1, 2, 3, 4], color: '#fff',
      marker: { shape: 'arrowDown', position: 'aboveBar', text: 'Vol' }, textColumn: [5, 1234567, NaN, 9] })
    expect(out.map((m) => m.text)).toEqual(['Vol 1.23M', 'Vol'])
  })
  it('compactValue', () => {
    expect([compactValue(1234567), compactValue(45600), compactValue(12.345), compactValue(-0.5), compactValue(2.5e9)])
      .toEqual(['1.23M', '45.6K', '12.35', '-0.5', '2.5B'])
  })
})
