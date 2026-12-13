import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { SWRConfig } from 'swr'

vi.mock('../../../hooks/useUserDefinitions', () => ({
  useUserDefinitions: () => ({ rows: [{ def_id: 'u_aaaaaaaaaaaa', definition: {
    inputs: [{ key: 'length', label: 'Length', type: 'int', default: 14 }], plots: [{ key: 'rsi', label: 'RSI' }] } }],
  error: null }),
}))

import IndicatorScanPanel from './IndicatorScanPanel'

const res = (status, json) => ({ ok: status < 300, status, json: async () => json })
const CATALOG = { columns: [
  { key: 'ind:u_aaaaaaaaaaaa.rsi', label: 'My RSI', def_id: 'u_aaaaaaaaaaaa', indicator: 'My RSI', output: null },
  { key: 'ind:h:rs_rating', label: 'RS Rating', group: 'UCT indicators' },
] }
const SAVED = { scans: [{ scan_id: 'isc_1', def_id: 'u_aaaaaaaaaaaa', output: 'rsi', name: 'Hot', params: {},
  test: { kind: 'level', condition: 'above', threshold: 70 }, list: null }] }

let deleted = false
beforeEach(() => {
  deleted = false
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    if (url === '/api/user-definitions/columns/catalog') return res(200, CATALOG)
    if (url === '/api/user-definitions/scans' && (!init.method || init.method === 'GET')) return res(200, deleted ? { scans: [] } : SAVED)
    if (url === '/api/user-definitions/scans/isc_1' && init.method === 'DELETE') { deleted = true; return res(200, { deleted: 'isc_1' }) }
    return res(404, { detail: 'no route' })
  }))
})
afterEach(() => vi.unstubAllGlobals())

const mount = (props = {}) => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <IndicatorScanPanel open onClose={() => {}} resultSymbols={['AAA']} lists={[]} {...props} />
  </SWRConfig>)

describe('IndicatorScanPanel', () => {
  it('lists my indicators (never a UCT house one) and their settings', async () => {
    mount()
    const select = await screen.findByTestId('scan-indicator-select')
    const options = within(select).getAllByRole('option').map((o) => o.textContent)
    expect(options).toEqual(['Choose an indicator…', 'My RSI'])
    fireEvent.change(select, { target: { value: 'u_aaaaaaaaaaaa' } })
    expect(screen.getByLabelText('Length').value).toBe('14')
  })

  it('switches to the saved scans with the keyboard, opens one in the builder, and deletes one', async () => {
    mount()
    const build = await screen.findByRole('tab', { name: 'Build a scan' })
    expect(build.getAttribute('aria-selected')).toBe('true')
    await screen.findByRole('tab', { name: 'Saved scans (1)' })
    fireEvent.keyDown(build, { key: 'ArrowRight' })
    expect(screen.getByRole('tab', { name: 'Saved scans (1)' }).getAttribute('aria-selected')).toBe('true')
    expect(await screen.findByText('Hot')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open in builder' }))
    await waitFor(() => expect(screen.getByLabelText('Condition 1 value').value).toBe('70'))
    fireEvent.click(screen.getByRole('tab', { name: 'Saved scans (1)' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Hot' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete for good' }))
    expect(await screen.findByTestId('saved-empty')).toBeTruthy()
  })

  it('names a catalog it could not read', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => (url.endsWith('/catalog') ? res(402, {}) : res(200, { scans: [] }))))
    mount()
    expect((await screen.findByTestId('scan-builder-error')).textContent).toMatch(/paid plan/)
  })
})
