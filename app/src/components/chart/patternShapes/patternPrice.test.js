import { describe, expect, it } from 'vitest'
import { patternPrice } from './patternPrice'

describe('patternPrice', () => {
  it('prints a stock as before: two decimals', () => {
    for (const [v, text] of [[128.4, '128.40'], [59565.324, '59565.32'], [15.7, '15.70'], [3.25, '3.25'], [0.35, '0.35'], [4.999999999, '5.00']]) {
      expect(patternPrice(v)).toBe(text)
    }
  })
  it('keeps four figures of a coin under five dollars', () => {
    for (const [v, text] of [[2.1456, '2.146'], [0.35123, '0.3512'], [0.0123456, '0.01235'], [0.0000036124, '0.000003612']]) {
      expect(patternPrice(v)).toBe(text)
    }
  })
  it('says nothing for no number, and never throws on an odd one', () => {
    expect(patternPrice(undefined)).toBe('')
    expect(patternPrice(0)).toBe('0.00')
    expect(patternPrice(-1.234)).toBe('-1.23')
  })
})
