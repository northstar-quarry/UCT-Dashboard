// app/src/alerts2/alertSounds.test.js — a member's own sounds follow them: the list joins this device's copies with
// the server's, a sound saved before the server kept them is moved up once (same id), and a save goes to both.
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../utils/alertSound', () => ({ ALERT_SOUNDS: [{ key: 'chime', label: 'Chime' }], playAlertSound: vi.fn(), setAlertVolume: vi.fn() }))

// A tiny in-memory IndexedDB with just what alertSounds.js uses.
function fakeIdb(rows) {
  const store = new Map(rows.map((r) => [r.id, r]))
  const objectStore = () => ({
    getAll: () => { const req = { result: [...store.values()] }; return req },
    put: (v) => { store.set(v.id, v); return {} },
    delete: (id) => { store.delete(id); return {} },
  })
  return {
    store,
    open: () => {
      const req = {}
      setTimeout(() => {
        req.result = { close() {}, createObjectStore() {}, transaction: () => { const t = { objectStore }; setTimeout(() => t.oncomplete?.()); return t } }
        req.onsuccess?.()
      })
      return req
    },
  }
}

describe('my sounds', () => {
  let calls
  beforeEach(() => { vi.resetModules(); calls = [] })
  const serve = (list) => vi.fn(async (url, init = {}) => {
    calls.push([init.method || 'GET', String(url)])
    if ((init.method || 'GET') === 'GET') return { ok: true, json: async () => list }
    return { ok: true, json: async () => ({}) }
  })

  it('lists this device and the server together and moves a device-only sound up once', async () => {
    const idb = fakeIdb([{ id: 'mine:old1', name: 'Old', kind: 'recorded', blob: new Blob(['x'], { type: 'audio/webm' }), created: 1000 }])
    globalThis.indexedDB = idb
    globalThis.fetch = serve([{ id: 'mine:phone1', name: 'From phone', kind: 'recorded', created: 2 }])
    const m = await import('./alertSounds')
    const list = await m.listMySounds()
    expect(list.map((r) => r.id)).toEqual(['mine:old1', 'mine:phone1'])
    expect(list[1].remote).toBe(true)
    const ups = calls.filter(([meth]) => meth === 'POST')
    expect(ups).toHaveLength(1)
    expect(ups[0][1]).toContain('id=mine%3Aold1')
    await m.listMySounds()
    expect(calls.filter(([meth]) => meth === 'POST')).toHaveLength(1)          // once per page
  })

  it('an answer that is not a list is no answer: this device\'s sounds show and none is moved up', async () => {
    globalThis.indexedDB = fakeIdb([{ id: 'mine:old1', name: 'Old', kind: 'recorded', blob: new Blob(['x'], { type: 'audio/webm' }), created: 1000 }])
    globalThis.fetch = serve({})
    const m = await import('./alertSounds')
    expect((await m.listMySounds()).map((r) => r.id)).toEqual(['mine:old1'])
    expect(calls.filter(([meth]) => meth === 'POST')).toEqual([])
  })

  it('a save goes to this device and the server; the server being down only keeps the device copy', async () => {
    const idb = fakeIdb([])
    globalThis.indexedDB = idb
    globalThis.fetch = vi.fn(async () => { throw new Error('offline') })
    const m = await import('./alertSounds')
    const id = await m.saveMySound({ name: 'Ding', kind: 'uploaded', blob: new Blob(['y'], { type: 'audio/mpeg' }) })
    expect(idb.store.has(id)).toBe(true)
    expect((await m.listMySounds()).map((r) => r.id)).toEqual([id])
  })
})
