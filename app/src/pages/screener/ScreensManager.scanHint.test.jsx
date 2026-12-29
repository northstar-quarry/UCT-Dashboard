// `/screener?scan=<def_id>` THROUGH THE REAL MANAGER, UNDER A REAL ROUTER (review of #1566).
//
// The hint opens the member's own scan, and afterwards the ROUTER's location holds no `scan`:
// cleaning the address bar alone would leave the router to put it back on its next navigation.
import { SWRConfig } from 'swr'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('./hooks/useSavedScreens', () => ({
  default: () => ({ saved: [], starters: [], error: null, create: vi.fn(), update: vi.fn(), remove: vi.fn() }),
}))
const META = vi.hoisted(() => ({ meta: { filters: [] }, isLoading: false }))
vi.mock('./hooks/useScreenerMeta', () => ({ default: () => META, META_KEY: '/api/screener/meta' }))

const MINE = 'u_0123456789ab'
const NUMERIC = 'u_aaaaaaaaaaaa'
const row = (def_id, scannable, name) => ({
  def_id, version: 2, rev: 1, ast_hash: `sha256:${def_id}`, scannable,
  scan_refusal: scannable ? null : { gate: 'gate:yields', reason: 'it answers a number' },
  definition: { compute: { kind: 'ast', fn: `sha256:${def_id}`, ast: { type: 'op' }, source: 'close > open' }, meta: { name } },
})
const defsState = { rows: null, error: null, isLoading: false, refresh: vi.fn() }
vi.mock('../../hooks/useUserDefinitions', () => ({
  useUserDefinitions: () => defsState,
  deleteUserDefinition: vi.fn(async () => ({ ok: true })),
}))
vi.mock('../../components/chart/builder/BuilderSheet', () => ({ default: () => <div data-testid="builder-sheet-mock" /> }))
vi.mock('../../components/screener/ScanResults', () => ({ default: () => <div data-testid="scan-results-mock" /> }))

import ScreensManager from './ScreensManager'

function Probe() {
  const l = useLocation()
  return <output data-testid="router-search">{l.search}</output>
}
const mountAt = (entry, props = {}) => render(
  <MemoryRouter initialEntries={[entry]}>
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <ScreensManager currentSpec={{}} onApply={vi.fn()} onUseScan={vi.fn()} {...props} />
      <Probe />
    </SWRConfig>
  </MemoryRouter>,
)
const routerSearch = () => screen.getByTestId('router-search').textContent

beforeEach(() => {
  defsState.isLoading = false
  defsState.kept = false
  defsState.rows = [row(MINE, true, 'Breakout base'), row(NUMERIC, false, 'A number')]
  window.history.replaceState(null, '', `/screener?tab=scan&scan=${MINE}`)
})

