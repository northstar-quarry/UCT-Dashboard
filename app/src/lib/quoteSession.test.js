// The quote header's session line (top-tier audit #8): which session, and that session's own price and change.
import { describe, it, expect } from 'vitest'
import { headerQuote, quoteSessionLine, rowQuote, SESSION_LABELS } from './quoteSession'
import { mergeLiveQuote } from './liveQuoteMerge'
import { sessionState } from './marketClock/marketClock'
import { composeQuote } from './ratioQuote'
import { parseRatio } from './ratioSymbol'

const OPEN = { isOpen: true, isPremarket: false, isExtended: false }
const PRE = { isOpen: false, isPremarket: true, isExtended: false }
const POST = { isOpen: false, isPremarket: false, isExtended: true }
const CLOSED = { isOpen: false, isPremarket: false, isExtended: false }

// after the bell: `price` is the regular close (180), the after-hours print 181.80
const AH = { price: 180, prev_close: 178, rth_close: 180, day_close: 180, ext_price: 181.8, ext_session: 'post_market', ext_fresh: true, market_session: 'post_market' }
// before the open: `price` is yesterday's close (180), the pre-market print 177.30, moving from that close
const PM = { price: 180, prev_close: 180, rth_close: 180, ext_price: 177.3, ext_session: 'pre_market', ext_fresh: true, market_session: 'pre_market' }

describe('quoteSessionLine', () => {
  it('the regular session has no line (the quote speaks for itself)', () => {
    expect(quoteSessionLine(AH, OPEN, 'NVDA')).toBeNull()
  })

  it('no market clock: no line, never a guessed session', () => {
    expect(quoteSessionLine(AH, null, 'NVDA')).toBeNull()
  })

  it('after hours: the print and its move from the regular close', () => {
    const l = quoteSessionLine(AH, POST, 'NVDA')
    expect(l).toMatchObject({ key: 'post', label: 'After hours', price: 181.8 })
    expect(l.change).toBeCloseTo(1.8, 9)
    expect(l.changePct).toBeCloseTo(1, 9)
  })

  it('pre-market: the print and its move from the previous close', () => {
    const l = quoteSessionLine(PM, PRE, 'NVDA')
    expect(l).toMatchObject({ key: 'pre', label: 'Pre-market', price: 177.3 })
    expect(l.change).toBeCloseTo(-2.7, 9)
    expect(l.changePct).toBeCloseTo(-1.5, 9)
  })

  it('a session with no print of its own yet (last night\'s print, not fresh) shows the label alone', () => {
    expect(quoteSessionLine({ ...AH, ext_fresh: false }, POST, 'NVDA')).toEqual({ key: 'post', label: 'After hours', price: null, change: null, changePct: null })
    expect(quoteSessionLine({ ...AH, ext_price: null }, POST, 'NVDA').price).toBeNull()
    expect(quoteSessionLine(null, PRE, 'NVDA')).toMatchObject({ key: 'pre', price: null })
  })

  it('closed (night, weekend, holiday): a calm label, no price', () => {
    expect(quoteSessionLine(AH, CLOSED, 'NVDA')).toEqual({ key: 'closed', label: SESSION_LABELS.closed, price: null, change: null, changePct: null })
  })

  it('an overnight-session print (20:00 to 04:00 ET) reads Overnight, from the regular close', () => {
    const l = quoteSessionLine({ ...AH, overnight: true, ext_fresh: false, ext_price: 182 }, CLOSED, 'NVDA')
    expect(l).toMatchObject({ key: 'overnight', label: 'Overnight', price: 182 })
    expect(l.change).toBeCloseTo(2, 9)
  })

  it('a currency pair trades around the clock: no session line', () => {
    expect(quoteSessionLine({ price: 90000 }, CLOSED, 'BTCUSD')).toBeNull()
  })

  it('a print with no reference close still shows its price, with no invented change', () => {
    expect(quoteSessionLine({ ext_price: 5, ext_fresh: true }, POST, 'XYZ')).toMatchObject({ price: 5, change: null, changePct: null })
  })
})

