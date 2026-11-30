// (2026-11-29, the same-tab repeat visit's CommitNavigation: run 46342861210) the streams' error handlers do nothing while
// the document is being replaced (lib/pageUnloading.js):
//   U1 after a pagehide that is NOT persisted, the live-prices stream's error (the frame detach's abort) changes nothing:
//      no listener is told, the snapshot keeps `connected`, and no reconnect is scheduled
//   U2 a PERSISTED pagehide (the back/forward cache) and its pageshow restore: an error after it backs off and
//      reconnects exactly as today
//   U3 a genuine network error while the page is shown: told, disconnected, reconnected after the backoff, as today
//   U4 a route change inside the app (pushState, popstate) never sets the flag
//   U5 every EventSource error handler, and the flow WebSocket close handler (review of #3400), checks the flag first
//   U6 (review of #3400, the belt) a pageshow or the page becoming visible clears the flag
//   U7 (the A/B's trace: Chrome aborts the streams BEFORE pagehide) the prices pool never notifies inside an error; it
//      tells its subscribers in a task of their own
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

vi.mock('./realtimeCandle', () => ({ applyTick: vi.fn(), applyBarClose: vi.fn(), applyCorrection: vi.fn() }))

import * as mgr from './priceStreamManager'
import { isPageUnloading, __resetPageUnloadingForTests } from './pageUnloading'

class FakeEventSource {
  static instances = []
  constructor(url) { this.url = url; this.listeners = {}; this.closed = false; FakeEventSource.instances.push(this) }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn) }
  close() { this.closed = true }
  emitOpen() { this.onopen?.() }
  emitError() { this.onerror?.() }
}
const open = () => FakeEventSource.instances.filter((es) => !es.closed)
const hide = (persisted) => { const e = new Event('pagehide'); Object.defineProperty(e, 'persisted', { value: persisted }); window.dispatchEvent(e) }
const show = (persisted) => { const e = new Event('pageshow'); Object.defineProperty(e, 'persisted', { value: persisted }); window.dispatchEvent(e) }

function connected(listener) {
  mgr.subscribe(['AAPL'], listener)
  vi.advanceTimersByTime(mgr.REBUILD_DEBOUNCE_MS + 10)
  const es = open()[0]
  es.emitOpen()
  vi.advanceTimersByTime(5000)   // past the publish throttle
  return es
}

beforeEach(() => {
  vi.useFakeTimers()
  FakeEventSource.instances = []
  globalThis.EventSource = FakeEventSource
  mgr._resetForTests()
  __resetPageUnloadingForTests()
})
afterEach(() => { mgr._resetForTests(); __resetPageUnloadingForTests(); vi.useRealTimers() })

