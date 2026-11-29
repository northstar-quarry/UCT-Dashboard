// (2026-11-28, profile 46213931264) THE KEYED READER: `usePreferences(enabled, { keys })` re-renders only for its keys.
//   KP1 (red first) a write of an unrelated key renders no keyed reader; an unkeyed reader still renders
//   KP2 a write of a reader's own key, from ANOTHER component, renders every keyed reader with the new value
//   KP3 a revalidation answered by the server (the boot read, from the unkeyed hook) reaches keyed readers
//   KP4 a page with keyed readers only still loads the preferences, once
//   KP5 a keyed reader's `prefs` holds the defaults and its keys only, the same object while they hold
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act, waitFor } from '@testing-library/react'
import { SWRConfig, useSWRConfig } from 'swr'
import usePreferences from './usePreferences'

let server
const GETS = () => global.fetch.mock.calls.filter(([, init]) => !init || !init.method || init.method === 'GET').length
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

const renders = { keyed: 0, keyed2: 0, plain: 0 }
const seen = {}
let writer = null
let plainApi = null
function KeyedReader({ id = 'keyed' }) {
  const { prefs } = usePreferences(true, { keys: ['chart_settings', 'theme'] })
  renders[id]++
  seen[id] = prefs
  return null
}
let swrMutate = null
function PlainReader() {
  swrMutate = useSWRConfig().mutate
  const api = usePreferences()
  renders.plain++
  plainApi = api
  return null
}
function Writer() {
  writer = usePreferences(true, { keys: ['notebook_tours'] })
  return null
}
function mountAll({ plain = true } = {}) {
  for (const k of Object.keys(renders)) renders[k] = 0
  const map = new Map()
  return render(
    <SWRConfig value={{ provider: () => map }}>
      <KeyedReader id="keyed" />
      <KeyedReader id="keyed2" />
      {plain ? <PlainReader /> : null}
      <Writer />
    </SWRConfig>,
  )
}

describe('usePreferences keyed readers', () => {
  it('KP1 (red first) a write of an unrelated key renders no keyed reader', async () => {
    mountAll()
    await waitFor(() => expect(seen.keyed?.theme).toBe('oled'))
    const k0 = renders.keyed, k20 = renders.keyed2, p0 = renders.plain
    await act(async () => { await writer.setPref('notebook_tours', '{"a":1}') })
    expect(renders.plain, 'NON-VACUITY: the unkeyed reader saw the write').toBeGreaterThan(p0)
    expect(renders.keyed - k0, 'a keyed reader rendered for a key it does not read').toBe(0)
    expect(renders.keyed2 - k20).toBe(0)
  })

  it('KP2 a reader’s own key written by another component renders every keyed reader with the new value', async () => {
    mountAll()
    await waitFor(() => expect(seen.keyed?.chart_settings).toBe('{"v":1}'))
    await act(async () => { await plainApi.setPref('chart_settings', '{"v":2}') })
    expect(seen.keyed.chart_settings, 'a keyed reader kept stale settings').toBe('{"v":2}')
    expect(seen.keyed2.chart_settings).toBe('{"v":2}')
  })

  it('KP3 a revalidation the server answers with new values reaches keyed readers (whichever hook mounted first)', async () => {
    mountAll()
    await waitFor(() => expect(seen.keyed?.theme).toBe('oled'))
    server.theme = 'graphite'
    server.notebook_tours = '{"server":1}'
    // the boot read's path: a revalidation of the preferences key (SWR runs it through the FIRST mounted hook: a keyed one)
    await act(async () => { await swrMutate('/api/auth/preferences') })
    await waitFor(() => expect(seen.keyed.theme, 'a keyed reader missed the server’s new value').toBe('graphite'))
    expect(plainApi.prefs.notebook_tours, 'the revalidation kept a stale cache for the other keys').toBe('{"server":1}')
  })

  it('KP4 keyed readers alone still load the preferences, once', async () => {
    mountAll({ plain: false })
    await waitFor(() => expect(seen.keyed?.chart_settings).toBe('{"v":1}'))
    expect(GETS(), 'keyed readers read the preferences more than once').toBe(1)
  })

  it('KP5 a keyed reader holds the defaults and its keys only, the same object while they hold', async () => {
    mountAll()
    await waitFor(() => expect(seen.keyed?.theme).toBe('oled'))
    expect(seen.keyed.notebook_tours, 'a keyed reader holds a key it did not ask for').toBeUndefined()
    const before = seen.keyed
    await act(async () => { await plainApi.setPref('notebook_tours', '{"b":1}') })
    await act(async () => { await plainApi.setPref('chart_settings', '{"v":1}') })   // the same value
    expect(seen.keyed, 'the keyed prefs object changed while its keys held').toBe(before)
  })
})
