// How the indicator alert form says a setting's name and the timeframe it starts on (alertFormWords.js).
import { describe, expect, it } from 'vitest'
import { chartTfNote, inputWord, startingAlertTf } from './alertFormWords'

const isNative = (tf) => ['D', 'W', '60'].includes(tf)
describe('the alert form\'s words', () => {
  it('writes a setting\'s name as a person would', () => {
    expect(['period', 'ma_type', 'fast_length', 'ma', ''].map(inputWord)).toEqual(['Period', 'MA type', 'Fast length', 'MA', ''])
    expect(inputWord('marker')).toBe('Marker')          // "ma" only where it is a word of its own
    expect(inputWord(null)).toBe('')
  })
  it('starts on the chart\'s own timeframe when alerts can be checked on it, else on Daily, and says so', () => {
    expect(startingAlertTf('60', isNative)).toBe('60')
    expect(startingAlertTf('7', isNative)).toBe('D')
    expect(startingAlertTf(null, isNative)).toBe('D')
    expect(chartTfNote('60', isNative, (t) => t)).toBeNull()
    expect(chartTfNote('7', isNative, () => '7 minutes')).toMatch(/^This chart is on 7 minutes, .*starts on Daily\./)
  })
})
