import { describe, expect, it } from 'vitest'
import { legWords, newTicket, ticketProblem, wholeLegs, withEachLeg, withStrategy } from './optionLegs'

const typed = (t, legs, more = {}) => ({ ...t, ...more, legs: t.legs.map((l, i) => ({ ...l, ...legs[i] })) })
const ENTRY = '2026-12-28'

describe('one number of contracts and one expiration for the whole strategy', () => {
  it('go to every leg, and a butterfly sells twice as many in the middle', () => {
    const t = { ...withStrategy(newTicket(), 'call_butterfly'), contracts: '3', expiration: '2027-01-15' }
    expect(wholeLegs(t).map((l) => [l.side, l.qty, l.expiration])).toEqual([['buy', 3, '2027-01-15'], ['sell', 6, '2027-01-15'], ['buy', 3, '2027-01-15']])
  })
  it('a calendar has a day for each leg, and its contracts are still typed once', () => {
    const t = typed({ ...withStrategy(newTicket(), 'calendar'), contracts: '2' }, [{ expiration: '2027-01-15' }, { expiration: '2027-03-19' }])
    expect(wholeLegs(t).map((l) => [l.qty, l.expiration])).toEqual([[2, '2027-01-15'], [2, '2027-03-19']])
  })
})

describe('another strategy keeps what was typed', () => {
  const call = typed({ ...newTicket(), contracts: '5', expiration: '2027-01-15' }, [{ strike: '550', entryPrice: '5.10' }])
  it('strike, price, contracts and expiration stay; the side, the type and the direction are the new one\'s', () => {
    const t = withStrategy(call, 'long_put')
    expect(t).toMatchObject({ type: 'long_put', direction: 'bearish', contracts: '5', expiration: '2027-01-15', each: false })
    expect(t.legs).toEqual([expect.objectContaining({ side: 'buy', contractType: 'put', strike: '550', entryPrice: '5.10' })])
  })
  it('going to a calendar only the near month is known', () => {
    expect(withStrategy(call, 'calendar').legs.map((l) => l.expiration)).toEqual(['2027-01-15', ''])
  })
  it('a custom strategy starts from the legs that were there, each with its own contracts and day', () => {
    const t = withStrategy(call, 'custom')
    expect(t).toMatchObject({ each: true, legs: [{ side: 'buy', contractType: 'call', qty: 5, expiration: '2027-01-15', strike: '550' }] })
    expect(withStrategy(t, 'long_call')).toMatchObject({ each: false, contracts: '5', expiration: '2027-01-15', legs: [{ qty: 1, strike: '550' }] })
  })
})

describe('every leg on its own', () => {
  it('starts from the shared numbers, and going back takes them from the first leg', () => {
    const t = typed({ ...withStrategy(newTicket(), 'iron_condor'), contracts: '4', expiration: '2027-01-15', direction: 'bullish' }, [{ strike: '90' }])
    const own = withEachLeg(t, true)
    expect(own.legs.map((l) => [l.qty, l.expiration])).toEqual(Array(4).fill([4, '2027-01-15']))
    expect(withEachLeg(own, false)).toMatchObject({ contracts: '4', expiration: '2027-01-15', each: false, direction: 'bullish', legs: [{ strike: '90', qty: 1 }, {}, {}, {}] })
  })
  it('a calendar keeps both its days on the way back', () => {
    const t = typed(withStrategy(newTicket(), 'calendar'), [{ expiration: '2027-01-15' }, { expiration: '2027-03-19' }])
    expect(withEachLeg(withEachLeg(t, true), false).legs.map((l) => l.expiration)).toEqual(['2027-01-15', '2027-03-19'])
  })
})

describe('what stops the save', () => {
  const spread = { ...withStrategy(newTicket(), 'vertical_debit_call'), contracts: '1', expiration: '2027-01-15' }
  const full = typed(spread, [{ strike: '550', entryPrice: '5' }, { strike: '560', entryPrice: '0' }])
  it('names the field it is about, one at a time, in the order they stand', () => {
    expect(ticketProblem({ ...spread, contracts: '' }, ENTRY)?.field).toBe('contracts')
    expect(ticketProblem({ ...spread, contracts: '1.5' }, ENTRY)?.field).toBe('contracts')
    expect(ticketProblem({ ...spread, expiration: '' }, ENTRY)).toEqual({ field: 'expiration', words: 'Enter the expiration.' })
    expect(ticketProblem({ ...spread, expiration: '2026-12-27' }, ENTRY)).toEqual({ field: 'expiration', words: 'The expiration can’t be before the entry.' })
    expect(ticketProblem(spread, ENTRY)).toEqual({ field: 'strike-0', words: 'Enter the strike.' })
    expect(ticketProblem(typed(full, [{}, { entryPrice: '' }]), ENTRY)).toEqual({ field: 'price-1', words: 'Enter the price.' })
    expect(ticketProblem(typed(full, [{ entryPrice: '-1' }]), ENTRY)?.field).toBe('price-0')
  })
  it('an option that expires on the day of its entry, or cost nothing, can be saved', () => {
    expect(ticketProblem(full, ENTRY)).toBeNull()
    expect(ticketProblem({ ...full, expiration: ENTRY }, ENTRY)).toBeNull()
  })
  it('with every leg on its own each one is looked at', () => {
    const own = withEachLeg(full, true)
    expect(ticketProblem(own, ENTRY)).toBeNull()
    expect(ticketProblem(typed(own, [{}, { qty: '' }]), ENTRY)?.field).toBe('qty-1')
    expect(ticketProblem(typed(own, [{}, { expiration: '2026-12-01' }]), ENTRY)?.field).toBe('expiration-1')
  })
})

it('a leg in words', () => {
  expect(legWords({ side: 'buy', contractType: 'put' })).toBe('Buy put')
  expect(legWords({ side: 'sell', contractType: 'call', qty: 2 })).toBe('Sell 2 calls')
})
