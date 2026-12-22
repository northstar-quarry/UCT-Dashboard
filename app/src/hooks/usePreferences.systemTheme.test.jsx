// The System app theme reaches every preferences reader already resolved, and live (top-tier audit #12).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { SWR_CONFIG } from '../App'
import usePreferences from './usePreferences'

let server
let light = false
const listeners = new Set()
const realMatchMedia = window.matchMedia
beforeEach(() => {
  light = false
  listeners.clear()
  window.matchMedia = (q) => ({
    get matches() { return q.includes('prefers-color-scheme: light') ? light : false },
    media: q, addEventListener: (_t, f) => listeners.add(f), removeEventListener: (_t, f) => listeners.delete(f),
    addListener: () => {}, removeListener: () => {},
  })
  server = { theme: 'auto' }
  global.fetch = vi.fn(async (url, init) => {
    if (init && init.method === 'POST') {
      const body = JSON.parse(init.body || '{}')
      if (body.key) server[body.key] = body.value
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({ ok: true }) }
    }
    return { ok: true, status: 200, headers: new Headers(), json: async () => ({ ...server }) }
  })
})
afterEach(() => { window.matchMedia = realMatchMedia; vi.restoreAllMocks(); delete global.fetch })

describe('usePreferences + System theme', () => {
  it('a member on System reads theme resolved (keyed and unkeyed), live with the device; the choice stays auto', async () => {
    let keyed = null
    let plain = null
    function Keyed() { keyed = usePreferences(true, { keys: ['theme'] }).prefs; return null }
    function Plain() { plain = usePreferences().prefs; return null }
    render(<SWRConfig value={{ ...SWR_CONFIG, provider: () => new Map() }}><Keyed /><Plain /></SWRConfig>)
    await waitFor(() => expect(keyed?.theme_choice).toBe('auto'))
    expect(keyed.theme).toBe('oled')
    expect(plain.theme).toBe('oled')
    act(() => { light = true; for (const f of [...listeners]) f() })
    expect(keyed.theme).toBe('light')
    expect(plain.theme).toBe('light')
    expect(plain.theme_choice).toBe('auto')
  })

  it("CONTROL: a member on Light (or the retired 'system') is untouched and nothing listens to the device", async () => {
    server = { theme: 'system' }
    let p = null
    function Plain() { p = usePreferences().prefs; return null }
    render(<SWRConfig value={{ ...SWR_CONFIG, provider: () => new Map() }}><Plain /></SWRConfig>)
    await waitFor(() => expect(p?.theme).toBe('system'))
    expect(p.theme_choice).toBeUndefined()
    expect(listeners.size).toBe(0)
  })
})
