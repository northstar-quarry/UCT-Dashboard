// App defect D16 (2026-12-20): in the iOS / Android app the "Meet Compass" card never shows on the first days (App
// Review opens the app to read it; a tip with the first screen is the first thing to dismiss). It waits until the app
// has been opened on APP_COACHMARK_LAUNCH different days. Browsers keep showing it on the first visit.
import { describe, it, expect, beforeEach } from 'vitest'
import { coachmarkOwed, APP_COACHMARK_LAUNCH, __resetCoachmarkLaunchForTests } from './orbCoachmark'

const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m } }
const KEY = 'voice.orb.coachmarkSeen'
const day = (d) => new Date(`2026-12-${String(d).padStart(2, '0')}T10:00:00`)
const launch = (storage, { inApp = true, on = 20 } = {}) => {
  __resetCoachmarkLaunchForTests()
  return coachmarkOwed(KEY, { storage, inApp, now: day(on) })
}

describe('"Meet Compass" in the app: not on the first days', () => {
  beforeEach(() => __resetCoachmarkLaunchForTests())

  it('days 1 and 2 owe nothing; the third day it was opened shows it', () => {
    expect(APP_COACHMARK_LAUNCH).toBe(3)
    const s = mem()
    expect(launch(s, { on: 20 })).toBe(false)
    expect(s.m.get(KEY)).toBe('app:1:2026-12-20')
    expect(launch(s, { on: 21 })).toBe(false)
    expect(launch(s, { on: 23 })).toBe(true)
    expect(s.m.get(KEY)).toBe('app:3:2026-12-23')
  })
  it('many launches on ONE day count once (App Review relaunching the app all afternoon never sees it)', () => {
    const s = mem()
    for (let i = 0; i < 10; i++) expect(launch(s, { on: 20 })).toBe(false)
    expect(s.m.get(KEY)).toBe('app:1:2026-12-20')
  })
  it('one page load counts at most once, however many times the orb mounts', () => {
    const s = mem()
    expect(launch(s, { on: 20 })).toBe(false)
    for (let i = 0; i < 5; i++) expect(coachmarkOwed(KEY, { storage: s, inApp: true, now: day(21) })).toBe(false)
    expect(s.m.get(KEY)).toBe('app:1:2026-12-20')
  })
  it('a count without a date (an older build) is read and moves on', () => {
    const s = mem(); s.setItem(KEY, 'app:2')
    expect(launch(s, { on: 20 })).toBe(true)
    expect(s.m.get(KEY)).toBe('app:3:2026-12-20')
  })
  it('seen ("1", what "Got it" writes) is seen for good, in the app and out', () => {
    const s = mem(); s.setItem(KEY, '1')
    expect(launch(s, { inApp: true })).toBe(false)
    expect(launch(s, { inApp: false })).toBe(false)
    expect(s.m.get(KEY)).toBe('1')
  })
  it('a browser shows it on the first visit, as before, and counts nothing', () => {
    const s = mem()
    expect(launch(s, { inApp: false })).toBe(true)
    expect(s.m.has(KEY)).toBe(false)
  })
  it('storage that throws: never shown', () => {
    const bad = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } }
    expect(launch(bad, { inApp: true })).toBe(false)
    expect(launch(bad, { inApp: false })).toBe(false)
  })
})
