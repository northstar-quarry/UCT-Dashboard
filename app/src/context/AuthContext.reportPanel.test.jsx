// (Help, 2026-12-23) A PRESSED SIGN-OUT FORGETS WHAT A REPORT OF THE MEMBER'S WOULD HAVE CARRIED: the pages they
// opened and the requests that failed (lib/reportTrail.js), and the words of a report they wrote and did not send
// (components/help/reportDraft.js). On a shared computer the next person to sign in must get neither.
// The drafts live in the report panel's lazy chunk, which AuthContext.jsx must not import (the always-loaded bundle is
// at its budget): logout() fires a window event and the chunk, when it has loaded, hears it.
//   RP1 the trail is gone before the sign-out request is answered (a held request, a closed tab)
//   RP2 a page opened while the request is out is gone once logout resolves
//   RP3 the event is fired under the very name the chunk listens for: one fact in two files, held equal here
//   RP4 with the chunk loaded: unsent words and an unseen receipt are gone before the request is answered
//   RP5 CONTROL: with no sign-out everything stays
//   RP6 AuthContext.jsx imports nothing from components/help, statically or lazily
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { AuthProvider, useAuth } from './AuthContext'
import { __resetBootFetchForTests } from '../lib/bootFetch'
import { __resetPrefsSessionForTests } from '../lib/prefsSession'
import { __resetForTest as resetLivePriceStore } from '../hooks/livePriceStore'
import { noteFailedRequest, notePage, readTrail, resetTrail } from '../lib/reportTrail'
import {
  SIGNED_OUT_EVENT, getDraft, resetDrafts, setDraft, startSend, unseenReceipt,
} from '../components/help/reportDraft'

const SOURCE = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'AuthContext.jsx'), 'utf8')
const ME = { user: { id: 'm1', email: 'm@local.dev', role: 'user', email_verified: true }, plan: 'pro', subscription: null, trial: null, billing: {} }
const res = (data, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: () => Promise.resolve(data) })
const settle = async () => { await act(async () => { for (let i = 0; i < 10; i++) { await new Promise((r) => setTimeout(r, 5)) } }) }

let seen, answerLogout, fired
const onSignedOut = () => { fired += 1 }
// (noted through a call: a component may not write to a variable outside itself)
const noteAuth = (auth) => { seen = auth }
function Probe() { noteAuth(useAuth()); return null }
const boot = async () => {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    if (u === '/api/auth/me') return Promise.resolve(res(ME))
    if (u === '/api/auth/logout') return new Promise((r) => { answerLogout = () => r(res({})) })
    return Promise.resolve(res({}))
  }))
  render(<SWRConfig value={{ provider: () => new Map() }}><AuthProvider><Probe /></AuthProvider></SWRConfig>)
  await settle()
  // waited for, not assumed after a fixed pause: the first test of a cold worker can take longer than `settle` to sign in
  await waitFor(() => expect(seen.user?.id, 'CONTROL: signed in').toBe('m1'), { timeout: 5000 })
}
/** What a member leaves behind them: two pages, a failed request, half a report, and a report sent with the panel shut. */
const leaveTraces = async () => {
  resetTrail()
  resetDrafts()
  notePage('/charts')
  notePage('/screener')
  noteFailedRequest('/api/bars/NVDA', 500)
  setDraft('problem', 'I am down 4,000 on this trade and the chart')
  await startSend('idea', async () => ({ receipt: { kind: 'idea', no: 7, words: 'An idea of mine' } }))
  expect(readTrail().trail.map((r) => r.path), 'CONTROL: the trail is kept').toEqual(['/charts', '/screener'])
  expect(readTrail().failed, 'CONTROL: the failed request is kept').toHaveLength(1)
  expect(getDraft('problem')?.text, 'CONTROL: the draft is kept').toBe('I am down 4,000 on this trade and the chart')
  expect(unseenReceipt(), 'CONTROL: the receipt is kept').toMatchObject({ no: 7 })
}

