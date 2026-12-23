// Every on/off switch the server sends with the sign-in (the `on(key, set)` rows of AuthContext's SERVER_FLAGS) turns
// on its OWN value, and only for exactly `true`. The rows are read from the source, so a new one is covered the day it
// is added; the provider is the real one, asked again and again with a different answer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, waitFor } from '@testing-library/react'
import { AuthProvider, useAuth } from './AuthContext'
import SRC from './AuthContext.jsx?raw'
import { __resetForTest as resetLivePriceStore } from '../hooks/livePriceStore'

const nameOf = Object.fromEntries([...SRC.matchAll(/const \[(\w+), (set\w+)\] = useState/g)].map(m => [m[2], m[1]]))
const ROWS = [...SRC.matchAll(/^ {4}on\('(\w+)', (set\w+)\),/gm)].map(m => ({ key: m[1], name: nameOf[m[2]] }))
const ME = { user: { id: 1, email: 'member@uct.dev', role: 'user', email_verified: true }, plan: 'pro', trial: null }

let answer, auth
function Probe({ tell }) { tell(useAuth()); return null }
const ask = async extra => { answer = { ...ME, ...extra }; await act(async () => { await auth.refetch() }) }
const areOn = () => ROWS.filter(r => auth[r.name] !== false).map(r => r.name)

beforeEach(async () => {
  answer = ME
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => answer })))
  render(<AuthProvider><Probe tell={v => { auth = v }} /></AuthProvider>)
  await waitFor(() => expect(auth.loading).toBe(false))
})
afterEach(() => { vi.unstubAllGlobals(); resetLivePriceStore() })

describe('the switches the server sends with the sign-in', () => {
  it('each turns on its own value and no other', async () => {
    expect(ROWS.length).toBeGreaterThan(30)
    expect(ROWS.filter(r => !r.name)).toEqual([])
    expect(areOn()).toEqual([])
    for (const { key, name } of ROWS) {
      await ask({ [key]: true })
      expect(areOn(), key).toEqual([name])
    }
  })

  it('anything but exactly true leaves them all off', async () => {
    for (const almost of ['true', 1, {}, null, undefined]) {
      await ask(Object.fromEntries(ROWS.map(r => [r.key, true])))
      expect(areOn()).toHaveLength(ROWS.length)
      await ask(Object.fromEntries(ROWS.map(r => [r.key, almost])))
      expect(areOn(), String(almost)).toEqual([])
    }
  })
})
