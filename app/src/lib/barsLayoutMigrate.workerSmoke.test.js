// @vitest-environment node
// ⚡ (2026-12-02, review of #3730) THE WALK'S WORKER LOADS AND WORKS WHERE THERE IS NO DOM. The worker imports
// utils/barsIDBMigrate.js -> utils/barsIDB.js -> marketSession, components/chart/barTime, ...: one `document`, `window`
// or `localStorage` touched at import (or in a slice) and the worker dies at load, the walk falls back to the page,
// silently, and the old records' structured clone is paid on the main thread after all. This file runs in the `node`
// environment (no DOM at all) and loads the worker module itself.
//   WS1 there is no DOM here (the control: the rail would mean nothing under jsdom)
//   WS2 the worker module imports, takes a slice, migrates a long whole record, and answers; a reader then reads it
//   WS3 the walk's module itself (barsLayoutMigrate.js) imports without a DOM too (it is the worker's client, loaded
//       lazily on the page; a page with no `localStorage` must not throw at its import)
import { describe, it, expect, vi, afterEach } from 'vitest'
import { installFakeIndexedDB } from '../data/barStore/testing/fakeIndexedDB'

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

const DAY = 86400000
function days(from, n) {
  const out = []
  for (let ms = Date.parse(`${from}T00:00:00Z`); out.length < n; ms += DAY) {
    const dow = new Date(ms).getUTCDay()
    if (dow === 0 || dow === 6) continue
    const i = out.length
    out.push({ t: new Date(ms).toISOString().slice(0, 10), o: 10 + (i % 7), h: 12 + (i % 7), l: 9, c: 11 + (i % 7), v: 1000 + i })
  }
  return out
}

describe("the layout walk's worker, with no DOM", () => {
  it('WS1 this file runs with no DOM', () => {
    expect(typeof document).toBe('undefined')
    expect(typeof window).toBe('undefined')
    expect(typeof localStorage).toBe('undefined')
  })

  it('WS2 the worker module loads, runs a slice and answers', async () => {
    const fake = installFakeIndexedDB()
    const posted = []
    vi.stubGlobal('self', { postMessage: (m) => posted.push(m), onmessage: null })
    await import('./barsLayoutMigrate.worker.js')
    expect(typeof globalThis.self.onmessage).toBe('function')
    const IDB = await import('../utils/barsIDB')
    await IDB.idbGet('OPEN', 'D')
    const s = days('2015-01-02', 2600)
    fake._rows().set('AAA_D', { key: 'AAA_D', bars: s, lastT: s[s.length - 1].t, savedAt: Date.now(), v: IDB._CACHE_LOGIC_VERSION })
    await globalThis.self.onmessage({ data: { id: 1, after: '', maxKeys: 8 } })
    expect(posted).toHaveLength(1)
    expect(posted[0]).toMatchObject({ id: 1, migrated: 1 })
    expect(posted[0].error).toBeUndefined()
    const m = fake._rows().get('AAA_D')
    expect(Array.isArray(m.bars), 'the record is chunked now').toBe(false)
    expect(Array.isArray(m.chunks)).toBe(true)
    expect((await IDB.idbGet('AAA', 'D')).bars).toEqual(s)
  })

  it('WS3 the walk module imports with no DOM, and a walk built there does not throw', async () => {
    const M = await import('./barsLayoutMigrate')
    expect(typeof M.createLayoutMigration).toBe('function')
    expect(typeof M.startBarsLayoutMigration).toBe('function')
    expect(await M.startBarsLayoutMigration({ make: () => { throw new Error('no lock, no walk') }, locks: null })).toBe(false)
  })
})