beforeEach(() => {
  localStorage.clear(); seen = null; answerLogout = null; fired = 0
  __resetBootFetchForTests(); __resetPrefsSessionForTests()
  window.addEventListener(SIGNED_OUT_EVENT, onSignedOut)
})
afterEach(() => {
  cleanup(); vi.unstubAllGlobals(); resetLivePriceStore(); __resetBootFetchForTests(); __resetPrefsSessionForTests()
  window.removeEventListener(SIGNED_OUT_EVENT, onSignedOut)
  resetTrail(); resetDrafts()
})

describe('a pressed sign-out and what a report would have carried', () => {
  it('RP1 the page trail and the failed requests are gone before the request is answered', async () => {
    await boot()
    await leaveTraces()
    let done
    act(() => { done = seen.logout() })
    await settle()
    expect(answerLogout, 'CONTROL: the request is out').toBeTypeOf('function')
    expect(seen.user?.id, 'CONTROL: still signed in while it is').toBe('m1')
    expect(readTrail()).toEqual({ trail: [], failed: [] })
    await act(async () => { answerLogout(); await done })
  })

  it('RP2 a page opened and a request failed while the request is out: gone once logout resolves', async () => {
    await boot()
    await leaveTraces()
    let done
    act(() => { done = seen.logout() })
    await settle()
    notePage('/journal')                              // the app is still on screen behind a held sign-out
    noteFailedRequest('/api/j2/trades', 502)
    setDraft('question', 'written in the window')
    expect(readTrail().trail, 'CONTROL: it was noted').toHaveLength(1)
    await act(async () => { answerLogout(); await done })
    expect(seen.user, 'CONTROL: signed out').toBeNull()
    expect(readTrail()).toEqual({ trail: [], failed: [] })
    expect(getDraft('question')).toBeNull()
  })

  it('RP3 the event is fired, twice (first thing, and again at the end), under the name the panel\'s chunk listens for', async () => {
    await boot()
    expect(fired, 'CONTROL: nothing fires it before a sign-out').toBe(0)
    let done
    act(() => { done = seen.logout() })
    await settle()
    expect(fired).toBe(1)
    await act(async () => { answerLogout(); await done })
    expect(fired).toBe(2)
    // one fact in two files: the literal in AuthContext.jsx (which may not import the chunk) and the chunk's constant
    const names = [...SOURCE.matchAll(/new Event\('([^']+)'\)/g)].map((m) => m[1])
    expect(names).toContain(SIGNED_OUT_EVENT)
    expect(SIGNED_OUT_EVENT).toBe('uct:signed-out')
  })

  it('RP4 with the panel\'s chunk loaded: the unsent words and an unseen receipt are gone before the request is answered', async () => {
    await boot()
    await leaveTraces()
    let done
    act(() => { done = seen.logout() })
    await settle()
    expect(getDraft('problem')).toBeNull()
    expect(unseenReceipt()).toBeNull()
    await act(async () => { answerLogout(); await done })
    expect(getDraft('problem')).toBeNull()
  })

  it('RP5 CONTROL: no sign-out, the trail, the draft and the receipt all stay', async () => {
    await boot()
    await leaveTraces()
    await settle()
    expect(readTrail().trail).toHaveLength(2)
    expect(readTrail().failed).toHaveLength(1)
    expect(getDraft('problem')?.text).toBe('I am down 4,000 on this trade and the chart')
    expect(unseenReceipt()).toMatchObject({ no: 7 })
    expect(fired).toBe(0)
  })

  it('RP6 AuthContext.jsx imports nothing from components/help: the drafts are reached by the event alone', () => {
    const statics = [...SOURCE.matchAll(/^import\s[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1])
    const lazies = [...SOURCE.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1])
    expect(statics.length, 'CONTROL: the import lines are read').toBeGreaterThan(15)
    expect(statics).toContain('../lib/reportTrail')
    expect([...statics, ...lazies].filter((s) => /components\/help(\/|$)/.test(s))).toEqual([])
  })
})
