// ⭐ (2026-12-28) The indicator-column catalog and cells follow the member's saved indicators
// (`useIndicatorColumnsFollow`, `definitionsSignature` in useIndicatorColumns.js). Real SWR, a counted fetch.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, cleanup, waitFor, act } from '@testing-library/react'
import useIndicatorColumns, {
  useIndicatorColumnCatalog, useIndicatorColumnsFollow, definitionsSignature, INDICATOR_CATALOG_URL, INDICATOR_COLUMNS_URL,
} from './useIndicatorColumns'

const KEY = 'ind:u_0123456789ab.value'
let calls
const count = (needle, method) => calls.filter((c) => c.url === needle && c.method === method).length

beforeEach(() => {
  calls = []
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    calls.push({ url: String(url), method: (init && init.method) || 'GET' })
    const body = String(url) === INDICATOR_CATALOG_URL
      ? { columns: [{ key: KEY, label: 'Gap' }] }
      : { columns: { [KEY]: { label: 'Gap', cells: { NVDA: { state: 'value', value: 1, t: '2026-12-24' } } } } }
    return { ok: true, status: 200, json: async () => body }
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function Probe({ sig }) {
  useIndicatorColumnCatalog(true)
  useIndicatorColumns([KEY], ['NVDA'])
  useIndicatorColumnsFollow(sig)
  return null
}
// ⚠️ the app's own SWR cache (no provider): the hook revalidates through SWR's global `mutate`, which reaches only that
// one. It outlives a test, so every count below is read against the count once the mount has settled.
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 80)) })
const reads = () => [count(INDICATOR_CATALOG_URL, 'GET'), count(INDICATOR_COLUMNS_URL, 'POST')]

describe('the digest of a saved list', () => {
  it('is which definitions at which version, whatever order the store lists them in', () => {
    const a = [{ def_id: 'u_b', version: 2 }, { def_id: 'u_a', version: 1 }]
    expect(definitionsSignature(a)).toBe('u_a:1,u_b:2')
    expect(definitionsSignature([...a].reverse())).toBe(definitionsSignature(a))
  })
  it('changes on a new indicator, a new version and a delete; and reads nothing from a list that is not one', () => {
    const base = definitionsSignature([{ def_id: 'u_a', version: 1 }])
    expect(definitionsSignature([{ def_id: 'u_a', version: 1 }, { def_id: 'u_b', version: 1 }])).not.toBe(base)
    expect(definitionsSignature([{ def_id: 'u_a', version: 2 }])).not.toBe(base)
    expect(definitionsSignature([])).not.toBe(base)
    expect(definitionsSignature(null)).toBe('')
    expect(definitionsSignature([null, { version: 3 }, { def_id: 'u_a' }])).toBe('u_a:')
  })
})

describe('following it', () => {
  it('⛔ a changed digest reads the catalog AND the cells again, once each', async () => {
    const view = render(<Probe sig="u_a:1" />)
    await settle()
    const [cat, cells] = reads()
    view.rerender(<Probe sig="u_a:2" />)
    await waitFor(() => { expect(reads()).toEqual([cat + 1, cells + 1]) })
    await settle()
    expect(reads()).toEqual([cat + 1, cells + 1])
  })

  it('⛔ CONTROL: the first digest and an unchanged one read nothing again', async () => {
    const view = render(<Probe sig="u_a:7" />)
    await settle()
    const before = reads()
    view.rerender(<Probe sig="u_a:7" />)
    await settle()
    expect(reads()).toEqual(before)
  })
})
