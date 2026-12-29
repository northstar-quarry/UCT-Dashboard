import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Suspense } from 'react'
import { render, screen, cleanup } from '@testing-library/react'
import lazyWithRetry, { lazyDeferrable, RELOAD_FLAG, RELOAD_AGAIN_MS } from './lazyWithRetry'
import ErrorBoundary from '../components/ErrorBoundary'
import { registerPopout } from '../lib/popoutRegistry'
import { __resetReloadGuardForTests, isUpdateAnnounced } from '../lib/reloadGuard'

const chunkErr = () => new Error('Failed to fetch dynamically imported module: /assets/x.js')
let reloadSpy
const realLocation = window.location

beforeEach(() => {
  sessionStorage.clear()
  __resetReloadGuardForTests()
  reloadSpy = vi.fn()
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { pathname: '/', search: '', hash: '', href: 'http://localhost/', reload: reloadSpy },
  })
})
afterEach(() => {
  cleanup()
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation })
})

describe('lazyWithRetry with no pop-outs (today exactly)', () => {
  it('reloads once on a chunk error and sets the flag', async () => {
    const L = lazyWithRetry(() => Promise.reject(chunkErr()))
    render(<Suspense fallback="loading"><L /></Suspense>)
    await vi.waitFor(() => expect(reloadSpy).toHaveBeenCalledTimes(1))
    expect(sessionStorage.getItem(RELOAD_FLAG)).toBeTruthy()
    expect(isUpdateAnnounced()).toBe(false)
  })
  it('throws to the boundary when the reload was already tried', async () => {
    sessionStorage.setItem(RELOAD_FLAG, String(Date.now() - 3000))
    const L = lazyWithRetry(() => Promise.reject(chunkErr()))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<ErrorBoundary fallback={<div>boundary</div>}><Suspense fallback="loading"><L /></Suspense></ErrorBoundary>)
    await screen.findByText('boundary')
    expect(reloadSpy).not.toHaveBeenCalled()
    spy.mockRestore()
  })
  it('offline it does not reload into the browser\'s "no internet" page: the boundary says it, and the one reload is kept', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const L = lazyWithRetry(() => Promise.reject(chunkErr()))
    render(<ErrorBoundary fallback={<div>boundary</div>}><Suspense fallback="loading"><L /></Suspense></ErrorBoundary>)
    await screen.findByText('boundary')
    expect(reloadSpy).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(RELOAD_FLAG)).toBeNull()
    spy.mockRestore(); online.mockRestore()
  })
  it('one part that cannot be fetched never reloads the page for ever: another part that loads does not clear the mark', async () => {
    // (2026-12-28) measured before: 109 page loads in 40 seconds with one page's file answering 500, because the parts
    // that did load after each reload cleared the mark
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    for (let load = 0; load < 4; load += 1) {          // each pass is a page load of the same tab
      const Good = lazyWithRetry(() => Promise.resolve({ default: () => <p>good</p> }))
      const inHand = lazyWithRetry(() => Promise.resolve(null), { loaded: () => ({ default: () => <p>in hand</p> }) })
      const Bad = lazyWithRetry(() => Promise.reject(chunkErr()))
      const InHand = inHand
      render(<Suspense fallback="loading"><Good /><InHand /></Suspense>)
      await screen.findByText('good')
      render(<ErrorBoundary fallback={<div>boundary</div>}><Suspense fallback="loading"><Bad /></Suspense></ErrorBoundary>)
      if (load === 0) await vi.waitFor(() => expect(reloadSpy).toHaveBeenCalledTimes(1))
      else await screen.findByText('boundary')
      cleanup()
    }
    expect(reloadSpy).toHaveBeenCalledTimes(1)
    spy.mockRestore()
  })
  it('a later deploy still gets its own reload', async () => {
    sessionStorage.setItem(RELOAD_FLAG, String(Date.now() - RELOAD_AGAIN_MS - 1000))
    const L = lazyWithRetry(() => Promise.reject(chunkErr()))
    render(<Suspense fallback="loading"><L /></Suspense>)
    await vi.waitFor(() => expect(reloadSpy).toHaveBeenCalledTimes(1))
  })
  it('storage blocked: a page that is itself a reload does not reload again', async () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    const nav = vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type: 'reload' }])
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const L = lazyWithRetry(() => Promise.reject(chunkErr()))
    render(<ErrorBoundary fallback={<div>boundary</div>}><Suspense fallback="loading"><L /></Suspense></ErrorBoundary>)
    await screen.findByText('boundary')
    expect(reloadSpy).not.toHaveBeenCalled()
    get.mockRestore(); nav.mockRestore(); spy.mockRestore()
  })
})

