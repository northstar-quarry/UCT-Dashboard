// (2026-12-06) The session a symbol press asks of the hidden chart: a symbol that fixes its session (a currency pair)
// is asked at its own; every other at the member's setting, which a front on a pair does not show.
import { describe, it, expect } from 'vitest'
import { symbolSession, flipDecision } from './doubleBuffer'

describe('symbolSession', () => {
  it('SS1 two ordinary symbols: the front\'s session, either way', () => {
    expect(symbolSession({ ext: true }, { ext: true }, null)).toBe(true)
    expect(symbolSession({ ext: false }, { ext: false }, true)).toBe(false)
    expect(symbolSession({ ext: false }, null, null)).toBe(false)
  })
  it('SS2 onto a symbol that fixes its session: that session, whatever the member\'s setting', () => {
    expect(symbolSession({ ext: false }, { ext: true, forced: true }, false)).toBe(true)
  })
  it('SS3 off a symbol that fixes its session: the setting the front last showed on an ordinary symbol', () => {
    expect(symbolSession({ ext: true, forced: true }, { ext: false }, false)).toBe(false)
    expect(symbolSession({ ext: true, forced: true }, { ext: true }, true)).toBe(true)
  })
  it('SS4 off such a symbol with the setting never seen: the front\'s own (the press is refused as before)', () => {
    expect(symbolSession({ ext: true, forced: true }, { ext: false }, null)).toBe(true)
  })
  it('SS5 the decision flips a stock front onto a prepared pair, and still refuses a real session difference', () => {
    const bars = [{ t: 1 }]
    const front = { ext: false }
    const pair = { sym: 'BTCUSD', tf: '5', ext: true, forced: true, bars, settings: 's' }
    const want = (sh) => ({ sym: sh.sym, tf: '5', ext: symbolSession(front, sh, false), settings: 's', cutoff: null, anchor: null, need: 0 })
    expect(flipDecision(want(pair), pair, () => bars, () => 'ok').why).not.toBe('session')
    const stockOtherSession = { sym: 'AAPL', tf: '5', ext: true, bars, settings: 's' }
    expect(flipDecision(want(stockOtherSession), stockOtherSession, () => bars, () => 'ok').why).toBe('session')
  })
})
