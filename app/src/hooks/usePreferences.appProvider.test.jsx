// (review of #3184) THE KEYED PATH RUNS UNDER THE APP'S REAL SWR PROVIDER. A keyed preferences reader falls back to an
// unkeyed one when SWR's cache cannot be read directly (usePreferences.js `usable`), and the fallback is silent by design.
// So a change to App.jsx's SWR_CONFIG (a `provider`, a cache SWR has not set up) could switch every chart back to
// re-rendering on every preferences write, with every other rail still green. This one renders keyed readers under the
// real SWR_CONFIG and proves the keyed path is the one taken: an unrelated write renders no keyed reader.
//   AP1 (red first: fails when the fallback is taken) under App's SWR_CONFIG, a keyed reader is not rendered by an
//       unrelated write, and is by its own key
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { SWR_CONFIG } from '../App'
import usePreferences from './usePreferences'

let server
beforeEach(() => {
  server = { chart_settings: '{"v":1}', theme: 'oled', notebook_tours: '{}' }
  global.fetch = vi.fn(async (url, init) => {
    if (init && init.method === 'POST') {
      const body = JSON.parse(init.body || '{}')
      if (body.key) server[body.key] = body.value
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({ ok: true }) }
    }
    return { ok: true, status: 200, headers: new Headers(), json: async () => ({ ...server }) }
  })
})
afterEach(() => { vi.restoreAllMocks(); delete global.fetch })

describe('keyed preference readers under App.jsx SWR_CONFIG', () => {
  it('AP1 (red first) the keyed path is taken: an unrelated write renders no keyed reader; its own key does', async () => {
    let renders = 0
    let seen = null
    let plain = null
    function Keyed() { seen = usePreferences(true, { keys: ['chart_settings'] }).prefs; renders++; return null }
    function Plain() { plain = usePreferences(); return null }
    render(<SWRConfig value={SWR_CONFIG}><Keyed /><Plain /></SWRConfig>)
    await waitFor(() => expect(seen?.chart_settings).toBe('{"v":1}'))
    const r0 = renders
    await act(async () => { await plain.setPref('notebook_tours', '{"a":1}') })
    expect(renders - r0, 'under the app’s provider the keyed reader fell back to unkeyed (it rendered for another key)').toBe(0)
    await act(async () => { await plain.setPref('chart_settings', '{"v":2}') })
    expect(seen.chart_settings).toBe('{"v":2}')
  })
})
