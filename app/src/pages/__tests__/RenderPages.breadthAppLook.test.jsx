// ?look=app (owner 2026-12-18): "the Breadth screenshot exactly like I had in the most
// recent Sunday Scans, but a rendered image". The newsletter table is the APP's
// Monitor sheet: the member's column order via ?cols=, the app's formatting and
// shading helpers, no title/footer bars. CONTROL: no look param = unchanged page.
import { render, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import BreadthRender, { appLookColumns } from '../BreadthRender'
import { monitorCellText } from '../Breadth'
import { DEFAULT_COLUMNS } from '../breadth/defaultColumns'

const ROWS = [
  { date: '2026-12-18', up_4pct_today: 267, down_4pct_today: 92, vix: 17.16, naaim: 47.13, sp500_close: 7301.33 },
  { date: '2026-12-17', up_4pct_today: 626, down_4pct_today: 27, vix: 20.05, naaim: 47.13, sp500_close: 7196.6 },
]
beforeEach(() => {
  window.__panelReady = undefined
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ rows: ROWS }) })))
})
afterEach(() => vi.unstubAllGlobals())

const at = (qs) => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <MemoryRouter initialEntries={[`/x?${qs}`]}><BreadthRender /></MemoryRouter>
  </SWRConfig>)
const ready = async (c) => waitFor(() => expect(c.querySelector('#panel-export tbody tr')).toBeTruthy())
const heads = (c) => [...c.querySelectorAll('#panel-export thead th')].map((th) => th.textContent.trim())

describe('appLookColumns', () => {
  it('keeps the asked order and drops unknown keys', () => {
    expect(appLookColumns('vix,nope,up_4pct_today,naaim').map((c) => c.key)).toEqual(['vix', 'up_4pct_today', 'naaim'])
  })
  it('no cols (or none known) = the app default set, simple columns only', () => {
    const want = appLookColumns('').map((c) => c.key)
    expect(want.length).toBeGreaterThan(5)
    expect(want.every((k) => DEFAULT_COLUMNS.includes(k))).toBe(true)
    expect(appLookColumns('nope,also_nope').map((c) => c.key)).toEqual(want)
  })
})

describe('look=app render', () => {
  it('renders the asked columns in order, app labels, no title or footer bar', async () => {
    const { container } = at('days=20&look=app&cols=up_4pct_today,down_4pct_today,vix,naaim')
    await ready(container)
    expect(heads(container)).toEqual(['Date', 'Up 4%+', 'Dn 4%+', 'VIX', 'NAAIM'])
    expect(container.textContent).not.toMatch(/BREADTH MONITOR|uctintelligence\.com/)
    const first = container.querySelectorAll('tbody tr')[0].querySelectorAll('td')
    expect(first[0].textContent).toBe('2026-12-18')
    expect(first[3].textContent).toBe(monitorCellText({ key: 'vix', fmt: (v) => v.toFixed(2) }, ROWS[0]))
  })
  it('carries the charts\' 40px header: name, sessions, latest date, centred brand', async () => {
    const { container } = at('days=20&look=app&cols=vix')
    await ready(container)
    const head = container.querySelector('[data-testid="applook-head"]')
    expect(head).not.toBeNull()
    expect(container.querySelector('#panel-export').firstElementChild).toBe(head)
    expect(head.textContent).toContain('Breadth Monitor')
    expect(head.textContent).toContain(`${ROWS.length} sessions`)
    expect(head.textContent).toContain('thru 2026-12-18')
    expect(head.textContent).toContain('UCT INTELLIGENCE')
    expect(head.style.height).toBe('40px')
  })
  it('CONTROL: without look=app the page keeps its own title bar', async () => {
    const { container } = at('days=10')
    await ready(container)
    expect(container.textContent).toMatch(/BREADTH MONITOR/)
  })
})