describe('the scan hint, through the real manager', () => {
  it('opens the member’s own scan, and the ROUTER’s location no longer holds the hint', async () => {
    mountAt(`/screener?tab=scan&scan=${MINE}`)
    expect(await screen.findByTestId(`scan-detail-${MINE}`, {}, { timeout: 5000 })).toBeInTheDocument()
    await waitFor(() => expect(routerSearch()).toBe('?tab=scan'))
  })

  it('⛔ someone else’s id opens nothing, says nothing, and still leaves the address', async () => {
    window.history.replaceState(null, '', '/screener?scan=u_ffffffffffff')
    mountAt('/screener?scan=u_ffffffffffff')
    await waitFor(() => expect(routerSearch()).toBe(''))
    expect(screen.queryByRole('button', { name: 'New scan' })).toBeNull()        // the menu never opened
    expect(document.querySelector('[data-testid^="scan-detail-"]')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('the member’s own indicator that cannot scan: the menu opens on the list, with no detail', async () => {
    window.history.replaceState(null, '', `/screener?scan=${NUMERIC}`)
    mountAt(`/screener?scan=${NUMERIC}`)
    expect(await screen.findByRole('button', { name: 'New scan' }, { timeout: 5000 })).toBeInTheDocument()
    expect(document.querySelector('[data-testid^="scan-detail-"]')).toBeNull()
    await waitFor(() => expect(routerSearch()).toBe(''))
  })

  it('CONTROL: with no hint nothing opens and the address is left alone', async () => {
    window.history.replaceState(null, '', '/screener?tab=scan')
    mountAt('/screener?tab=scan')
    await waitFor(() => expect(routerSearch()).toBe('?tab=scan'))
    expect(screen.queryByRole('button', { name: 'New scan' })).toBeNull()
  })

  it('with no router around it, the address bar itself is cleaned', async () => {
    window.history.replaceState(null, '', `/screener?tab=scan&scan=${MINE}`)
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ScreensManager currentSpec={{}} onApply={vi.fn()} onUseScan={vi.fn()} />
      </SWRConfig>,
    )
    expect(await screen.findByTestId(`scan-detail-${MINE}`, {}, { timeout: 5000 })).toBeInTheDocument()
    expect(window.location.search).toBe('?tab=scan')
  })
})

// ⭐ (2026-12-29) "Run over a list" on an indicator that cannot be a nightly screen used to stop at the list of reasons.
// Where the Screener gives this menu the rule scan's door (`onScanWith`), the indicator is handed to it instead.
describe('an indicator that cannot be a nightly screen is handed to the rule scan', () => {
  it('the hint: the door is called with that indicator, the menu stays shut, and the address is cleaned', async () => {
    const onScanWith = vi.fn()
    window.history.replaceState(null, '', `/screener?scan=${NUMERIC}`)
    mountAt(`/screener?scan=${NUMERIC}`, { onScanWith })
    await waitFor(() => expect(onScanWith).toHaveBeenCalledWith(NUMERIC))
    expect(onScanWith).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'New scan' })).toBeNull()
    await waitFor(() => expect(routerSearch()).toBe(''))
  })

  it('⛔ CONTROL: a scannable one still opens its own detail and is never handed over', async () => {
    const onScanWith = vi.fn()
    mountAt(`/screener?tab=scan&scan=${MINE}`, { onScanWith })
    expect(await screen.findByTestId(`scan-detail-${MINE}`, {}, { timeout: 5000 })).toBeInTheDocument()
    expect(onScanWith).not.toHaveBeenCalled()
  })

  it('⛔ CONTROL: someone else’s id is handed nowhere', async () => {
    const onScanWith = vi.fn()
    window.history.replaceState(null, '', '/screener?scan=u_ffffffffffff')
    mountAt('/screener?scan=u_ffffffffffff', { onScanWith })
    await waitFor(() => expect(routerSearch()).toBe(''))
    expect(onScanWith).not.toHaveBeenCalled()
  })

  it('the list itself: each row has the door, named for its indicator; pressing it closes the menu and hands it over', async () => {
    const onScanWith = vi.fn()
    window.history.replaceState(null, '', '/screener')
    mountAt('/screener', { onScanWith })
    fireEvent.click(screen.getByRole('button', { name: 'Screener ▾' }))
    const door = await screen.findByRole('button', { name: 'Scan with a rule: A number' })
    expect(screen.getByTestId('screens-unscannable').textContent).toContain('Each of these still runs over a list')
    fireEvent.click(door)
    expect(onScanWith).toHaveBeenCalledWith(NUMERIC)
    expect(screen.queryByRole('button', { name: 'New scan' })).toBeNull()        // the menu closed
  })

  it('⛔ CONTROL: with no such door the list has no button and promises nothing', async () => {
    window.history.replaceState(null, '', '/screener')
    mountAt('/screener')
    fireEvent.click(screen.getByRole('button', { name: 'Screener ▾' }))
    const list = await screen.findByTestId('screens-unscannable')
    expect(screen.queryByTestId('unscannable-scan-with')).toBeNull()
    expect(list.textContent).not.toContain('Each of these still runs over a list')
    expect(list.textContent).toContain('A screen needs a yes/no answer')
  })
})

