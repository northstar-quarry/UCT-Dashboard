// app/src/lib/ownReload.test.js — what a page takes over from the page before it, and only after that page reloaded ITSELF.
//   N1 after its own reload: the rows the page before had seen, for the same member
//   N2 a page the member loaded (no note, one of another time): nothing
//   N3 another member, a broken note, no storage: nothing, and nothing throws
//   N4 the page's beginning is read from the wall clock at its load, not from performance.timeOrigin (hours off after a sleep)
//   N5 the same answer for every reader, however late: this page keeps its own rows under the same key   N6 and none after a sign-out
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { BEGAN_AT, OWN_RELOAD_KEY, OWN_RELOAD_MS, __newPageForTests, alertsSeenBefore, keepAlertsSeen, ownReload } from './ownReload'
import { __resetPrefsSessionForTests, publishPrefsUser } from './prefsSession'

/** A page begins that finds this note. */
const note = (at) => { __newPageForTests(); sessionStorage.setItem(OWN_RELOAD_KEY, JSON.stringify({ target: 'x', at })) }

describe('the page after a reload of its own', () => {
  beforeEach(() => { sessionStorage.clear(); __newPageForTests(); __resetPrefsSessionForTests() })
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); vi.resetModules() })

  it('N1 goes on from the rows the page before had seen', () => {
    keepAlertsSeen('m1', [3, 2, 1])
    for (const ago of [0, 1500, OWN_RELOAD_MS - 1]) {
      note(BEGAN_AT - ago)
      expect(ownReload().target).toBe('x')
      expect(alertsSeenBefore('m1'), String(ago)).toEqual(new Set([1, 2, 3]))
    }
  })

  it('N2 a page the member loaded takes nothing over', () => {
    keepAlertsSeen('m1', [1])
    expect(alertsSeenBefore('m1')).toBeNull()                              // no reload of its own at all
    for (const at of [BEGAN_AT - OWN_RELOAD_MS, BEGAN_AT + OWN_RELOAD_MS, BEGAN_AT - 3600_000, null, 'soon']) {
      note(at)
      expect(ownReload(), String(at)).toBeNull()
      expect(alertsSeenBefore('m1'), String(at)).toBeNull()
    }
  })

  it('N3 another member, a broken note, no storage: nothing, and nothing throws', () => {
    note(BEGAN_AT)
    expect(alertsSeenBefore('m1')).toBeNull()                              // nothing kept
    note(BEGAN_AT); keepAlertsSeen('m1', [1])
    expect(alertsSeenBefore('m2')).toBeNull()
    expect(alertsSeenBefore('m1')).toEqual(new Set([1]))                   // (the control: it is there)
    note(BEGAN_AT); keepAlertsSeen('m1', null)
    expect(alertsSeenBefore('m1')).toBeNull()
    keepAlertsSeen('m1', [1]); __newPageForTests(); sessionStorage.setItem(OWN_RELOAD_KEY, '{')
    expect(alertsSeenBefore('m1')).toBeNull()
    __newPageForTests()
    vi.stubGlobal('sessionStorage', { getItem() { throw new Error('blocked') }, setItem() { throw new Error('full') } })
    expect(() => keepAlertsSeen('m1', [1])).not.toThrow()
    expect(alertsSeenBefore('m1')).toBeNull()
  })

  it('N5 the second to ask, later and after this page kept its own rows, is told the same', () => {
    keepAlertsSeen('m1', [1]); note(BEGAN_AT)
    expect(alertsSeenBefore('m1')).toEqual(new Set([1]))
    keepAlertsSeen('m1', [3, 2, 1])
    expect(alertsSeenBefore('m1')).toEqual(new Set([1]))
  })

  it('N6 once a member has signed out, nobody is told anything, the same member signed in again neither', () => {
    keepAlertsSeen('m1', [1]); note(BEGAN_AT)
    publishPrefsUser('m1')                                                 // (context/AuthContext.jsx, at every change of member)
    expect(alertsSeenBefore('m1')).toEqual(new Set([1]))                   // (the control: the first answer is no change)
    publishPrefsUser(null); publishPrefsUser('m1')
    expect(alertsSeenBefore('m1')).toBeNull()
    publishPrefsUser('m2')
    expect(alertsSeenBefore('m2')).toBeNull()
  })

  it('N4 its beginning comes from the clock of its first moments', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-31T10:00:02Z') })
    vi.stubGlobal('performance', { now: () => 2000, timeOrigin: Date.parse('2026-12-31T00:00:00Z') })
    vi.resetModules()
    expect((await import('./ownReload')).BEGAN_AT).toBe(Date.parse('2026-12-31T10:00:00Z'))
  })
})
