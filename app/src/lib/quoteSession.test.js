// The quote header's session line (top-tier audit #8): which session, and that session's own price and change.
import { describe, it, expect } from 'vitest'
import { quoteSessionLine, SESSION_LABELS } from './quoteSession'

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
