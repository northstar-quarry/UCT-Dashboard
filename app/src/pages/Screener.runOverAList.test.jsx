// app/src/pages/Screener.runOverAList.test.jsx
//
// "RUN OVER A LIST" LANDS ON SOMETHING THAT RUNS (2026-12-29). THE WIRE, THROUGH THE PAGE.
//
// A chart hands the Screener an indicator: `/screener?scan=<def_id>`. For one that answers a NUMBER (most of what a
// member builds) the Screener opened its menu on "N saved formulas cannot be a screen yet" and stopped there, with the
// door that does run it over a list ("Scan with my indicator": a rule on one of its outputs) one button away.
//
// The parts each have their own tests (`ScreensManager.scanHint.test.jsx`, `IndicatorScanPanel.test.jsx`). Those stay
// green with the wire between them cut, so THIS file renders the page `App.jsx` mounts at `/screener` and asserts what
// only the wiring in `ScannerShell` can produce: the panel, open, on the indicator the address named.
//
// Mocked: the network, the shell's own data hooks and the chart shell, as `Screener.scanmount.test.jsx` does and for
// its reasons. Nothing on the path under test is mocked.
import { SWRConfig } from 'swr'
import { render, screen, cleanup, waitFor, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { preloadLazyChunks } from '../testing/lazyChunks'
import { AuthProvider } from '../context/AuthContext'
import { VoiceProvider } from '../context/VoiceContext'
import { clearUserDefinitions } from '../components/chart/engine/nativeRegistry'

const { META, SCAN } = vi.hoisted(() => ({
  META: { meta: { categories: [], filters: [], views: [{ key: 'overview', label: 'Overview', columns: ['ticker'] }] } },
  SCAN: { result: { total: 0, page: 1, view: 'overview', view_columns: ['ticker'], rows: [], snapshot_date: '2026-08-08' }, isLoading: false },
}))
vi.mock('./screener/hooks/useScreenerMeta', () => ({ default: () => META }))
vi.mock('./screener/hooks/useScreenerScan', () => ({ default: () => SCAN }))
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../components/chart/pane/ChartPane', () => ({
  default: ({ sym, tf }) => <div data-testid={`pane-inner-${sym}-${tf}`}>pane</div>,
}))

const Screener = (await import('./Screener')).default
preloadLazyChunks('scannerShell')

const NUMERIC = 'u_aaaaaaaaaaaa'
const OTHER = 'u_bbbbbbbbbbbb'
const row = (def_id, name) => ({
  def_id, version: 1, rev: 1, ast_hash: `sha256:${def_id}`, scannable: false,
  scan_refusal: { gate: 'gate:yields', detail: 'this tree returns a number, not a 0/1 column.' },
  definition: { compute: { kind: 'ast', fn: `sha256:${def_id}`, ast: { type: 'op' }, source: 'close - sma(close, 50)' },
    meta: { name }, inputs: [], plots: [{ key: 'value', label: name }] },
})
const CATALOG = { columns: [
  { key: `ind:${NUMERIC}.value`, label: 'Gap from average', def_id: NUMERIC, indicator: 'Gap from average', output: null },
  { key: `ind:${OTHER}.value`, label: 'Second one', def_id: OTHER, indicator: 'Second one', output: null },
] }
const json = (body) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) })
const WAIT = { timeout: 10000 }

beforeEach(() => {
  clearUserDefinitions()
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    if (u.startsWith('/api/auth/me')) return json({ user: { id: 7, email: 'member@uct.test', role: 'user' }, plan: 'premium' })
    if (u.startsWith('/api/user-definitions/columns/catalog')) return json(CATALOG)
    if (u.startsWith('/api/user-definitions/scans')) return json({ scans: [] })
    if (u.startsWith('/api/user-definitions')) return json({ definitions: [row(NUMERIC, 'Gap from average'), row(OTHER, 'Second one')] })
    return json({})
  }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  clearUserDefinitions()
  window.history.replaceState(null, '', '/')
})

function renderAt(entry) {
  window.history.replaceState(null, '', entry)
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <AuthProvider>
        <VoiceProvider>
          <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <Screener />
          </SWRConfig>
        </VoiceProvider>
      </AuthProvider>
    </MemoryRouter>,
  )
}
const panel = () => screen.findByRole('dialog', { name: 'Scan with my indicator' }, WAIT)

describe('"Run over a list" lands on the rule scan, on the indicator the chart named', () => {
  it('⭐ the address names a number-valued indicator: the panel is open on it, with one empty rule to fill in', async () => {
    renderAt(`/screener?scan=${NUMERIC}`)
    const dlg = await panel()
    await waitFor(() => expect(within(dlg).getByTestId('scan-indicator-select').value).toBe(NUMERIC), WAIT)
    expect(within(dlg).getByLabelText('Condition 1 value').value).toBe('')
    // and not the dead end it used to open: the menu with its list of reasons
    expect(screen.queryByTestId('screens-unscannable')).toBeNull()
  }, 30000)

  it('from the menu\'s own list: the row\'s door opens the panel on THAT row\'s indicator', async () => {
    renderAt('/screener')
    fireEvent.click(await screen.findByRole('button', { name: 'Screener ▾' }, WAIT))
    fireEvent.click(await screen.findByRole('button', { name: 'Scan with a rule: Second one' }, WAIT))
    const dlg = await panel()
    await waitFor(() => expect(within(dlg).getByTestId('scan-indicator-select').value).toBe(OTHER), WAIT)
    expect(screen.queryByTestId('screens-unscannable')).toBeNull()               // the menu closed behind it
  }, 30000)

  it('⛔ CONTROL: the toolbar\'s own button opens the panel on NO indicator, also after a hand-over', async () => {
    renderAt(`/screener?scan=${NUMERIC}`)
    const dlg = await panel()
    await waitFor(() => expect(within(dlg).getByTestId('scan-indicator-select').value).toBe(NUMERIC), WAIT)
    fireEvent.click(within(dlg).getByRole('button', { name: /close/i }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Scan with my indicator' })).toBeNull(), WAIT)
    fireEvent.click(screen.getByTestId('indicator-scan-button'))
    const again = await panel()
    await waitFor(() => expect(within(again).getByTestId('scan-indicator-select')).toBeTruthy(), WAIT)
    expect(within(again).getByTestId('scan-indicator-select').value).toBe('')
  }, 30000)

  it('⛔ CONTROL: with no hint the panel is not open', async () => {
    renderAt('/screener')
    await screen.findByTestId('indicator-scan-button', {}, WAIT)
    expect(screen.queryByRole('dialog', { name: 'Scan with my indicator' })).toBeNull()
  }, 30000)
})
