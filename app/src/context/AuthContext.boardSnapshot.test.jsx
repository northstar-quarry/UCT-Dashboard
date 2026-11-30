// (2026-11-29, REPEAT-VISIT INSTANT OPEN, step 1) THE /me ANSWER OWNS THE DEVICE'S BOARD COPY (lib/boardSnapshot.js).
//   AB1 ⛔ seeded for A, /me names B: the record is gone before any board can render
//   AB2 (control) /me names A: the record stays
//   AB3 /me says signed out: the record is gone
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { AuthProvider } from './AuthContext'
import { __resetBootFetchForTests } from '../lib/bootFetch'
import { __resetPrefsSessionForTests } from '../lib/prefsSession'
import { BOARD_SNAPSHOT_KEY, __resetBoardSnapshotForTests } from '../lib/boardSnapshot'
import { __resetForTest as resetLivePriceStore } from '../hooks/livePriceStore'

const me = (id) => ({ user: id == null ? null : { id, email: 'm@uct.dev', role: 'user', email_verified: true }, plan: 'pro', subscription: null, trial: null, billing: {} })
const res = (data, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: () => Promise.resolve(data) })
const settle = async () => { await act(async () => { for (let i = 0; i < 10; i++) { await new Promise((r) => setTimeout(r, 5)) } }) }
const seed = () => localStorage.setItem(BOARD_SNAPSHOT_KEY, JSON.stringify({ v: 1, userId: 'A', rev: 'dark|', at: Date.now(), prefs: { charts_workspace_layout: '{"widgets":[]}' } }))
const boot = (answer) => {
  vi.stubGlobal('fetch', vi.fn((url) => Promise.resolve(String(url) === '/api/auth/me' ? answer : res({}))))
  render(<SWRConfig value={{ provider: () => new Map() }}><AuthProvider><div /></AuthProvider></SWRConfig>)
}

beforeEach(() => { localStorage.clear(); __resetBootFetchForTests(); __resetPrefsSessionForTests(); __resetBoardSnapshotForTests(); seed() })
afterEach(() => { cleanup(); vi.unstubAllGlobals(); resetLivePriceStore(); __resetBootFetchForTests(); __resetPrefsSessionForTests() })

describe('the /me answer and the board copy', () => {
  it('AB1 another member: gone', async () => {
    boot(res(me('B')))
    await settle()
    expect(localStorage.getItem(BOARD_SNAPSHOT_KEY)).toBeNull()
  })
  it('AB2 control: the same member keeps it', async () => {
    boot(res(me('A')))
    await settle()
    expect(localStorage.getItem(BOARD_SNAPSHOT_KEY)).not.toBeNull()
  })
  it('AB3 signed out: gone', async () => {
    boot(res({ detail: 'no' }, 401))
    await settle()
    expect(localStorage.getItem(BOARD_SNAPSHOT_KEY)).toBeNull()
  })
})
