import { describe, expect, it } from 'vitest'
import { sessionNow } from './sessionNow'

// Wednesday 2026-12-09 is a regular trading day; New York is five hours behind UTC in December.
const et = (day, hhmm) => new Date(`2026-12-${day}T${hhmm}:00-05:00`)

describe('the part of the trading day it is now', () => {
  it.each([
    ['03:59', 'postclose'], ['04:00', 'premarket'], ['09:29', 'premarket'], ['09:30', 'market'],
    ['15:59', 'market'], ['16:00', 'postclose'], ['19:00', 'postclose'], ['23:30', 'postclose'],
  ])('a trading day at %s New York time is %s', (hhmm, want) => {
    expect(sessionNow(et('09', hhmm))).toBe(want)
  })
  it('a weekend and a market holiday are after the close all day', () => {
    expect(sessionNow(et('12', '10:30'))).toBe('postclose')      // Saturday
    expect(sessionNow(et('25', '10:30'))).toBe('postclose')      // Christmas Day
  })
})