describe('lazyWithRetry with a pop-out open', () => {
  it('resolves the UpdateRequiredNotice stub instead of throwing or reloading', async () => {
    const release = registerPopout()
    const L = lazyWithRetry(() => Promise.reject(chunkErr()))
    render(<Suspense fallback="loading"><L /></Suspense>)
    await screen.findByTestId('update-required-notice')
    expect(screen.getByText('Update required to open this')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy()
    expect(reloadSpy).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(RELOAD_FLAG)).toBeNull()
    expect(isUpdateAnnounced()).toBe(true)
    release()
  })
  it('also defers the CSS-preload form of a stale chunk', async () => {
    const release = registerPopout()
    const L = lazyWithRetry(() => Promise.reject(new Error('Unable to preload CSS for /assets/x.css')))
    render(<Suspense fallback="loading"><L /></Suspense>)
    await screen.findByTestId('update-required-notice')
    expect(reloadSpy).not.toHaveBeenCalled()
    release()
  })
  it('no pop-outs: the CSS form is not reloaded by lazyWithRetry (path untouched), it throws', async () => {
    const L = lazyWithRetry(() => Promise.reject(new Error('Unable to preload CSS for /assets/x.css')))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<ErrorBoundary fallback={<div>boundary</div>}><Suspense fallback="loading"><L /></Suspense></ErrorBoundary>)
    await screen.findByText('boundary')
    expect(reloadSpy).not.toHaveBeenCalled()
    spy.mockRestore()
  })
  it('a non-chunk error still propagates to the boundary', async () => {
    const release = registerPopout()
    const L = lazyWithRetry(() => Promise.reject(new Error('boom')))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<ErrorBoundary fallback={<div>boundary</div>}><Suspense fallback="loading"><L /></Suspense></ErrorBoundary>)
    await screen.findByText('boundary')
    spy.mockRestore()
    release()
  })
})

describe('a Terminal pop-out child never auto-reloads', () => {
  it('shows the stub and announces', async () => {
    window.location.pathname = '/terminal'
    window.location.search = '?popout=abc'
    const L = lazyWithRetry(() => Promise.reject(chunkErr()))
    render(<Suspense fallback="loading"><L /></Suspense>)
    await screen.findByTestId('update-required-notice')
    expect(reloadSpy).not.toHaveBeenCalled()
    expect(isUpdateAnnounced()).toBe(true)
  })
})

describe('lazyDeferrable', () => {
  it('pop-out open + stale chunk: stub and announce, no reload', async () => {
    const release = registerPopout()
    const L = lazyDeferrable(() => Promise.reject(chunkErr()))
    render(<Suspense fallback="loading"><L /></Suspense>)
    await screen.findByTestId('update-required-notice')
    expect(reloadSpy).not.toHaveBeenCalled()
    expect(isUpdateAnnounced()).toBe(true)
    release()
  })
  it('no pop-out: rethrows, never reloads, never announces', async () => {
    const L = lazyDeferrable(() => Promise.reject(chunkErr()))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<ErrorBoundary fallback={<div>boundary</div>}><Suspense fallback="loading"><L /></Suspense></ErrorBoundary>)
    await screen.findByText('boundary')
    expect(reloadSpy).not.toHaveBeenCalled()
    expect(isUpdateAnnounced()).toBe(false)
    spy.mockRestore()
  })
  it('pop-out open + a non-stale error: rethrows', async () => {
    const release = registerPopout()
    const L = lazyDeferrable(() => Promise.reject(new Error('boom')))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<ErrorBoundary fallback={<div>boundary</div>}><Suspense fallback="loading"><L /></Suspense></ErrorBoundary>)
    await screen.findByText('boundary')
    spy.mockRestore()
    release()
  })
  it('resolves a healthy import untouched', async () => {
    const L = lazyDeferrable(() => Promise.resolve({ default: () => <p>ok</p> }))
    render(<Suspense fallback="loading"><L /></Suspense>)
    await screen.findByText('ok')
  })
})

describe('lazyWithRetry `loaded`: a module already in hand renders without suspending', () => {
  const Mod = { default: () => <div data-testid="mod">mod</div> }
  it('renders in the first commit, never the fallback', () => {
    const importer = vi.fn(() => Promise.resolve(Mod))
    const L = lazyWithRetry(importer, { loaded: () => Mod })
    render(<Suspense fallback={<div data-testid="fb" />}><L /></Suspense>)
    expect(screen.queryByTestId('mod')).toBeTruthy()
    expect(screen.queryByTestId('fb')).toBeNull()
    expect(importer).not.toHaveBeenCalled()
  })
  it('falls back to the retrying import while nothing is loaded (stale-chunk reload intact)', async () => {
    const L = lazyWithRetry(() => Promise.reject(chunkErr()), { loaded: () => null })
    render(<Suspense fallback="loading"><L /></Suspense>)
    expect(screen.getByText('loading')).toBeTruthy()
    await vi.waitFor(() => expect(reloadSpy).toHaveBeenCalledTimes(1))
    expect(sessionStorage.getItem(RELOAD_FLAG)).toBeTruthy()
  })
})
