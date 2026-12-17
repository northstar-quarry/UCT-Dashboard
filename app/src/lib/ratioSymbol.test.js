import { describe, it, expect } from 'vitest'
import cases from './ratioSymbol.cases.json'
import { parseRatio, isRatioSymbol, flipRatio, expandRatioTickers, mapRatioLegs, typedLeg } from './ratioSymbol'

describe('ratio symbols', () => {
  it.each(cases.ratios)('%s reads as %s', (text, symbol, legs) => {
    const r = parseRatio(text)
    expect(r?.symbol).toBe(symbol)
    expect([...r.legs]).toEqual(legs)
    expect(parseRatio(symbol).symbol).toBe(symbol)     // canonical is a fixed point
  })
  it.each(cases.not_ratios)('%j is not a ratio', (t) => { expect(isRatioSymbol(t)).toBe(false) })
  it('keeps the meaning through its canonical spelling', () => {
    for (const t of ['AA/(BB/CC)', 'AA-(BB-CC)', '(AA+BB)*CC', '-AA^2', '(-AA)^2', 'AA^(BB^CC)', '(AA^BB)^CC', 'AA*(BB/CC)', 'AA-BB+CC', '2^-AA', 'AA--BB', 'AA - B']) {
      const r = parseRatio(t), again = parseRatio(r.symbol)
      const at = { AA: 3, BB: 2, CC: 1.5, B: 4 }
      expect(again.evaluate(again.legs.map((l) => at[l]))).toBeCloseTo(r.evaluate(r.legs.map((l) => at[l])), 12)
    }
    expect(parseRatio('-A^2').evaluate([3])).toBe(-9)
    expect(parseRatio('AA-BB*CC/2').evaluate([10, 4, 3])).toBe(4)
  })
  it('flips', () => {
    expect(flipRatio('QQQ/SPY')).toBe('SPY/QQQ')
    expect(flipRatio('QQQ-SPY')).toBe('1/(QQQ-SPY)')
    expect(flipRatio('1/SPY')).toBe(null)
  })
  it('expands to legs, and hands a plain list back untouched', () => {
    const plain = ['SPY', 'BRK-B']
    expect(expandRatioTickers(plain)).toBe(plain)
    expect(expandRatioTickers(['QQQ/SPY', 'SPY', 'IWM/SPY'])).toEqual(['QQQ', 'SPY', 'IWM'])
  })
  it('renames legs', () => {
    expect(mapRatioLegs('UCT:A50/SPY', (l) => (l === 'UCT:A50' ? 'UCTA50' : l)).symbol).toBe('UCTA50/SPY')
  })
  it('finds the leg being typed', () => {
    expect(typedLeg('QQ')).toEqual({ head: '', leg: 'QQ' })
    expect(typedLeg('QQQ/SP')).toEqual({ head: 'QQQ/', leg: 'SP' })
    expect(typedLeg('QQQ/')).toEqual({ head: 'QQQ/', leg: '' })
    expect(typedLeg('(XLK+XL')).toEqual({ head: '(XLK+', leg: 'XL' })
    expect(typedLeg('BRK-B')).toEqual({ head: '', leg: 'BRK-B' })
    expect(typedLeg('QQQ-SP')).toEqual({ head: 'QQQ-', leg: 'SP' })
    expect(typedLeg('MICRO SOFT')).toEqual({ head: '', leg: 'MICRO SOFT' })
  })
})
