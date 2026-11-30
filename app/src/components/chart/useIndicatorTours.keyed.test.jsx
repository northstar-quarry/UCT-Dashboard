// (2026-11-29) useIndicatorTours runs inside every StockChart: it must be a KEYED preference reader. Unkeyed, the
// /charts group-symbol save (charts_workspace_groups, 400 ms after an arrow scan stops) re-rendered every chart body:
// 33-77 ms save tasks in the cloud rig's profiles (run 46289712005), StockChartBody 9.4 ms of each.
//   T1 (red first) a write of another key renders no tours reader (control: an unkeyed reader renders)
//   T2 a write of the tours key reaches the reader
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import usePreferences from '../../hooks/usePreferences'
import useIndicatorTours, { INDICATOR_TOURS_PREF } from './useIndicatorTours'

let server
beforeEach(() => {
  server = { charts_workspace_groups: '{"gold":"AAA"}', [INDICATOR_TOURS_PREF]: '{}' }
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

const renders = { tours: 0, plain: 0 }
let tours = null
let writer = null
function Tours() { tours = useIndicatorTours(true); renders.tours++; return null }
function Plain() { usePreferences(); renders.plain++; return null }
function Writer() { writer = usePreferences(true, { keys: ['charts_workspace_groups'] }); return null }
const mount = () => {
  renders.tours = 0; renders.plain = 0
  const map = new Map()
  return render(<SWRConfig value={{ provider: () => map }}><Tours /><Plain /><Writer /></SWRConfig>)
}

describe('useIndicatorTours is a keyed reader', () => {
  it('T1 (red first) the group-symbol save renders no tours reader', async () => {
    mount()
    await waitFor(() => expect(tours.loading).toBe(false))
    const t0 = renders.tours, p0 = renders.plain
    await act(async () => { await writer.setPref('charts_workspace_groups', '{"gold":"BBB"}') })
    expect(renders.plain, 'NON-VACUITY: the unkeyed reader saw the write').toBeGreaterThan(p0)
    expect(renders.tours - t0, 'the tours reader rendered for the group save').toBe(0)
  })

  it('T2 a write of the tours key reaches it', async () => {
    mount()
    await waitFor(() => expect(tours.loading).toBe(false))
    expect(tours.seen('ma')).toBe(false)
    await act(async () => { await writer.setPref(INDICATOR_TOURS_PREF, JSON.stringify({ ma: '2026-11-29T00:00:00Z' })) })
    await waitFor(() => expect(tours.seen('ma')).toBe(true))
  })
})
