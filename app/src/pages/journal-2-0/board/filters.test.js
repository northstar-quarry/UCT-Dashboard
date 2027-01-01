import { describe, expect, it } from 'vitest'
import { CLEARED, cleanSymbol, filterCount, toggled, viewOf } from './filters'

describe('the filter bar', () => {
  it('asks for nothing when nothing is chosen', () => {
    expect(viewOf({})).toEqual({ range: 'last_90d', accountId: null, scope: null })
    expect(viewOf({ side: 'all', setups: [], symbol: '  ' }, '').scope).toBeNull()
    expect(filterCount({})).toBe(0)
  })
  it('turns each choice into the engine\'s own scope key', () => {
    expect(viewOf({ range: 'ytd', side: 'Short', setups: ['Flag'], mistakes: ['chased'], emotions: ['calm'], symbol: ' nvda ' }, 'acc-1')).toEqual({
      range: 'ytd', accountId: 'acc-1', scope: { sides: ['Short'], setups: ['Flag'], mistakes: ['chased'], emotions: ['calm'], symbol: 'NVDA' },
    })
    expect(filterCount({ side: 'Long', symbol: 'amd' })).toBe(2)
  })
  it('ignores a range or a side it does not know', () => {
    expect(viewOf({ range: 'forever', side: 'Sideways' })).toEqual({ range: 'last_90d', accountId: null, scope: null })
    expect(viewOf({ range: '2026-03-31..2026-03-01' }).range).toBe('last_90d')
  })
  it('knows two days of the member\'s own, and they are not one of the filters', () => {
    expect(viewOf({ range: '2026-03-01..2026-03-31' })).toEqual({ range: '2026-03-01..2026-03-31', accountId: null, scope: null })
    expect(filterCount({ range: '2026-03-01..' })).toBe(0)
  })
  it('ticks and unticks, and stores an empty list as absent', () => {
    expect(toggled(undefined, 'Flag')).toEqual(['Flag'])
    expect(toggled(['Flag'], 'VCP')).toEqual(['Flag', 'VCP'])
    expect(toggled(['Flag'], 'Flag')).toBeUndefined()
  })
  it('keeps a symbol to what a ticker can hold', () => {
    expect(cleanSymbol(' brk.b<script> ')).toBe('BRK.BSCRIPT')
    expect(cleanSymbol(null)).toBe('')
  })
  // A board looks for exactly this: without its sign "/ES" was ES, which no trade is.
  it('with the signs a future, a pair and a share class are written with', () => {
    for (const symbol of ['/ES', 'ES=F', 'NQ1!', 'BTC/USD', 'BRK B', 'BRK-B', '^VIX', 'BINANCE:BTCUSDT.P']) expect(cleanSymbol(` ${symbol.toLowerCase()} `)).toBe(symbol)
  })
  it('clears every filter but never the date range', () => {
    expect('range' in CLEARED).toBe(false)
    expect(Object.keys(CLEARED).sort()).toEqual(['emotions', 'mistakes', 'setups', 'side', 'symbol'])
  })
})