// ⛔ (2026-12-29) THE COLD LOAD. `rows` is an empty array until the first answer; the hint used to be read against it,
// open nothing, and be thrown away: the link worked only from a chart in the same visit, where the list was held.
describe('the hint waits for the member’s list', () => {
  const settle = () => new Promise((r) => setTimeout(r, 60))
  it('⭐ a cold load: nothing is read while the list is loading, and the hint is acted on when it answers', async () => {
    const onScanWith = vi.fn()
    defsState.rows = []
    defsState.isLoading = true
    window.history.replaceState(null, '', `/screener?scan=${NUMERIC}`)
    const view = mountAt(`/screener?scan=${NUMERIC}`, { onScanWith })
    await settle()
    expect(onScanWith).not.toHaveBeenCalled()
    expect(routerSearch()).toBe(`?scan=${NUMERIC}`)                                // still in the address: not read yet
    defsState.rows = [row(MINE, true, 'Breakout base'), row(NUMERIC, false, 'A number')]
    defsState.isLoading = false
    view.rerender(
      <MemoryRouter initialEntries={[`/screener?scan=${NUMERIC}`]}>
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <ScreensManager currentSpec={{}} onApply={vi.fn()} onUseScan={vi.fn()} onScanWith={onScanWith} />
          <Probe />
        </SWRConfig>
      </MemoryRouter>,
    )
    await waitFor(() => expect(onScanWith).toHaveBeenCalledWith(NUMERIC))
    await waitFor(() => expect(routerSearch()).toBe(''))
    defsState.isLoading = false
  })

  it('the browser’s kept list that does not hold it: waits for the store’s answer; one that does hold it acts at once', async () => {
    const onScanWith = vi.fn()
    defsState.rows = [row(MINE, true, 'Breakout base')]
    defsState.kept = true
    window.history.replaceState(null, '', `/screener?scan=${NUMERIC}`)
    const view = mountAt(`/screener?scan=${NUMERIC}`, { onScanWith })
    await settle()
    expect(onScanWith).not.toHaveBeenCalled()
    expect(routerSearch()).toBe(`?scan=${NUMERIC}`)
    defsState.rows = [row(MINE, true, 'Breakout base'), row(NUMERIC, false, 'A number')]
    defsState.kept = false
    view.rerender(
      <MemoryRouter initialEntries={[`/screener?scan=${NUMERIC}`]}>
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <ScreensManager currentSpec={{}} onApply={vi.fn()} onUseScan={vi.fn()} onScanWith={onScanWith} />
          <Probe />
        </SWRConfig>
      </MemoryRouter>,
    )
    await waitFor(() => expect(onScanWith).toHaveBeenCalledWith(NUMERIC))
    view.unmount()
    // a kept list that DOES hold it is enough to act on
    const again = vi.fn()
    defsState.kept = true
    window.history.replaceState(null, '', `/screener?scan=${NUMERIC}`)
    mountAt(`/screener?scan=${NUMERIC}`, { onScanWith: again })
    await waitFor(() => expect(again).toHaveBeenCalledWith(NUMERIC))
    defsState.kept = false
  })

  it('⛔ CONTROL: the store’s own answer without the id reads the hint off and opens nothing', async () => {
    const onScanWith = vi.fn()
    defsState.rows = [row(MINE, true, 'Breakout base')]
    defsState.kept = false
    window.history.replaceState(null, '', `/screener?scan=${NUMERIC}`)
    mountAt(`/screener?scan=${NUMERIC}`, { onScanWith })
    await waitFor(() => expect(routerSearch()).toBe(''))
    expect(onScanWith).not.toHaveBeenCalled()
  })
})

// ⭐ (2026-12-29) a SCANNABLE indicator's landing: its detail was a scroll below a screenful of preset scans, and the
// rule scan (a list the member chooses, a rule of their own) was not offered from it.
describe('a scannable indicator’s detail, opened by the hint', () => {
  it('is brought into view once, and offers the rule scan in a sentence', async () => {
    const scrolled = []
    const had = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function scrollIntoView(opts) { scrolled.push([this.getAttribute('data-scan-detail'), opts]) }
    try {
      const onScanWith = vi.fn()
      mountAt(`/screener?tab=scan&scan=${MINE}`, { onScanWith })
      const detail = await screen.findByTestId(`scan-detail-${MINE}`, {}, { timeout: 5000 })
      await waitFor(() => expect(scrolled).toEqual([[MINE, { block: 'center' }]]))
      expect(detail.textContent).toContain('runs it over a list you choose, with a rule of your own')
      fireEvent.click(screen.getByRole('button', { name: 'Scan with a rule: Breakout base' }))
      expect(onScanWith).toHaveBeenCalledWith(MINE)
      expect(screen.queryByRole('button', { name: 'New scan' })).toBeNull()      // the menu closed behind it
      expect(scrolled.length).toBe(1)
    } finally { Element.prototype.scrollIntoView = had }
  })

  it('⛔ CONTROL: a detail the member opens by hand is not scrolled, and with no rule door it promises none', async () => {
    const scrolled = []
    const had = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function scrollIntoView() { scrolled.push(this.getAttribute('data-scan-detail')) }
    try {
      window.history.replaceState(null, '', '/screener')
      mountAt('/screener')
      fireEvent.click(screen.getByRole('button', { name: 'Screener ▾' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Breakout base' }))
      const detail = await screen.findByTestId(`scan-detail-${MINE}`, {}, { timeout: 5000 })
      expect(scrolled).toEqual([])
      expect(screen.queryByTestId('scan-detail-scan-with')).toBeNull()
      expect(detail.textContent).not.toContain('with a rule of your own')
    } finally { Element.prototype.scrollIntoView = had }
  })
})