describe('the streams are quiet while the document is replaced', () => {
  it('U1 a non-persisted pagehide: the detach abort tells nobody and schedules nothing', () => {
    const listener = vi.fn()
    const es = connected(listener)
    expect(mgr.getSnapshot().connected, 'NON-VACUITY').toBe(true)
    listener.mockClear()
    hide(false)
    expect(isPageUnloading()).toBe(true)
    es.emitError()
    expect(listener).not.toHaveBeenCalled()
    expect(mgr.getSnapshot().connected).toBe(true)
    const n = FakeEventSource.instances.length
    vi.advanceTimersByTime(20_000)   // past the error's 5 s backoff (the 30 s silence watchdog is not this handler's)
    expect(FakeEventSource.instances.length, 'a reconnect was scheduled').toBe(n)
  })

  it('U2 a persisted pagehide and its restore: an error after it reconnects as today', () => {
    const listener = vi.fn()
    const es = connected(listener)
    hide(true)
    show(true)
    expect(isPageUnloading()).toBe(false)
    listener.mockClear()
    es.emitError()
    expect(mgr.getSnapshot().connected).toBe(false)
    vi.advanceTimersByTime(0)
    expect(listener).toHaveBeenCalled()
    vi.advanceTimersByTime(5000)
    expect(open(), 'reconnected after the backoff').toHaveLength(1)
  })

  it('U3 a genuine network error while shown: told, disconnected, reconnected', () => {
    const listener = vi.fn()
    const es = connected(listener)
    listener.mockClear()
    es.emitError()
    expect(mgr.getSnapshot().connected, 'the snapshot changes at once').toBe(false)
    vi.advanceTimersByTime(0)
    expect(listener, 'told one task later').toHaveBeenCalledTimes(1)
    expect(open()).toHaveLength(0)
    vi.advanceTimersByTime(5000)
    expect(open()).toHaveLength(1)
  })

  // (#3400's A/B 46355100045) Chrome aborts a replaced document's streams in its frame detach BEFORE its pagehide: the
  // flag is still false then, so the prices pool tells its subscribers in a task of their own (a detached document
  // never runs it), never synchronously inside the error
  it('U7 an abort before any pagehide (the detach) renders nothing synchronously; the snapshot still changes', () => {
    const listener = vi.fn()
    const es = connected(listener)
    listener.mockClear()
    expect(isPageUnloading()).toBe(false)
    es.emitError()
    expect(listener, 'a subscriber was told inside the error').not.toHaveBeenCalled()
    expect(mgr.getSnapshot().connected).toBe(false)
    es.emitError()
    vi.advanceTimersByTime(0)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('U4 a route change inside the app is not an unload', () => {
    window.history.pushState({}, '', '/charts?x=1')
    window.dispatchEvent(new PopStateEvent('popstate'))
    window.history.pushState({}, '', '/')
    expect(isPageUnloading()).toBe(false)
  })

  it('U6 (review of #3400, the belt) a pageshow, or the page becoming visible, clears the flag', () => {
    hide(false)
    expect(isPageUnloading(), 'NON-VACUITY').toBe(true)
    show(false)
    expect(isPageUnloading()).toBe(false)
    hide(false)
    expect(isPageUnloading(), 'NON-VACUITY').toBe(true)
    const own = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    try { document.dispatchEvent(new Event('visibilitychange')) } finally {
      if (own) Object.defineProperty(document, 'visibilityState', own); else delete document.visibilityState
    }
    expect(isPageUnloading()).toBe(false)
  })

  it('U5 every EventSource error handler, and the flow WebSocket close handler, checks the flag first', () => {
    const root = path.resolve(globalThis.process.cwd(), 'src')
    const files = ['lib/priceStreamManager.js', 'lib/barsStreamManager.js', 'lib/quotePush.js', 'lib/timeSalesStreamManager.js',
      'lib/tradeExchangeNewsStreamManager.js', 'lib/chatStreamManager.js', 'hooks/useRealtimePrices.js', 'useFlowWebSocket.js']
    for (const f of files) {
      const src = fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n')
      const handlers = src.match(/(es\.onerror|ws\.onclose)\s*=\s*(async\s*)?\(\)\s*=>\s*\{[^\n]*\n(\s*\/\/[^\n]*\n)*\s*[^\n]+/g) || []
      expect(handlers.length, `${f}: NON-VACUITY, an es.onerror / ws.onclose`).toBeGreaterThan(0)
      for (const h of handlers) expect(h, `${f}: the first statement is the unloading check`).toMatch(/if \(isPageUnloading\(\)\) return$/)
      // (review of #3400) ...and no handler TELLS anyone itself: every notify / setState it makes goes through notifySoon
      // (or a *Soon wrapper of it), since Chrome's detach abort comes before pagehide and the flag cannot see it
      for (const body of handlerBodies(src)) {
        expect(body, `${f}: NON-VACUITY, the handler tells someone (in its own task)`).toMatch(/\bnotifySoon\(|\bpublishSoon\(|\bbumpMetaSoon\(|_updateHealth\(\{ soon: true \}\)/)
        expect(body, `${f}: a direct notify inside the handler`).not.toMatch(/\b_publish\(\)|(^|[^.\w])publish\(|\bbumpMeta\(\)|_updateHealth\(\)/)
        for (const line of body.split('\n')) {
          if (/\b(setConnected|setWsStatus|_notifyStatus)\(/.test(line)) expect(line, `${f}: a setState / notify outside notifySoon`).toMatch(/notifySoon\(/)
        }
      }
    }
  })
})

// the bodies of every `es.onerror = () => {...}` / `ws.onclose = () => {...}` in `src` (brace-matched)
function handlerBodies(src) {
  const out = []
  const re = /(es\.onerror|ws\.onclose)\s*=\s*(async\s*)?\(\)\s*=>\s*\{/g
  let m
  while ((m = re.exec(src))) {
    let depth = 1
    let i = m.index + m[0].length
    while (i < src.length && depth > 0) { if (src[i] === '{') depth++; else if (src[i] === '}') depth--; i++ }
    out.push(src.slice(m.index + m[0].length, i - 1))
  }
  return out
}

// (review of #3400) importing lib/pageUnloading.js has no load-time effect (a worker graph importing a stream module
// gains no listener); the listeners install on first use, and a pagehide after a LATE install still flags
describe('U8 the install is lazy', () => {
  it('no listener at import; installed on first use; a later non-persisted pagehide flags, a persisted one does not', async () => {
    vi.resetModules()
    const add = vi.spyOn(window, 'addEventListener')
    const fresh = await import('./pageUnloading')
    expect(add.mock.calls.filter(([t]) => t === 'pagehide' || t === 'pageshow'), 'a listener at import').toEqual([])
    expect(fresh.isPageUnloading()).toBe(false)   // the first use installs
    expect(add.mock.calls.some(([t]) => t === 'pagehide'), 'NON-VACUITY: installed on first use').toBe(true)
    hide(true)
    expect(fresh.isPageUnloading(), 'a persisted pagehide after a late install').toBe(false)
    hide(false)
    expect(fresh.isPageUnloading(), 'a non-persisted pagehide after a late install').toBe(true)
    show(true)
    expect(fresh.isPageUnloading()).toBe(false)
    add.mockRestore()
  })
})
