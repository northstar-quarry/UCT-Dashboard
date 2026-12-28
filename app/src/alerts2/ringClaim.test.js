// app/src/alerts2/ringClaim.test.js — one ring per alert across tabs: the first claim wins, the rest stay quiet, and
// claims older than a day are dropped.
import { describe, it, expect, beforeEach } from 'vitest'
import { claimRing } from './ringClaim'

describe('claimRing', () => {
  beforeEach(() => localStorage.removeItem('uct.alerts2.rung.v1'))
  it('the first tab rings, a second claim for the same row does not, another row does', async () => {
    expect(await claimRing(41, 1000)).toBe(true)
    expect(await claimRing(41, 1001)).toBe(false)
    expect(await claimRing(42, 1002)).toBe(true)
  })
  it('a day-old claim is dropped', async () => {
    expect(await claimRing(7, 0)).toBe(true)
    expect(await claimRing(8, 25 * 3600 * 1000)).toBe(true)
    expect(Object.keys(JSON.parse(localStorage.getItem('uct.alerts2.rung.v1')))).toEqual(['8'])
  })
})
