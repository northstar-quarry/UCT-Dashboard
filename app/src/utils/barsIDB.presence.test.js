// (2026-12-12) THE PACK PRESENCE PROBE ASKS FOR NAMED KEYS (barsIDB.idbCountPresent), never walks the store.
//   PR1 the count of the named keys the store holds, in ONE readonly transaction, one count() each, never a key walk
//   PR2 a read that fails rejects (unverified, never "absent"); a database that cannot open counts 0; no keys: 0, no read
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

function installFakeIDB(present, { failTx = false } = {}) {
  const log = { tx: 0, counts: [], walks: 0 }
  const store = {
    count(k) { log.counts.push(k); const r = {}; setTimeout(() => { r.result = present.has(k) ? 1 : 0; r.onsuccess?.({ target: r }) }, 0); return r },
    getAllKeys() { log.walks++; const r = {}; setTimeout(() => { r.result = []; r.onsuccess?.({ target: r }) }, 0); return r },
    openKeyCursor() { log.walks++; return {} },
  }
  const db = {
    objectStoreNames: { contains: () => true },
    transaction: (name, mode) => {
      log.tx++; log.mode = mode
      const tx = { objectStore: () => store }
      setTimeout(() => { if (failTx) { tx.error = new Error('read failed'); tx.onabort?.() } else tx.oncomplete?.() }, 5)
      return tx
    },
  }
  vi.stubGlobal('indexedDB', { open: () => { const r = {}; setTimeout(() => { r.result = db; r.onsuccess?.({ target: r }) }, 0); return r } })
  return log
}

let idbCountPresent
beforeEach(async () => { vi.resetModules(); ({ idbCountPresent } = await import('./barsIDB')) })
afterEach(() => { vi.unstubAllGlobals() })

describe('idbCountPresent', () => {
  it('PR1 counts the named keys the store holds, in one readonly transaction, with no walk', async () => {
    const log = installFakeIDB(new Set(['AAPL_D', 'MSFT_D', 'NVDA_D']))
    expect(await idbCountPresent(['AAPL_D', 'MSFT_D', 'NVDA_D', 'TSLA_D', 'AMD_D'])).toBe(3)
    expect(log.tx, 'one transaction').toBe(1)
    expect(log.mode).toBe('readonly')
    expect(log.counts).toEqual(['AAPL_D', 'MSFT_D', 'NVDA_D', 'TSLA_D', 'AMD_D'])
    expect(log.walks, 'never a key walk').toBe(0)
  })
  it('PR2 a failed read rejects; a database that cannot open counts 0; no keys asks nothing', async () => {
    installFakeIDB(new Set(['AAPL_D']), { failTx: true })
    await expect(idbCountPresent(['AAPL_D'])).rejects.toThrow('read failed')
    const log = installFakeIDB(new Set())
    expect(await idbCountPresent([])).toBe(0)
    expect(log.tx).toBe(0)
    vi.stubGlobal('indexedDB', { open: () => { throw new Error('no idb') } })
    vi.resetModules(); ({ idbCountPresent } = await import('./barsIDB'))
    expect(await idbCountPresent(['AAPL_D'])).toBe(0)
  })
})
