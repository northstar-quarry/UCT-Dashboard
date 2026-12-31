// The option form (components/options/AddOptionStrategyModal.jsx) as it is filled in. A strategy has one number of contracts
// and one expiration for all its legs, so they are typed once; "Set every leg on its own" gives each leg its own, and a custom
// strategy always has that.
import { STRATEGY_TEMPLATES } from './strategyTemplates'

/** Strategies whose legs expire on different days. */
const OWN_DAYS = ['calendar', 'diagonal']
export const ownDays = (t) => t.each || OWN_DAYS.includes(t.type)

/** What the form opens with. `qty` of a leg is its share of the strategy (a butterfly sells two) until each leg has its own. */
export function newTicket(type = 'long_call') {
  const { direction, legs } = STRATEGY_TEMPLATES[type]
  return { type, direction, contracts: '1', expiration: '', each: type === 'custom', legs: legs.map((l) => ({ ...l })) }
}

/** The legs with their own contracts and expiration, as they are saved. */
export function wholeLegs(t) {
  return t.legs.map((l) => ({
    ...l,
    qty: t.each ? Number(l.qty) : l.qty * Number(t.contracts),
    expiration: ownDays(t) ? l.expiration : t.expiration,
  }))
}

/** Another strategy: what was typed stays wherever the new one has a place for it. */
export function withStrategy(t, type) {
  const { direction, legs } = STRATEGY_TEMPLATES[type]
  const had = wholeLegs(t)
  if (type === 'custom') return { ...t, type, direction, each: true, legs: had }
  const day = had[0].expiration
  const days = OWN_DAYS.includes(type)
  return {
    type, direction, each: false,
    contracts: t.each ? String(had[0].qty || 1) : t.contracts,
    expiration: days ? '' : day,
    legs: legs.map((l, i) => ({
      ...l, strike: had[i]?.strike ?? '', entryPrice: had[i]?.entryPrice ?? '',
      // only the near month is known when the strategy before had one day for all
      expiration: days ? (ownDays(t) ? had[i]?.expiration ?? '' : i === 0 ? day : '') : '',
    })),
  }
}

/** Every leg on its own, or one number of contracts and one expiration for all of them again. */
export function withEachLeg(t, each) {
  return each ? { ...t, each, legs: wholeLegs(t) } : { ...withStrategy(t, t.type), direction: t.direction }
}

const whole = (n) => Number.isInteger(Number(n)) && Number(n) > 0

/** What is missing or cannot be right, as { field, words }; null when it can be saved. A leg's field is named with its place
 *  ("strike-0"). One that has run out can be written down too (the open book offers to close it as expired), so an expiration is held
 *  against the day of the entry and not against today. */
export function ticketProblem(t, entryDate) {
  const dayWords = (day) => (!day ? 'Enter the expiration.' : day < entryDate ? 'The expiration can’t be before the entry.' : '')
  if (!t.each && !whole(t.contracts)) return { field: 'contracts', words: 'Enter how many contracts, as a whole number.' }
  if (!ownDays(t) && dayWords(t.expiration)) return { field: 'expiration', words: dayWords(t.expiration) }
  for (const [i, l] of t.legs.entries()) {
    if (!(Number(l.strike) > 0)) return { field: `strike-${i}`, words: 'Enter the strike.' }
    if (ownDays(t) && dayWords(l.expiration)) return { field: `expiration-${i}`, words: dayWords(l.expiration) }
    if (t.each && !whole(l.qty)) return { field: `qty-${i}`, words: 'Enter how many contracts, as a whole number.' }
    if (l.entryPrice === '') return { field: `price-${i}`, words: 'Enter the price.' }
    if (!(Number(l.entryPrice) >= 0)) return { field: `price-${i}`, words: 'A price can’t be below zero.' }
  }
  return null
}

/** "Buy call", "Sell 2 calls". */
export function legWords({ side, contractType, qty = 1 }) {
  return `${side === 'buy' ? 'Buy' : 'Sell'} ${qty > 1 ? `${qty} ${contractType}s` : contractType}`
}
