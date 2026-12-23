// Lane SP (2026-12-23): buttons that name their page warm it on the press, a warmed page is handed to React
// synchronously, and the idle warm fetches the likely next pages one at a time, never on a slow or metered line.
import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  routeHrefFrom,
  createRoutePrefetcher,
  attachRoutePrefetch,
  rememberModule,
} from './routePrefetch'
import { idleWarm } from './lib/idleWarm'

function makeImporters(paths = ['/journal', '/options-flow', '/community', '/charts']) {
  const calls = []
  const m = new Map()
  for (const p of paths) m.set(p, (path) => { calls.push([p, path]); return Promise.resolve({ default: p }) })
  return { importers: m, calls }
}

afterEach(() => { document.body.innerHTML = '' })

describe('a button that names its page', () => {
  it('routeHrefFrom reads data-prefetch-route (an in-app path only)', () => {
    document.body.innerHTML = '<button data-prefetch-route="/journal?x=1">J</button><button data-prefetch-route="//evil.example">X</button>'
    const [ok, ext] = document.body.querySelectorAll('button')
    expect(routeHrefFrom(ok)).toBe('/journal')
    expect(routeHrefFrom(ext)).toBe(null)
  })

  it.each(['touchstart', 'pointerdown'])('a real %s on the tab button (or its icon) warms the page at once', (type) => {
    document.body.innerHTML = '<nav><button data-tab="journal" data-prefetch-route="/journal"><span id="icon">i</span></button></nav>'
    const { importers, calls } = makeImporters()
    const detach = attachRoutePrefetch(document, createRoutePrefetcher(importers))
    document.getElementById('icon').dispatchEvent(new Event(type, { bubbles: true }))
    expect(calls).toEqual([['/journal', '/journal']])
    detach()
  })

  it('a plain button with no named page warms nothing', () => {
    document.body.innerHTML = '<button id="b">Sign out</button>'
    const { importers, calls } = makeImporters()
    const detach = attachRoutePrefetch(document, createRoutePrefetcher(importers))
    document.getElementById('b').dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(calls).toEqual([])
    detach()
  })
})

describe('rememberModule', () => {
  it('hands the module back synchronously once it has loaded, and not before', async () => {
    const page = rememberModule(() => Promise.resolve({ default: 'Page' }))
    expect(page.loaded()).toBe(null)
    await page.load()
    expect(page.loaded()).toEqual({ default: 'Page' })
  })
})

describe('idleWarm', () => {
  const runIdle = () => {
    const slots = []
    return { idle: (fn) => slots.push(fn), slots }
  }
  const flush = () => new Promise((r) => setTimeout(r, 0))

  it('warms the listed pages ONE AT A TIME, each idle slot after the last import settled', async () => {
    const { importers, calls } = makeImporters()
    const pf = createRoutePrefetcher(importers)
    const { idle, slots } = runIdle()
    idleWarm(pf, ['/journal', '/options-flow'], { idle, getConnection: () => null })
    expect(calls).toEqual([])            // nothing before the phone is idle
    slots.shift()()
    expect(calls.map((c) => c[0])).toEqual(['/journal'])
    expect(slots.length).toBe(0)         // the next waits for the first to land
    await flush()
    slots.shift()()
    expect(calls.map((c) => c[0])).toEqual(['/journal', '/options-flow'])
  })

  it.each([[{ saveData: true }], [{ effectiveType: '2g' }], [{ effectiveType: 'slow-2g' }]])('spends nothing on %o', (conn) => {
    const { importers, calls } = makeImporters()
    const { idle, slots } = runIdle()
    idleWarm(createRoutePrefetcher(importers), ['/journal'], { idle, getConnection: () => conn })
    expect(slots.length).toBe(0)
    expect(calls).toEqual([])
  })

  it('waits while the app is hidden, then carries on when it is seen again', async () => {
    const { importers, calls } = makeImporters()
    const { idle, slots } = runIdle()
    let state = 'hidden'
    const doc = new EventTarget()
    Object.defineProperty(doc, 'visibilityState', { get: () => state })
    idleWarm(createRoutePrefetcher(importers), ['/journal'], { idle, getConnection: () => null, doc })
    slots.shift()()
    expect(calls).toEqual([])
    state = 'visible'
    doc.dispatchEvent(new Event('visibilitychange'))
    slots.shift()()
    expect(calls.map((c) => c[0])).toEqual(['/journal'])
  })

  it('stops when told to', () => {
    const { importers, calls } = makeImporters()
    const { idle, slots } = runIdle()
    const stop = idleWarm(createRoutePrefetcher(importers), ['/journal'], { idle, getConnection: () => null })
    stop()
    slots.shift()?.()
    expect(calls).toEqual([])
  })

  it('a failed warm does not stop the queue', async () => {
    const m = new Map([['/a', () => Promise.reject(new Error('net'))], ['/b', vi.fn(() => Promise.resolve({}))]])
    const { idle, slots } = runIdle()
    idleWarm(createRoutePrefetcher(m), ['/a', '/b'], { idle, getConnection: () => null })
    slots.shift()()
    await flush(); await flush()
    slots.shift()()
    expect(m.get('/b')).toHaveBeenCalled()
  })
})
