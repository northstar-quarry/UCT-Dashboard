// Lane X12 (owner decision D2, 2026-12-20): a device the server signed out because the account signed in on another
// device of the same kind is TOLD why on the sign-in page, once; a plain 401 says nothing.
import { describe, it, expect, beforeEach } from 'vitest'
import { noteSignedOutReason, takeSignedOutReason } from './signedOutReason'

const res = (body) => new Response(JSON.stringify(body), { status: 401, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => { sessionStorage.clear() })

describe('signedOutReason', () => {
  it('names the kind of device that replaced this one, once', async () => {
    const r = res({ detail: { code: 'signed_out_elsewhere', reason: 'device_limit', by: 'web', message: 'Not authenticated' } })
    await noteSignedOutReason(r)
    expect(await r.json()).toHaveProperty('detail')          // the caller's body is untouched (a clone was read)
    const text = takeSignedOutReason()
    expect(text).toContain('another web browser')
    expect(text).toContain('Settings')
    expect(text).toContain('two phone or tablet apps')                // app:2 (SESSION_CLASS_LIMITS): an iPhone and an iPad coexist
    expect(takeSignedOutReason()).toBe('')                    // read once
  })

  it('the phone app and the desktop app are named as such', async () => {
    await noteSignedOutReason(res({ detail: { code: 'signed_out_elsewhere', reason: 'device_limit', by: 'phone_app' } }))
    expect(takeSignedOutReason()).toContain('the phone or tablet app')
    await noteSignedOutReason(res({ detail: { code: 'signed_out_elsewhere', reason: 'device_limit', by: 'desktop_app' } }))
    expect(takeSignedOutReason()).toContain('the desktop app')
  })

  it('the sharing alarm has its own words', async () => {
    await noteSignedOutReason(res({ detail: { code: 'signed_out_elsewhere', reason: 'sharing_alarm', by: null } }))
    expect(takeSignedOutReason()).toContain('too many places')
  })

  it('CONTROL: a plain 401 (signed out by the member, an expired session) says nothing', async () => {
    await noteSignedOutReason(res({ detail: 'Not authenticated' }))
    await noteSignedOutReason(new Response('', { status: 401 }))
    expect(takeSignedOutReason()).toBe('')
  })
})
