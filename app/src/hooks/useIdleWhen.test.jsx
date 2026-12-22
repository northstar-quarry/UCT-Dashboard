// (2026-12-21, phone speed pass) A head start waits for the page's own content, then for an idle moment.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import useIdleWhen from './useIdleWhen'

const HERE = path.dirname(fileURLToPath(import.meta.url))
let queued
beforeEach(() => {
  queued = new Map()
  let n = 0
  window.requestIdleCallback = (cb) => { queued.set(++n, cb); return n }
  window.cancelIdleCallback = (id) => { queued.delete(id) }
})
afterEach(() => { delete window.requestIdleCallback; delete window.cancelIdleCallback; vi.useRealTimers() })
const runIdle = () => { for (const [id, cb] of [...queued]) { queued.delete(id); cb() } }

describe('useIdleWhen', () => {
  it('asks for nothing while the page is not ready, however idle the browser is', () => {
    const fn = vi.fn()
    renderHook(({ ready }) => useIdleWhen(ready, fn), { initialProps: { ready: false } })
    expect(queued.size, 'an idle callback was queued before the page was ready').toBe(0)
    runIdle()
    expect(fn).not.toHaveBeenCalled()
  })

  it('once ready, runs at the next idle moment, once', () => {
    const fn = vi.fn()
    const h = renderHook(({ ready }) => useIdleWhen(ready, fn), { initialProps: { ready: false } })
    h.rerender({ ready: true })
    expect(fn, 'it ran before the browser was idle').not.toHaveBeenCalled()
    expect(queued.size).toBe(1)
    runIdle()
    expect(fn).toHaveBeenCalledTimes(1)
    h.rerender({ ready: true })
    runIdle()
    expect(fn, 'a re-render ran it again').toHaveBeenCalledTimes(1)
  })

  it('a page that goes away first cancels it', () => {
    const fn = vi.fn()
    const h = renderHook(() => useIdleWhen(true, fn))
    expect(queued.size).toBe(1)
    h.unmount()
    expect(queued.size, 'the idle callback outlived the page').toBe(0)
    runIdle()
    expect(fn).not.toHaveBeenCalled()
  })

  it('afterMs: nothing is even queued until that long after ready, and leaving in the wait cancels it', () => {
    vi.useFakeTimers()
    const fn = vi.fn()
    const h = renderHook(({ ready }) => useIdleWhen(ready, fn, { afterMs: 4000 }), { initialProps: { ready: false } })
    vi.advanceTimersByTime(10000)
    expect(queued.size, 'the wait started before the page was ready').toBe(0)
    h.rerender({ ready: true })
    vi.advanceTimersByTime(3900)
    expect(queued.size, 'an idle callback was queued inside the wait').toBe(0)
    vi.advanceTimersByTime(200)
    expect(queued.size).toBe(1)
    runIdle()
    expect(fn).toHaveBeenCalledTimes(1)
    // a second page, left during the wait: nothing is ever queued
    const fn2 = vi.fn()
    const h2 = renderHook(() => useIdleWhen(true, fn2, { afterMs: 4000 }))
    vi.advanceTimersByTime(1000)
    h2.unmount()
    vi.advanceTimersByTime(10000)
    expect(queued.size).toBe(0)
    expect(fn2).not.toHaveBeenCalled()
  })

  it('with no idle callback in the browser, a 2.5 s timer stands in', () => {
    delete window.requestIdleCallback; delete window.cancelIdleCallback
    vi.useFakeTimers()
    const fn = vi.fn()
    renderHook(() => useIdleWhen(true, fn))
    vi.advanceTimersByTime(2400)
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(200)
    expect(fn).toHaveBeenCalledTimes(1)
  })
})

// ⛔ THE CALL SITE THIS WAS WRITTEN FOR. Breadth fetched its scan window's code (the charts workspace, about 2.5 MB
// compressed) on a bare idle callback at mount: on a phone that is while the page's own rows are still loading.
describe('Breadth waits for its own sheet before fetching the scan window', () => {
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const src = strip(fs.readFileSync(path.join(HERE, '..', 'pages', 'Breadth.jsx'), 'utf8'))
  it('the head start is gated on the sheet being in', () => {
    expect(/const sheetIn = data !== undefined/.test(src), 'sheetIn is no longer "the history has answered"').toBe(true)
    expect(/useIdleWhen\(\s*sheetIn\s*,\s*preloadDrillModal\s*\)/.test(src),
      'Breadth no longer hands the head start to useIdleWhen(sheetIn, preloadDrillModal)').toBe(true)
  })
  // ⚰️ (2026-12-22) A phone-only wait (`{ afterMs: isPhone ? 4000 : 0 }`, #5865) was tried for one deploy and taken back:
  // measured on that build, the page was interactive 1.5 s sooner but the scan window opened 1.3 to 2.1 s later on the
  // first cell tap. A wait put back here has to bring its own first-tap measurement.
  it('⛔ no layout waits longer than the sheet (the phone-only wait cost the first cell tap)', () => {
    expect(/useIdleWhen\(\s*sheetIn\s*,\s*preloadDrillModal\s*,/.test(src), 'the head start has a wait again: measure the first cell tap first').toBe(false)
    expect(/PHONE_HEAD_START_WAIT_MS/.test(src)).toBe(false)
    // the probe can see one when there is one
    expect(/useIdleWhen\(\s*sheetIn\s*,\s*preloadDrillModal\s*,/.test(strip('useIdleWhen(sheetIn, preloadDrillModal, { afterMs: isPhone ? 4000 : 0 })'))).toBe(true)
  })
  it('…and nothing fetches it on a bare idle callback any more', () => {
    expect(/idle\(\s*preloadDrillModal\s*\)/.test(src), 'a bare idle(preloadDrillModal) is back').toBe(false)
    // the probe can see one when there is one
    expect(/idle\(\s*preloadDrillModal\s*\)/.test(strip('const id = idle(preloadDrillModal)'))).toBe(true)
  })
})
