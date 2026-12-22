// One tab of the desktop app is the alert "voice" (a Web Lock held for the page's life); the next tab takes over when
// it goes. Off unless enabled, and nothing without Web Locks.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import useAlertVoice, { ALERT_VOICE_LOCK } from './useAlertVoice'

// a minimal lock manager: one holder per name, a FIFO queue, abort removes a waiter
function fakeLocks() {
  const queue = []
  let held = null
  const grant = () => {
    if (held || !queue.length) return
    held = queue.shift()
    Promise.resolve(held.cb()).finally(() => { held = null; grant() })
  }
  return {
    request: vi.fn((name, opts, cb) => new Promise((resolve, reject) => {
      const w = { name, cb: async () => { const r = await cb(); resolve(r); return r } }
      opts.signal?.addEventListener('abort', () => {
        const i = queue.indexOf(w)
        if (i >= 0) { queue.splice(i, 1); reject(new Error('AbortError')) }
      })
      queue.push(w)
      grant()
    })),
  }
}

const realLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
afterEach(() => { if (realLocks) Object.defineProperty(navigator, 'locks', realLocks); else delete navigator.locks })
const install = (l) => Object.defineProperty(navigator, 'locks', { value: l, configurable: true })

describe('useAlertVoice', () => {
  it('off unless enabled', () => {
    const locks = fakeLocks()
    install(locks)
    const { result } = renderHook(() => useAlertVoice(false))
    expect(result.current).toBe(false)
    expect(locks.request).not.toHaveBeenCalled()
  })

  it('one tab is the voice; the next takes over when it goes', async () => {
    const locks = fakeLocks()
    install(locks)
    const a = renderHook(() => useAlertVoice(true))
    const b = renderHook(() => useAlertVoice(true))
    await waitFor(() => expect(a.result.current).toBe(true))
    expect(b.result.current).toBe(false)
    expect(locks.request.mock.calls[0][0]).toBe(ALERT_VOICE_LOCK)
    act(() => a.unmount())
    await waitFor(() => expect(b.result.current).toBe(true))
  })

  it('no Web Locks: never the voice, never throws', () => {
    install(undefined)
    const { result } = renderHook(() => useAlertVoice(true))
    expect(result.current).toBe(false)
  })
})