// The rows go through the real merge, which lays the stream's last trade over the server's `price` and leaves the day's
// change alone: until 2027-01-01 a header showed the one beside the other (SPY 722.47 with the change of its 723.41 close).
describe('headerQuote: the big line of a header', () => {
  const traded = (row, px) => mergeLiveQuote(row, { price: px, updated_at: Date.now() / 1000 })
  const said = (row, market, sym = 'NVDA') => {
    const q = headerQuote(row, market, sym)
    return [q.price, q.change, q.change_pct].map((v) => (Number.isFinite(v) ? Number(v.toFixed(2)) : null))
  }
  const CLOSE = [180, 2, 1.12]   // it closed at 180, and at 178 the day before
  const DAY = { ...AH, change: 2, change_pct: 1.1236 }
  const NONE = { ext_price: null, ext_session: null, rth_close: null }

  it('after hours, overnight and on a weekend: the close and its own change, whatever the last trade was', () => {
    const row = traded(DAY, 181.8)
    expect([row.price, row.change]).toEqual([181.8, 2])   // the mix-up, as the row carries it
    expect(said(row, POST)).toEqual(CLOSE)
    expect(said(traded({ ...DAY, overnight: true }, 182.4), CLOSED)).toEqual(CLOSE)
    expect(said(row, CLOSED)).toEqual(CLOSE)
  })

  it('a row rebuilt for a weekend, and one read on an early close\'s afternoon, name the close `day_close` only', () => {
    expect(said(traded({ ...DAY, ...NONE, market_session: undefined }, 181.8), CLOSED)).toEqual(CLOSE)
    expect(said(traded({ ...DAY, ...NONE, market_session: 'regular' }, 181.8), POST)).toEqual(CLOSE)
  })

  it('before the open: the previous close with that session\'s change, never the pre-market\'s own', () => {
    const row = { ...PM, change: -2.7, change_pct: -1.5, day_close: 177.3, prev_change: 2, prev_change_pct: 1.1236 }
    expect(said(traded(row, 177.3), PRE)).toEqual(CLOSE)
    expect(said(traded({ ...row, prev_change: null, prev_change_pct: null }, 177.3), PRE)).toEqual([180, null, null])
  })

  it('a holiday, which the server takes for a weekday, whether or not the vendor has begun a new day', () => {
    const begun = { ...DAY, ...NONE, change: 1.8, change_pct: 1, prev_close: 180, day_close: null, market_session: 'regular', prev_change: 2, prev_change_pct: 1.1236 }
    expect(said(traded(begun, 181.8), CLOSED)).toEqual(CLOSE)
    // not begun: the row's previous day is the one before, and its `prev_change` is a 0 that means nothing
    const stands = { ...DAY, rth_close: 178, market_session: 'pre_market', ext_session: 'pre_market', prev_change: 0, prev_change_pct: 0 }
    expect(said(traded(stands, 181.8), CLOSED)).toEqual(CLOSE)
  })

  it('an exact 0 in the previous session\'s change is "not known": the close alone, never 0.00%', () => {
    const begun = { ...DAY, ...NONE, change: 1.8, change_pct: 1, prev_close: 180, day_close: null, market_session: 'regular', prev_change: 0, prev_change_pct: 0 }
    expect(said(traded(begun, 181.8), CLOSED)).toEqual([180, null, null])
  })

  it('a ratio: its legs\' closes', () => {
    const leg = (close, prev, px) => traded({ ...DAY, price: close, change: close - prev, change_pct: 0, prev_close: prev, rth_close: close, day_close: close }, px)
    const row = composeQuote(parseRatio('QQQ/SPY'), [leg(600, 592, 606), leg(400, 400, 400)])
    expect(said(row, POST, 'QQQ/SPY')).toEqual([1.5, 0.02, 1.35])
  })

  it('a close that is not known: the price alone; a previous close that is not known: the close alone', () => {
    expect(said(traded({ ...DAY, rth_close: null, day_close: null, prev_close: 0 }, 181.8), POST)).toEqual([181.8, null, null])
    expect(said(traded({ ...DAY, change: 0, change_pct: 0, prev_close: 0 }, 181.8), POST)).toEqual([180, null, null])
  })

  describe('rowQuote: a list\'s row and the popup', () => {
    const pair = (q) => [q.price, q.change, q.change_pct].map((v) => (Number.isFinite(v) ? Number(v.toFixed(2)) : null))
    // Monday 2027-01-04, New York. The evening's last trade was 181.8 after a close at 180; the morning's server row was read
    // at 177.3 (-1.5%), and the stream has traded 176.4 since.
    const late = traded(DAY, 181.8)
    const early = traded({ ...PM, price: 177.3, change: -2.7, change_pct: -1.5, day_close: 177.3, prev_change: 2, prev_change_pct: 1.1236 }, 176.4)
    const at = (iso) => sessionState(new Date(iso))

    it('the minute the morning begins: the evening\'s row is the close until the server\'s first morning row', () => {
      expect(pair(rowQuote(late, at('2027-01-04T08:59:50Z'), 'NVDA'))).toEqual(CLOSE)   // 03:59:50
      expect(pair(rowQuote(late, at('2027-01-04T09:00:05Z'), 'NVDA'))).toEqual(CLOSE)   // 04:00:05, the old row
      expect(pair(rowQuote({ ...late, market_session: undefined }, at('2027-01-04T09:00:05Z'), 'NVDA'))).toEqual(CLOSE)
      expect(pair(rowQuote(early, at('2027-01-04T09:00:20Z'), 'NVDA'))).toEqual([176.4, -3.6, -2])   // 04:00:20, the new one
    })
    it('the minute the morning ends: the change is the shown price\'s to the last second, then the row is the session\'s own', () => {
      expect(pair(rowQuote(early, at('2027-01-04T14:29:59Z'), 'NVDA'))).toEqual([176.4, -3.6, -2])   // 09:29:59
      expect(rowQuote(early, at('2027-01-04T14:30:01Z'), 'NVDA')).toBe(early)   // 09:30:01
    })
    it('at every other hour, and on a holiday\'s morning, it is the header\'s answer', () => {
      for (const market of [POST, CLOSED, PRE]) expect(rowQuote(late, market, 'NVDA')).toEqual(headerQuote(late, market, 'NVDA'))
      expect(pair(rowQuote({ ...early, day_close: null }, at('2027-01-01T12:00:00Z'), 'NVDA'))).toEqual(CLOSE)   // New Year's Day, 07:00
      expect(rowQuote(late, OPEN, 'NVDA')).toBe(late)
      expect(rowQuote(undefined, PRE, 'NVDA')).toBeUndefined()
    })
    it('a morning row without a previous close, and a coin, stay as they are', () => {
      const bare = { ...early, prev_close: 0 }, coin = { ...early, asset_class: 'crypto' }
      expect(rowQuote(bare, PRE, 'NVDA')).toBe(bare)
      expect(rowQuote(coin, PRE, 'XYZ')).toBe(coin)
      expect(rowQuote(early, PRE, 'BTCUSD')).toBe(early)
    })
  })

  it('CONTROL: while the market is open, for a coin and without a clock it is the row itself', () => {
    const row = traded({ ...DAY, ...NONE, market_session: 'regular' }, 181.25)
    expect(headerQuote(row, OPEN, 'NVDA')).toBe(row)
    expect(headerQuote(row, null, 'NVDA')).toBe(row)
    for (const sym of ['BTCUSD', 'BTCUSD/ETHUSD']) expect(headerQuote(row, CLOSED, sym), sym).toBe(row)
    const coin = { ...row, asset_class: 'crypto' }
    expect(headerQuote(coin, CLOSED, 'XYZ')).toBe(coin)
    expect(headerQuote(undefined, CLOSED, 'NVDA')).toBeUndefined()
  })
})
