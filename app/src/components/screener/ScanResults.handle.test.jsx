// app/src/components/screener/ScanResults.handle.test.jsx
//
// (2026-12-29) A PROGRAM'S SCAN RESULTS ARE ASKED FOR WHERE THEY ARE FILED.
//
// The sweep files a JavaScript indicator's hits under a hash of its stored document (`scan_script.handle`,
// `script-scan:sha256:...`). This file cannot derive that, so the list row says it (`scan_handle`) and the
// panel asks with it (`handle`). Before it the panel asked with `compute.fn` (`script:<id>`), a key nothing
// is filed under: "not run", every night. A formula passes no handle and asks as it always did.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor } from '@testing-library/react'

vi.mock('react-router-dom', () => ({ useNavigate: () => () => {} }))
vi.mock('../chart/pane/ChartPane', () => ({
  default: ({ sym, tf }) => <div data-testid={`pane-inner-${sym}-${tf}`}>pane</div>,
}))

const ScanResults = (await import('./ScanResults')).default
const { RESULTS_ENDPOINT, scanResultsUrl } = await import('./ScanResults')
const { scanKeyOf } = await import('./scanSession')

const HANDLE = 'script-scan:sha256:' + 'c'.repeat(64)
const PROGRAM = {
  id: 'u_0123456789ab',
  compute: { kind: 'script', fn: 'script:u_0123456789ab', source: 'indicator({ outputs: { hit: {} }, compute(bar) { return { hit: bar.close > bar.open } } })' },
  meta: { name: 'Up day' }, plots: [{ key: 'hit', style: 'line' }], inputs: [],
}
const FORMULA = {
  id: 'u_ba9876543210',
  compute: { kind: 'ast', fn: 'sha256:' + 'f'.repeat(64), ast: { type: 'series', name: 'close' } },
  meta: { name: 'Close' }, plots: [{ key: 'value', style: 'line' }], inputs: [],
}
const AS_OF = 20260807
const RECEIPT = { evaluated: 3742, answered: 3700, dropped: 1, not_computable: 41, dropped_symbols: [] }
const row = (symbol) => ({ symbol, tier: 'nightly', in_nightly: true, live_as_of: null, value: 1, src_price: null, live_cols: 0 })

const asked = []
beforeEach(() => {
  asked.length = 0
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const u = String(url)
    if (!u.startsWith(RESULTS_ENDPOINT)) return { ok: false, status: 404, json: async () => ({}) }
    asked.push(u)
    const hash = new URL(u, 'http://x').searchParams.get('def_hash')
    // the store: hits are filed under the program's handle and under the formula's tree hash, and under nothing else
    const filed = hash === HANDLE || hash === FORMULA.compute.fn
    return { ok: true, status: 200, json: async () => (filed
      ? { def_hash: hash, tf: 'D', as_of: AS_OF, status: 'evaluated', coverage: RECEIPT, tickers: ['NVDA'], hits: [row('NVDA')], live: null, truncated: false }
      : { def_hash: hash, tf: 'D', as_of: AS_OF, status: 'not-run', coverage: null, tickers: [], hits: [], live: null, truncated: false }) }
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('a program is asked for by the handle the server says', () => {
  it('the request names the handle, and the night\'s hits are on screen', async () => {
    render(<ScanResults definition={PROGRAM} handle={HANDLE} asOf={AS_OF} tf="D" />)
    await waitFor(() => expect(asked.length).toBe(1))
    expect(asked[0]).toBe(scanResultsUrl(HANDLE, 'D', AS_OF))
    expect(new URL(asked[0], 'http://x').searchParams.get('def_hash')).toBe(HANDLE)
    await waitFor(() => expect(screen.getByText('NVDA')).toBeTruthy())
  })

  it('THE DEFECT: without the handle it asks with compute.fn, a key nothing is filed under', async () => {
    render(<ScanResults definition={PROGRAM} asOf={AS_OF} tf="D" />)
    await waitFor(() => expect(asked.length).toBe(1))
    expect(new URL(asked[0], 'http://x').searchParams.get('def_hash')).toBe('script:u_0123456789ab')
    await waitFor(() => expect(screen.queryByText('NVDA')).toBe(null))
  })

  it('CONTROL: a formula passes no handle and asks with its tree hash, as before', async () => {
    render(<ScanResults definition={FORMULA} asOf={AS_OF} tf="D" />)
    await waitFor(() => expect(asked.length).toBe(1))
    expect(new URL(asked[0], 'http://x').searchParams.get('def_hash')).toBe(FORMULA.compute.fn)
    await waitFor(() => expect(screen.getByText('NVDA')).toBeTruthy())
  })
})

describe('the key a row is filtered and belled by', () => {
  it('is the server\'s handle when the row carries one, else its ast_hash', () => {
    expect(scanKeyOf({ ast_hash: 'script:sha256:aaa', scan_handle: HANDLE })).toBe(HANDLE)
    expect(scanKeyOf({ ast_hash: 'sha256:aaa' })).toBe('sha256:aaa')
    expect(scanKeyOf({ ast_hash: 'sha256:aaa', scan_handle: null })).toBe('sha256:aaa')
    expect(scanKeyOf(null)).toBe(null)
  })
})
