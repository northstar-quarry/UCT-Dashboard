import { describe, it, expect } from 'vitest'
import { cssPx, pxOf } from './cssPx'

describe('cssPx', () => {
  it('reads a length, a size by its name and a sum of them', () => {
    expect(cssPx('8px')).toBe(8)
    expect(cssPx('0')).toBe(0)
    expect(cssPx('var(--tap-min)')).toBe(44)
    expect(cssPx('var(--tap-min, 40px)')).toBe(44)
    expect(cssPx('calc(var(--space-2xl) + var(--space-sm))')).toBe(40)
    expect(cssPx('calc(2 * var(--space-3xl) + 4px)')).toBe(100)
    expect(cssPx('calc(var(--text-3xl) * 1.25)')).toBe(30)
    expect(cssPx('max(16px, var(--text-3xl))')).toBe(24)
    expect(cssPx('var(--text-typed)')).toBe(16)
  })
  it('is not a number for what it cannot work out, never 0', () => {
    for (const v of ['', 'auto', '50%', 'var(--no-such-size)', 'calc(100% - 8px)', undefined]) expect(cssPx(v), String(v)).toBeNaN()
  })
  it('finds one side in the short form', () => {
    expect(pxOf('padding: 8px calc(var(--space-2xl) + 8px) 4px 12px;', 'padding-right')).toBe(40)
    expect(pxOf('padding: 8px 12px;', 'padding-right')).toBe(12)
    expect(pxOf('padding: 8px 12px;', 'padding-left')).toBe(12)
    expect(pxOf('padding: 8px;', 'padding-left')).toBe(8)
    expect(pxOf('padding: 8px; padding-right: 32px;', 'padding-right')).toBe(32)
    expect(pxOf('min-width: 40px; width: 26px;', 'width')).toBe(26)
    expect(pxOf('color: red;', 'padding-right')).toBeNaN()
  })
})
