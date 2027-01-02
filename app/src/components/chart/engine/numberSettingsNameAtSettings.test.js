// ⭐⭐ (2026-12-16) A JAVASCRIPT INDICATOR'S NAME FOLLOWS ITS SETTINGS: "10-bar hold" read 10 after the hold was set to 15.
import { describe, it, expect } from 'vitest'
import { nameAtSettings } from './numberSettings.js'
import { chipLabel } from './readout'

const def = (inputs, kind = 'script') => ({ id: 'u_x', compute: { kind }, meta: { name: 'Breakout 20 with a 10-bar hold', shortName: 'Breakout 20' },
  inputs, plots: [{ key: 'v', label: 'v', style: 'line', legend: {} }] })
const TWO = [{ key: 'len', type: 'int', default: 20 }, { key: 'hold', type: 'int', default: 10 }]

describe('a script indicator\'s name is written at this instance\'s settings', () => {
  it('THE CASE: a changed setting changes its number in the name, and only its own', () => {
    expect(nameAtSettings('Breakout 20 with a 10-bar hold', def(TWO), { len: 55 })).toBe('Breakout 55 with a 10-bar hold')
    expect(nameAtSettings('Breakout 20 with a 10-bar hold', def(TWO), { len: 55, hold: 15 })).toBe('Breakout 55 with a 15-bar hold')
    expect(nameAtSettings('ATR 1.5x stop', def([{ key: 'm', type: 'float', default: 1.5 }]), { m: 2 })).toBe('ATR 2x stop')
  })
  it('CONTROL: nothing changed, no number of a setting, or not a script: the name as written', () => {
    expect(nameAtSettings('Breakout 20 with a 10-bar hold', def(TWO), {})).toBe('Breakout 20 with a 10-bar hold')
    expect(nameAtSettings('Breakout 20 with a 10-bar hold', def(TWO), { len: 20, hold: 10 })).toBe('Breakout 20 with a 10-bar hold')
    expect(nameAtSettings('52-week high', def(TWO), { len: 55 })).toBe('52-week high')
    expect(nameAtSettings('Breakout 20', def(TWO, 'formula'), { len: 55 })).toBe('Breakout 20')
    expect(nameAtSettings('Breakout 20.5 and 120', def(TWO), { len: 55 })).toBe('Breakout 20.5 and 120')   // a longer number is another number
  })
  it('two settings that started the same and now differ leave the name alone', () => {
    const same = [{ key: 'a', type: 'int', default: 20 }, { key: 'b', type: 'int', default: 20 }]
    expect(nameAtSettings('Channel 20', def(same), { a: 30 })).toBe('Channel 20')
    expect(nameAtSettings('Channel 20', def(same), { a: 30, b: 30 })).toBe('Channel 30')
  })
  it('⭐ (2026-12-30) a ticker that is a symbol setting is the one this copy reads', () => {
    const vs = [{ key: 'vs', type: 'string', default: 'SPY', scriptRead: 'symbol' }, { key: 'len', type: 'int', default: 50 }]
    expect(nameAtSettings('Ratio to SPY, 50-day average', def(vs), { vs: 'qqq', len: 20 })).toBe('Ratio to QQQ, 20-day average')
    expect(nameAtSettings('SPYDER and SPY.X', def(vs), { vs: 'QQQ' })).toBe('SPYDER and SPY.X')             // another word, another ticker
    expect(nameAtSettings('Ratio to SPY', def(vs), {})).toBe('Ratio to SPY')
    expect(nameAtSettings('Ratio to SPY', def(vs), { vs: ' ' })).toBe('Ratio to SPY')
    const two = [vs[0], { ...vs[0], key: 'b' }]
    expect(nameAtSettings('Ratio to SPY', def(two), { b: 'QQQ' })).toBe('Ratio to SPY')
    expect(nameAtSettings('Ratio to SPY', def(two), { vs: 'QQQ' })).toBe('Ratio to SPY')                    // which one it means cannot be told
    expect(nameAtSettings('Ratio to SPY', def([{ key: 'vs', type: 'string', default: 'SPY' }]), { vs: 'QQQ' })).toBe('Ratio to SPY')
  })
  it('⭐ two settings that start on one number: the name follows the one it shares a word with, else stays', () => {
    const pair = [{ key: 'rsiLen', type: 'int', default: 14, label: 'RSI length' }, { key: 'atrLen', type: 'int', default: 14, label: 'ATR length' }]
    expect(nameAtSettings('RSI 14', def(pair), { rsiLen: 21 })).toBe('RSI 21')
    expect(nameAtSettings('RSI 14', def(pair), { atrLen: 21 })).toBe('RSI 14')
    expect(nameAtSettings('ATR 14', def(pair), { rsiLen: 21, atrLen: 9 })).toBe('ATR 9')
    expect(nameAtSettings('Signal 14', def(pair), { rsiLen: 21 })).toBe('Signal 14')
    expect(nameAtSettings('RSI less ATR, length 14', def(pair), { rsiLen: 21 })).toBe('RSI less ATR, length 14')
  })
  it('a choice, a colour or a missing value never moves a number', () => {
    const mixed = [{ key: 'len', type: 'int', default: 20 }, { key: 'kind', type: 'choice', default: 'EMA' }]
    expect(nameAtSettings('EMA 20', def(mixed), { kind: 'SMA', len: 'x' })).toBe('EMA 20')
  })
  it('the legend chip reads it', () => {
    expect(chipLabel(def(TWO), def(TWO).plots[0], { len: 55 })).toBe('Breakout 55 with a 10-bar hold')
    expect(chipLabel(def(TWO), def(TWO).plots[0], {})).toBe('Breakout 20 with a 10-bar hold')
  })
})
