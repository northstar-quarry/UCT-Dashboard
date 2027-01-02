// The account in one line: the live sum while it can be believed, the broker's own number when it cannot, and the day in its own words.
import { describe, expect, it } from 'vitest'
import { accountHeadline, isBrokerAccount, resolveHeadlineEquity } from './accountHeadline'

const ACCOUNT = { balanceSource: 'broker', brokerTotalEquity: 10_000, brokerBuyingPower: 22_000, brokerCash: 4_000 }
const head = (more) => accountHeadline({ account: ACCOUNT, todayIso: '2026-10-05', ...more })

describe('which number is the account', () => {
  it('the live sum, on a good day and on a bad one', () => {
    expect(resolveHeadlineEquity({ brokerTotalEquity: 10_000, liveNetLiq: 11_800 })).toBe(11_800)
    expect(resolveHeadlineEquity({ brokerTotalEquity: 10_000, liveNetLiq: 8_900 })).toBe(8_900)
  })
  // −$17,774 stood where the broker's app said +$9,588: positions were missing from the sum and the whole margin loan was not.
  it('never a sum with positions missing from it', () => {
    expect(resolveHeadlineEquity({ brokerTotalEquity: 9_588, liveNetLiq: -17_774 })).toBe(9_588)
    expect(resolveHeadlineEquity({ brokerTotalEquity: 10_000, liveNetLiq: 3_000 })).toBe(10_000)
  })
  it('without a sum: the last value of its history, then the broker’s number, then nothing', () => {
    expect(resolveHeadlineEquity({ brokerTotalEquity: 10_000, perfBase: 10_120 })).toBe(10_120)
    expect(resolveHeadlineEquity({ brokerTotalEquity: 10_000 })).toBe(10_000)
    expect(resolveHeadlineEquity({})).toBeNull()
  })
})

describe('the line', () => {
  it('there is none for an account kept by hand', () => {
    expect(isBrokerAccount({ balanceSource: 'manual', brokerTotalEquity: 5 })).toBe(false)
    expect(head({ account: { balanceSource: 'manual' } })).toBeNull()
    expect(head({ account: null })).toBeNull()
  })
  it('the value, what can be spent, and what today did', () => {
    expect(head({ live: { netLiq: 10_250, today: 250, todayPct: 0.025 } })).toMatchObject({ value: 10_250, buyingPower: 22_000, today: 250, todayPct: 0.025, word: 'today', after: null })
  })
  it('when the account’s own book cannot be added up it still has its value, and no made-up day', () => {
    expect(head({})).toMatchObject({ value: 10_000, today: null, after: null })
  })
  it('where nothing that is held has a price of now, nobody knows what the day did; the value stands', () => {
    const live = (live, broker, cost, today = 0) => ({ netLiq: 10_250, today, todayPct: today / 10_000, vintage: { basis: 'live', components: { live, broker, cost } } })
    for (const nothing of [live(0, 2, 0), live(0, 0, 1)]) expect(head({ live: nothing })).toMatchObject({ value: 10_250, today: null, todayPct: null })
    expect(head({ live: live(1, 2, 0) }).today).toBe(0)                // one of them is known
    expect(head({ live: live(0, 2, 0, 40) }).today).toBe(40)           // something was sold
    expect(head({ live: live(0, 0, 0) }).today).toBe(0)                // nothing is held
    expect(head({ live: live(0, 2, 0), preferBrokerMarks: true }).today).toBe(0)      // the broker's own prices are those of the day
  })
  it("under the broker's own prices the day is never split: half of it would be another vendor's", () => {
    const positions = [{ symbol: 'NVDA', side: 'Long', shares: 10, entryPrice: 100, entryDate: '2026-09-01' }]
    const prices = { NVDA: { price: 121, session: 'post_market', regular_close: 120, prev_close: 118, ext_price: 121 } }
    const live = { netLiq: 10_250, today: 30, todayPct: 0.003 }
    expect(head({ live, positions, prices, preferBrokerMarks: true })).toMatchObject({ today: 30, word: 'today', after: null })
  })
})
