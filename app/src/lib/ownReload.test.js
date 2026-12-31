// app/src/lib/ownReload.test.js — what a page takes over from the page before it, and only after that page reloaded ITSELF.
//   N1 after its own reload: the rows the page before had seen, for the same member
//   N2 a page the member loaded (no note, one of another time): nothing
//   N3 another member, a broken note, no storage: nothing, and nothing throws
//   N4 the page's beginning is read from the wall clock at its load, not from performance.timeOrigin (hours off after a sleep)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { BEGAN_AT, OWN_RELOAD_KEY, OWN_RELOAD_MS, alertsSeenBefore, keepAlertsSeen } from './ownReload'

const note = (at) => sessionStorage.setItem(OWN_RELOAD_KEY, JSON.stringify({ target: 'x', at }))

describe('the page after a reload of its own', () => {
  beforeEach(() => sessionStorage.clear())
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); vi.resetModules() })

  it('N1 goes on from the rows the page before had seen', () => {
    keepAlertsSeen('m1', [3, 2, 1])
    for (const ago of [0, 1500, OWN_RELOAD_MS - 1]) {
      note(BEGAN_AT - ago)
      expect(alertsSeenBefore('m1'), String(ago)).toEqual(new Set([1, 2, 3]))
    }
  })

  it('N2 a page the member loaded takes nothing over', () => {
    keepAlertsSeen('m1', [1])
    expect(alertsSeenBefore('m1')).toBeNull()                              // no reload of its own at all
    for (const at of [BEGAN_AT - OWN_RELOAD_MS, BEGAN_AT + OWN_RELOAD_MS, BEGAN_AT - 3600_000, null, 'soon']) {
      note(at)
      expect(alertsSeenBefore('m1'), String(at)).toBeNull()
    }
  })

  it('N3 another member, a broken note, no storage: nothing, and nothing throws', () => {
    note(BEGAN_AT)
    expect(alertsSeenBefore('m1')).toBeNull()                              // nothing kept
    keepAlertsSeen('m1', [1])
    expect(alertsSeenBefore('m2')).toBeNull()
    keepAlertsSeen('m1', null)
    expect(alertsSeenBefore('m1')).toBeNull()
    sessionStorage.setItem(OWN_RELOAD_KEY, '{')
    expect(alertsSeenBefore('m1')).toBeNull()
    vi.stubGlobal('sessionStorage', { getItem() { throw new Error('blocked') }, setItem() { throw new Error('full') } })
    expect(() => keepAlertsSeen('m1', [1])).not.toThrow()
    expect(alertsSeenBefore('m1')).toBeNull()
  })

  it('N4 its beginning comes from the clock of its first moments', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-31T10:00:02Z') })
    vi.stubGlobal('performance', { now: () => 2000, timeOrigin: Date.parse('2026-12-31T00:00:00Z') })
    vi.resetModules()
    expect((await import('./ownReload')).BEGAN_AT).toBe(Date.parse('2026-12-31T10:00:00Z'))
  })
})
