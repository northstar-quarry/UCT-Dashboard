import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  DEVICE_KEY, deviceId, canSync, pushDraft, settleDraft, readDraft, migrateLocalNoteDrafts, __resetServerDrafts,
} from './serverDrafts'

const OWNER_KEY = 'uct.memberScope.owner'
let calls = []
let answer = () => ({ status: 200, body: { stored: true, rev: 1 } })

beforeEach(() => {
  localStorage.clear()
  __resetServerDrafts()
  calls = []
  answer = () => ({ status: 200, body: { stored: true, rev: 1 } })
  vi.stubGlobal('fetch', vi.fn((url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null })
    const a = answer(url, opts)
    return Promise.resolve({ ok: a.status < 300, status: a.status, json: () => Promise.resolve(a.body) })
  }))
})
afterEach(() => { vi.unstubAllGlobals(); localStorage.clear() })

describe('serverDrafts (Lane X13)', () => {
  it('the device id is random, kept, and names the device only', () => {
    const a = deviceId()
    expect(a).toMatch(/^[A-Za-z0-9_-]{6,64}$/)
    expect(deviceId()).toBe(a)
    expect(localStorage.getItem(DEVICE_KEY)).toBe(a)
  })

  it('mirrors only for the account that owns this browser\'s member data', async () => {
    expect(canSync('u1')).toBe(false)                       // no owner recorded
    localStorage.setItem(OWNER_KEY, '~out:u1')              // signed out: data sealed for u1
    expect(canSync('u1')).toBe(false)
    expect(await pushDraft('u1', 'note', 'n1', { title: 'x' })).toBeNull()
    localStorage.setItem(OWNER_KEY, 'u2')                   // another account's data
    expect(canSync('u1')).toBe(false)
    expect(calls).toEqual([])
    localStorage.setItem(OWNER_KEY, 'u1')
    expect(canSync('u1')).toBe(true)
    expect(await pushDraft('u1', 'note', 'n1', '{"title":"x"}', 5)).toEqual({ stored: true, rev: 1 })
    expect(calls[0]).toMatchObject({ url: '/api/me/drafts/note/n1', method: 'PUT',
      body: { device: deviceId(), payload: { title: 'x' }, clientAt: 5 } })
  })

  it('a settle of this device waits for its write and removes only up to the revision it got', async () => {
    localStorage.setItem(OWNER_KEY, 'u1')
    answer = (url, o) => (o.method === 'PUT' ? { status: 200, body: { stored: true, rev: 4 } } : { status: 200, body: {} })
    pushDraft('u1', 'widget', 'builder', { v: 1 })
    await settleDraft('u1', 'widget', 'builder')
    expect(calls.map((c) => c.method)).toEqual(['PUT', 'DELETE'])
    expect(calls[1].url).toBe(`/api/me/drafts/widget/builder?device=${deviceId()}&rev=4`)
    await settleDraft('u1', 'widget', 'builder', 'dotherdevice01')
    expect(calls[2].url).toBe('/api/me/drafts/widget/builder?device=dotherdevice01')
  })

  it('the kill switch (a bare 404) stops the page; a note that is not theirs does not', async () => {
    localStorage.setItem(OWNER_KEY, 'u1')
    answer = () => ({ status: 404, body: { detail: 'That note is not in your notebook.' } })
    expect(await pushDraft('u1', 'note', 'other', { t: 1 })).toBeNull()
    expect(canSync('u1')).toBe(true)
    answer = () => ({ status: 404, body: { detail: 'Not found' } })
    await pushDraft('u1', 'note', 'n1', { t: 1 })
    expect(canSync('u1')).toBe(false)
    const n = calls.length
    expect(await readDraft('u1', 'note', 'n1')).toBeNull()
    expect(calls.length).toBe(n)
  })

  it('readDraft marks this device\'s own row', async () => {
    localStorage.setItem(OWNER_KEY, 'u1')
    answer = () => ({ status: 200, body: { device: deviceId(), payload: { title: 't' }, rev: 2 } })
    expect((await readDraft('u1', 'note', 'n1')).mine).toBe(true)
    answer = () => ({ status: 200, body: { device: 'dphone0000001', payload: { title: 't' }, rev: 2 } })
    expect((await readDraft('u1', 'note', 'n1')).mine).toBe(false)
  })

  it('migration sends each local note draft ONCE, for the owner only, and removes nothing', async () => {
    localStorage.setItem('uct.j2.notedraft.n1', JSON.stringify({ title: 'a', savedAt: 11 }))
    localStorage.setItem('uct.j2.notedraft.n2', JSON.stringify({ title: 'b', savedAt: 22 }))
    localStorage.setItem('uct.j2.notedraft.bad', '{not json')
    localStorage.setItem(OWNER_KEY, 'u2')
    expect(await migrateLocalNoteDrafts('u1')).toBe(0)                 // not the owner: nothing
    expect(calls).toEqual([])
    localStorage.setItem(OWNER_KEY, 'u1')
    expect(await migrateLocalNoteDrafts('u1')).toBe(2)
    expect(calls.map((c) => [c.url, c.body.clientAt]).sort()).toEqual([
      ['/api/me/drafts/note/n1', 11], ['/api/me/drafts/note/n2', 22]])
    expect(localStorage.getItem('uct.j2.notedraft.n1')).not.toBeNull()
    expect(localStorage.getItem('uct.j2.notedraft.n2')).not.toBeNull()
    expect(await migrateLocalNoteDrafts('u1')).toBe(0)                 // once
    expect(calls.length).toBe(2)
  })
})
