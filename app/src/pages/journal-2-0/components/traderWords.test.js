import { describe, expect, it } from 'vitest'
import { stopOf } from './traderWords'

describe('the stop of a shared position (2026-12-31)', () => {
  const x = { side: 'Long', entryPrice: 100, stopPrice: 95, raiseToBreakeven: false, breakevenStop: null }
  const moved = (to) => ({ raiseToBreakeven: true, breakevenStop: to })
  it.each([
    ['the first one', {}, 95, ''],
    ['raised to breakeven', moved(100), 100, 'breakeven'],
    ['in profit', moved(110), 110, 'in profit'],
    ['moved up, still below the entry', moved(97), 97, 'moved'],
    ['a short in profit', { side: 'Short', stopPrice: 105, ...moved(91) }, 91, 'in profit'],
    ['a broker’s position without one', { stopPrice: 100 }, null, ''],
    ['logged without one', { stopPrice: 0 }, null, ''],
    ['a broker’s position raised to breakeven', { stopPrice: 100, ...moved(100) }, 100, 'breakeven'],
  ])('%s', (_name, more, stop, word) => {
    expect(stopOf({ ...x, ...more })).toEqual({ stop, word })
  })
})
