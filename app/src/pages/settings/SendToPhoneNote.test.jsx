// Settings: the two lines about Send to my phone (Lane P, roadmap X8).
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { render, screen, cleanup, act } from '@testing-library/react'
import SendToPhoneNote, { phoneNames } from './SendToPhoneNote'
import { resetSendToPhoneForTests, __setSendToPhoneStatusOffForTests } from '../../lib/sendToPhone'
import { publishPrefsUser, __resetPrefsSessionForTests } from '../../lib/prefsSession'

const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
const NO_PHONE = 'No phone is connected yet. Open the UCT app on your phone, sign in and turn on notifications.'
let answer
beforeEach(() => {
  resetSendToPhoneForTests()
  __setSendToPhoneStatusOffForTests(false)
  __resetPrefsSessionForTests()
  globalThis.fetch = vi.fn(async () => json(answer))
})
afterEach(() => { cleanup(); delete globalThis.fetch; delete window.uctNative })

const ui = (member = 'u1') => { publishPrefsUser(member); return render(<SendToPhoneNote />) }
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })

test('connected: names the phone and where the control is', async () => {
  answer = { available: true, reason: null, message: null, phones: [{ id: 'a', platform: 'ios', label: 'iPhone' }] }
  ui()
  expect((await screen.findByTestId('send-to-phone-note')).textContent).toMatch(/connected to your iPhone\. Use it from a chart/)
})

test('no phone: says how to connect one (the only place the app says it)', async () => {
  answer = { available: false, reason: 'no_phone', message: NO_PHONE, phones: [] }
  ui()
  expect((await screen.findByTestId('send-to-phone-note')).textContent).toContain(NO_PHONE)
})

test.each([
  ['push is not armed', { available: false, reason: 'push_off', message: 'Send to my phone is not available yet.', phones: [] }],
  ['the switch is off', { available: false, reason: 'off', message: 'x', phones: [] }],
  ['no paid plan', { available: false, reason: 'plan', message: 'x', phones: [] }],
])('%s: nothing is said', async (_name, body) => {
  answer = body
  const { container } = ui()
  await settle()
  expect(container.innerHTML).toBe('')
})

test('signed out, or in the phone app: nothing, and no request', async () => {
  answer = { available: false, reason: 'no_phone', message: NO_PHONE, phones: [] }
  const out = ui(null)
  await settle()
  expect(out.container.innerHTML).toBe('')
  cleanup()
  window.uctNative = {
    platform: 'android', bridgeVersion: 6, capabilities: ['native-push'],
    push: Object.fromEntries(['getPermission', 'requestPermission', 'register', 'onToken', 'onRegistrationError', 'onTap',
      'onForeground', 'clearDelivered', 'getToken'].map((k) => [k, vi.fn()])),
  }
  const app = ui()
  await settle()
  expect(app.container.innerHTML).toBe('')
  expect(globalThis.fetch).not.toHaveBeenCalled()
})

test('several phones are each named once', () => {
  expect(phoneNames([{ label: 'iPhone' }, { label: 'iPhone' }, { label: 'Android phone' }])).toBe('iPhone and Android phone')
  expect(phoneNames([{ label: 'iPad' }])).toBe('iPad')
  expect(phoneNames([])).toBe('phone')
})
