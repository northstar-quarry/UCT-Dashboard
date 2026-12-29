// What a trade risks against the member's own limit (riskLimit.js): both log forms read this one answer.
import { describe, expect, it } from 'vitest'
import { riskLimit } from './riskLimit'

const trade = { shares: 100, entryPrice: 50, stopPrice: 48, side: 'Long' }          // $200 at risk
const settings = { accountSize: 10_000, maxRiskPerTradePct: 1 }

describe('the member\'s own limit on one trade', () => {
  it('works out the risk as a share of the account and says when it is over', () => {
    expect(riskLimit({ settings, ...trade })).toEqual({ risk: 2, limit: expect.objectContaining({ cap: 1, over: true, raised: false }) })
    expect(riskLimit({ settings: { ...settings, maxRiskPerTradePct: 2 }, ...trade }).limit.over).toBe(false)     // at the limit is not over it
  })
  it('raises the limit for a setup the member rated A+, by their own factor, and for no other', () => {
    const rated = { ...settings, aPlusSetups: ['VCP'], aPlusRiskMultiplier: 2 }
    expect(riskLimit({ settings: rated, setup: 'VCP', ...trade }).limit).toMatchObject({ cap: 2, over: false, aPlus: true, raised: true, base: 1, times: 2 })
    expect(riskLimit({ settings: rated, setup: 'Flag', ...trade }).limit).toMatchObject({ cap: 1, over: true, aPlus: false, raised: false })
    expect(riskLimit({ settings: { ...rated, aPlusRiskMultiplier: 1 }, setup: 'VCP', ...trade }).limit.raised).toBe(false)
  })
  it('never speaks without a limit, or without a stop to work from', () => {
    expect(riskLimit({ settings: { accountSize: 10_000 }, ...trade }).limit.over).toBe(false)
    const open = riskLimit({ settings, ...trade, stopPrice: null })
    expect(open.risk).toBeNull()
    expect(open.limit.over).toBe(false)
    expect(riskLimit({ settings: null, ...trade }).limit.over).toBe(false)
  })
})
