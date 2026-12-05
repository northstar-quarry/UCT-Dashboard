// ?skin=signature switches the newsletter render pages (/r/breadth, /r/internals) to the
// UCT Signature restyle; absent = the page exactly as before (Discord /breadth etc.).
import { render, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import BreadthRender from '../BreadthRender'
import InternalsRender from '../InternalsRender'

const ROWS = [
  { date: '2026-12-03', up_4pct_today: 310, down_4pct_today: null, ratio_5day: 1.2 },
  { date: '2026-12-02', up_4pct_today: 120, down_4pct_today: 400, ratio_5day: 0.7 },
]
beforeEach(() => {
  window.__panelReady = undefined
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    const body = u.startsWith('/api/r/breadth-monitor') ? { rows: ROWS }
      : u.startsWith('/api/r/breadth') ? { exposure: { score: 50 }, ma_data: {} } : {}
    return Promise.resolve({ ok: true, json: () => Promise.resolve(body) })
  }))
})
afterEach(() => vi.unstubAllGlobals())

const at = (Cmp, qs) => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <MemoryRouter initialEntries={[`/x?${qs}`]}><Cmp /></MemoryRouter>
  </SWRConfig>)

describe('BreadthRender skin', () => {
  it('skin=signature -> signature root, sentence-case title, en dash for a blank, newest row marked', async () => {
    const { container } = at(BreadthRender, 'part=1&skin=signature')
    await waitFor(() => expect(container.querySelector('#panel-export')).toBeTruthy())
    const root = container.querySelector('#panel-export')
    expect(root.classList.contains('uts-skin')).toBe(true)
    expect(container.querySelector('.uts-title').textContent).toMatch(/^Primary breadth/)
    expect(container.textContent).not.toMatch(/PRIMARY BREADTH/)
    expect(container.querySelectorAll('tbody tr.uts-newest')).toHaveLength(1)
    expect(container.querySelector('td.uts-blank').textContent).toBe('–')
  })
  it('absent -> unchanged: no signature class, old uppercase title', async () => {
    const { container } = at(BreadthRender, 'part=1')
    await waitFor(() => expect(container.querySelector('#panel-export')).toBeTruthy())
    expect(container.querySelector('.uts-skin')).toBeNull()
    expect(container.textContent).toMatch(/BREADTH — PRIMARY BREADTH/)
  })
  it('signature skin still sets the ready flag', async () => {
    at(BreadthRender, 'skin=signature')
    await waitFor(() => expect(window.__panelReady).toBe(true), { timeout: 3000 })
  })
})

describe('InternalsRender skin', () => {
  it('skin=signature -> signature class on the panel', async () => {
    const { container } = at(InternalsRender, 'variant=exposure&skin=signature')
    await waitFor(() => expect(container.querySelector('#panel-export')).toBeTruthy())
    expect(container.querySelector('#panel-export').classList.contains('uts-skin')).toBe(true)
    expect(container.textContent).toMatch(/Market internals · UCT Exposure/)
    expect(container.textContent).not.toMatch(/UCT INTELLIGENCE/)
  })
  it('absent -> unchanged', async () => {
    const { container } = at(InternalsRender, 'variant=exposure')
    await waitFor(() => expect(container.querySelector('#panel-export')).toBeTruthy())
    expect(container.querySelector('.uts-skin')).toBeNull()
    expect(container.textContent).toMatch(/MARKET INTERNALS — UCT EXPOSURE/)
  })
})
