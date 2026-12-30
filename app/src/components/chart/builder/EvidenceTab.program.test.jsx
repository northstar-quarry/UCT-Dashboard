// (2026-12-29) A JavaScript indicator's retro study. Its receipt is filed under a hash of its STORED document, which
// the server states and no browser derives, so `program` asks without one and the receipt is checked against the hash
// the server acknowledged for this request.
import { SWRConfig } from 'swr'
import { render, screen, waitFor, cleanup } from '@testing-library/react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

import EvidenceTab, { BACKTEST_ENDPOINT, RECORD_ENDPOINT, EVIDENCE_HORIZONS } from './EvidenceTab'

const DEF_ID = 'u_0123456789ab'
const HANDLE = `script-scan:sha256:${'b'.repeat(64)}`
const OTHER = `script-scan:sha256:${'c'.repeat(64)}`

const refusedReceipt = (over = {}) => ({
  job: 'j1', status: 'ready', def_hash: HANDLE, tf: 'D', backtestable: false,
  refused: 'no_signals', detail: 'the screen was never true in this window', coverage: {}, ...over,
})

const H = { post: [], gets: [], ack: null, poll: null }
beforeEach(() => {
  H.post = []; H.gets = []
  H.ack = { ok: true, status: 200, body: { job: 'j1', status: 'running', def_hash: HANDLE } }
  H.poll = refusedReceipt()
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    const u = String(url)
    if ((init.method || 'GET') === 'POST') {
      H.post.push({ url: u, init })
      return { ok: H.ack.ok, status: H.ack.status, json: async () => H.ack.body }
    }
    H.gets.push(u)
    if (u.startsWith(RECORD_ENDPOINT)) return { ok: true, status: 200, json: async () => ({ def_id: DEF_ID, claim: {} }) }
    if (u.startsWith(`${BACKTEST_ENDPOINT}/`)) return { ok: true, status: 200, json: async () => H.poll }
    return { ok: false, status: 404, json: async () => ({}) }
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const mount = (props = {}) => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, revalidateOnFocus: false }}>
    <EvidenceTab defId={DEF_ID} defHash={null} tf="D" pollMs={20} {...props} />
  </SWRConfig>,
)

describe('EvidenceTab: a program', () => {
  it('⭐ asks by def_id with no hash of its own, and shows the receipt the server acknowledged', async () => {
    mount({ program: true })
    await waitFor(() => expect(H.post).toHaveLength(1))
    expect(H.post[0].url).toBe(`${BACKTEST_ENDPOINT}?background=1`)
    expect(JSON.parse(H.post[0].init.body)).toEqual({ def_id: DEF_ID, tf: 'D', horizons: EVIDENCE_HORIZONS })
    await waitFor(() => expect(H.gets.some((u) => u.startsWith(`${BACKTEST_ENDPOINT}/j1`))).toBe(true))
    await waitFor(() => expect(screen.queryByTestId('evidence-running')).toBeNull())
    expect(screen.queryByTestId('evidence-no-hash')).toBeNull()
    expect(screen.queryByTestId('evidence-hash-mismatch')).toBeNull()
    expect(document.body.textContent).toMatch(/the screen was never true in this window/)
  })

  it('a receipt naming another document than the one acknowledged is not shown', async () => {
    H.poll = refusedReceipt({ def_hash: OTHER })
    mount({ program: true })
    const said = await screen.findByTestId('evidence-hash-mismatch')
    expect(said.textContent).toContain(OTHER)
    expect(said.textContent).toContain(HANDLE)
    expect(document.body.textContent).not.toMatch(/the screen was never true/)
  })

  it('while the request is on the wire it says it is asking, never that the hash is unknown', () => {
    mount({ program: true })
    expect(screen.queryByTestId('evidence-no-hash')).toBeNull()
    expect(screen.getByTestId('evidence-running').textContent).toMatch(/Asking the server to replay/)
  })

  it('the server’s refusal of a program is its own sentence', async () => {
    H.ack = { ok: false, status: 409, body: { detail: 'script:replay-reads: this JavaScript indicator reads SPY.' } }
    mount({ program: true })
    const said = await screen.findByTestId('evidence-request-refused')
    expect(said.textContent).toMatch(/\(409\): script:replay-reads: this JavaScript indicator reads SPY\./)
  })

  it('CONTROL: without `program` and without a hash nothing is asked, and it says the hash is not known', async () => {
    mount()
    expect(screen.getByTestId('evidence-no-hash')).toBeTruthy()
    await new Promise((r) => setTimeout(r, 60))
    expect(H.post).toHaveLength(0)
  })
})
