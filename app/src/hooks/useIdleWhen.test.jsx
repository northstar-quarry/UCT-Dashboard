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
      'Breadth no longer hands the scan window\'s head start to useIdleWhen(sheetIn, …)').toBe(true)
  })
  it('…and nothing fetches it on a bare idle callback any more', () => {
    expect(/idle\(\s*preloadDrillModal\s*\)/.test(src), 'a bare idle(preloadDrillModal) is back').toBe(false)
    // the probe can see one when there is one
    expect(/idle\(\s*preloadDrillModal\s*\)/.test(strip('const id = idle(preloadDrillModal)'))).toBe(true)
  })
})
