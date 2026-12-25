// Lane SP: a return to the app refreshes Today, the lists and quotes IN PLACE, once, only when what is on screen is
// a minute old or more; offline it waits for the network.
import { describe, expect, it, vi } from 'vitest'
import { createResumeRevalidator, isResumeKey, RESUME_DELAY_MS, REFRESH_AFTER_MS } from './resumeRevalidate'

function rig({ online = true } = {}) {
  let t = 1_000_000
  const timers = []
  const doc = new EventTarget()
  let vis = 'visible'
  Object.defineProperty(doc, 'visibilityState', { get: () => vis })
  const win = new EventTarget()
  let resumeCb = null
  const net = { online }
  const revalidate = vi.fn()
  const pollQuotes = vi.fn()
  const stop = createResumeRevalidator({
    revalidate, pollQuotes, doc, win,
    onResume: (cb) => { resumeCb = cb; return () => { resumeCb = null } },
    now: () => t,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    clearTimer: () => {},
    online: () => net.online,
  })
  return {
    revalidate, pollQuotes, stop, net, win, timers,
    advance: (ms) => { t += ms },
    hide: () => { vis = 'hidden'; doc.dispatchEvent(new Event('visibilitychange')) },
    show: () => { vis = 'visible'; doc.dispatchEvent(new Event('visibilitychange')) },
    nativeResume: () => resumeCb && resumeCb(),
    flush: () => { while (timers.length) timers.shift().fn() },
  }
}

describe('isResumeKey', () => {
  it.each([
    ['/api/rundown', true], [['/api/alerts?limit=20', 'u1'], true], ['/api/watchlists?include_prebuilt=0', true],
    ['/api/live-prices?tickers=NVDA', true], ['/api/uct20/portfolio', true], ['/api/me/places?device_id=x', true],
    ['/api/alerts-history', false], ['/api/j2/notes', false], [null, false], [['/api/bars/NVDA'], false],
  ])('%j -> %s', (key, want) => { expect(isResumeKey(key)).toBe(want) })
})

describe('createResumeRevalidator', () => {
  it('back after a minute: refreshes once, after the network settles, and asks the quote store too', () => {
    const r = rig()
    r.hide(); r.advance(REFRESH_AFTER_MS + 5_000); r.show()
    expect(r.revalidate).not.toHaveBeenCalled()      // not in the first instant of the resume
    expect(r.timers[0].ms).toBe(RESUME_DELAY_MS)
    r.flush()
    expect(r.revalidate).toHaveBeenCalledTimes(1)
    expect(r.pollQuotes).toHaveBeenCalledTimes(1)
  })

  it('back after a few seconds with fresh data: nothing', () => {
    const r = rig()
    r.hide(); r.advance(10_000); r.show(); r.flush()
    expect(r.revalidate).not.toHaveBeenCalled()
  })

  it('the browser AND the shell reporting the same return refresh once', () => {
    const r = rig()
    r.hide(); r.advance(REFRESH_AFTER_MS * 2); r.show(); r.nativeResume()
    r.win.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    r.flush(); r.nativeResume(); r.flush()
    expect(r.revalidate).toHaveBeenCalledTimes(1)
  })

  it('a native resume alone (no visibilitychange) still refreshes stale data', () => {
    const r = rig()
    r.advance(REFRESH_AFTER_MS + 1); r.nativeResume(); r.flush()
    expect(r.revalidate).toHaveBeenCalledTimes(1)
  })

  it('offline: waits for the network, then refreshes', () => {
    const r = rig({ online: false })
    r.advance(REFRESH_AFTER_MS + 1); r.nativeResume(); r.flush()
    expect(r.revalidate).not.toHaveBeenCalled()
    r.net.online = true
    r.win.dispatchEvent(new Event('online')); r.flush()
    expect(r.revalidate).toHaveBeenCalledTimes(1)
  })

  it('stopped: never refreshes', () => {
    const r = rig()
    r.stop(); r.advance(REFRESH_AFTER_MS * 3); r.show(); r.nativeResume(); r.flush()
    expect(r.revalidate).not.toHaveBeenCalled()
  })
})
