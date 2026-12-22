// Send to my phone (Lane P, roadmap X8): the pure parts and the shared status store.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SEND_TO_PHONE_URL, SENT_FAILED, STATUS_FRESH_MS, canSend, getSendToPhoneStatus, isSenderDevice,
  loadSendToPhoneStatus, ownStatus, resetSendToPhoneForTests, resolveTarget, sendToPhone, sentSentence, subscribeSendToPhone,
  __setSendToPhoneStatusOffForTests,
} from './sendToPhone'
import { setPlaceDetail } from './places'
import { pushTapPath } from '../components/NativePushTapRouter'

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const IPHONE = { id: 'abc123def456', platform: 'ios', label: 'iPhone' }
const YES = { available: true, reason: null, message: null, phones: [IPHONE] }

// a shell that receives the member's notifications: `native-push` with every method behind it (lib/nativeBridge.js)
const pushShell = (platform = 'ios', capabilities = ['native-push']) => ({
  platform, bridgeVersion: 6, capabilities,
  push: Object.fromEntries(['getPermission', 'requestPermission', 'register', 'onToken', 'onRegistrationError', 'onTap',
    'onForeground', 'clearDelivered', 'getToken'].map((k) => [k, vi.fn()])),
})

const touch = (w, h) => ({ matchMedia: () => ({ matches: true }), screen: { width: w, height: h }, innerWidth: w, innerHeight: h })
const mouse = () => ({ matchMedia: () => ({ matches: false }), screen: { width: 2560, height: 1440 }, innerWidth: 500, innerHeight: 900 })

beforeEach(() => { resetSendToPhoneForTests(); __setSendToPhoneStatusOffForTests(false) })
afterEach(() => { delete window.uctNative; setPlaceDetail(null) })

describe('which device may send', () => {
  it('a computer may, however narrow its window', () => {
    expect(isSenderDevice(mouse())).toBe(true)
  })
  it('a tablet may; a phone may not', () => {
    expect(isSenderDevice(touch(820, 1180))).toBe(true)
    expect(isSenderDevice(touch(390, 844))).toBe(false)
  })
  it('an app that receives the notifications itself never sends (by capability)', () => {
    window.uctNative = pushShell('ios')
    expect(isSenderDevice(mouse())).toBe(false)
    expect(isSenderDevice(touch(1032, 1376))).toBe(false)
    window.uctNative = pushShell('android')
    expect(isSenderDevice(touch(800, 1280))).toBe(false)
    // a shell that does not receive them (an Android build without Firebase reports no `native-push`) may send
    window.uctNative = pushShell('android', ['share'])
    expect(isSenderDevice(touch(800, 1280))).toBe(true)
  })
})

describe('the target', () => {
  it('a ticker is its hub; a chart keeps its timeframe; an alert opens on its chart', () => {
    expect(resolveTarget({ ticker: ' nvda ' })).toEqual({ url: '/today?hub=NVDA', title: 'NVDA' })
    expect(resolveTarget({ ticker: 'BRK.B' }).url).toBe('/today?hub=BRK.B')
    expect(resolveTarget({ chart: { symbol: 'nvda', tf: 'D' } })).toEqual({ url: '/charts?sym=NVDA&tf=D', title: 'NVDA 1D chart' })
    expect(resolveTarget({ chart: { symbol: 'NVDA' } })).toEqual({ url: '/charts?sym=NVDA', title: 'NVDA chart' })
    expect(resolveTarget({ alert: { symbol: 'NVDA', id: 'a1' } })).toEqual({ url: '/charts?sym=NVDA&alert=a1', title: 'NVDA alert' })
  })
  it('a path is sent as a path, never a full URL', () => {
    expect(resolveTarget({ path: '/journal/notebook?note=n1', title: 'My note' })).toEqual({ url: '/journal/notebook?note=n1', title: 'My note' })
    expect(resolveTarget({ path: 'https://evil.example/x' })).toBe(null)
  })
  it('nothing to name is null', () => {
    expect(resolveTarget({ ticker: '  ' })).toBe(null)
    expect(resolveTarget({ alert: { symbol: 'NVDA' } })).toBe(null)
    expect(resolveTarget({ chart: {} })).toBe(null)
  })
  it('with no target it is the place on screen (the chart a page published)', () => {
    const win = { location: { pathname: '/charts', search: '', hash: '' } }
    setPlaceDetail({ path: '/charts', sym: 'AMD', tf: '15' })
    expect(resolveTarget({}, win)).toEqual({ url: '/charts?sym=AMD&tf=15', title: 'AMD 15m chart' })
    expect(resolveTarget({}, { location: { pathname: '/screener', search: '?s=abc', hash: '' } }).url).toBe('/screener?s=abc')
    expect(resolveTarget({}, { location: { pathname: '/', search: '', hash: '' } })).toBe(null)
  })
})

describe('the phone opens exactly what was sent', () => {
  // The links the server puts in the notification (tests/test_send_to_phone.py pins them), through the page's own
  // tap router (components/NativePushTapRouter.jsx): each one is opened as is, in the running page.
  it.each([
    '/charts?sym=NVDA&tf=D', '/charts?sym=NVDA&alert=a_1-b', '/today?hub=NVDA', '/today?hub=BRK.B', '/research/BRK.B',
    '/morning-wire?date=2026-12-18#wire-top-picks', '/morning-wire#wire-the-tape', '/journal/notebook?note=n_123',
    '/screener?s=eyJmIjoxfQ', '/alerts',
  ])('%s', (url) => {
    expect(pushTapPath({ path: url }, 'https://uctintelligence.com')).toBe(url)
  })
  it('what the page builds is one of those shapes', () => {
    for (const t of [resolveTarget({ ticker: 'NVDA' }), resolveTarget({ chart: { symbol: 'NVDA', tf: 'D' } }),
      resolveTarget({ alert: { symbol: 'NVDA', id: 'a_1-b' } }), resolveTarget({ path: '/journal/notebook?note=n_123' })]) {
      expect(pushTapPath({ path: t.url }, 'https://uctintelligence.com')).toBe(t.url)
    }
  })
})

describe('the status store', () => {
  it('one read is shared by every control and reused while fresh', async () => {
    const fetchImpl = vi.fn(async () => json(YES))
    const seen = []
    subscribeSendToPhone(() => seen.push(getSendToPhoneStatus()))
    const [a, b] = await Promise.all([
      loadSendToPhoneStatus('u1', { fetchImpl, now: 1000 }), loadSendToPhoneStatus('u1', { fetchImpl, now: 1000 }),
    ])
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl).toHaveBeenCalledWith(SEND_TO_PHONE_URL, { credentials: 'same-origin' })
    expect(a).toBe(b)
    expect(canSend(a)).toBe(true)
    expect(seen).toHaveLength(1)
    await loadSendToPhoneStatus('u1', { fetchImpl, now: 1000 + STATUS_FRESH_MS - 1 })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    await loadSendToPhoneStatus('u1', { fetchImpl, now: 1000 + STATUS_FRESH_MS })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    await loadSendToPhoneStatus('u1', { fetchImpl, now: 1001 + STATUS_FRESH_MS, force: true })
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })
  it('never asks for a signed-out visitor', async () => {
    const fetchImpl = vi.fn()
    expect(await loadSendToPhoneStatus(null, { fetchImpl })).toBe(null)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it("another member's answer is never this member's", async () => {
    const first = await loadSendToPhoneStatus('u1', { fetchImpl: async () => json(YES), now: 1 })
    expect(canSend(first)).toBe(true)
    expect(ownStatus(getSendToPhoneStatus(), 'u1')).toBe(first)
    expect(ownStatus(getSendToPhoneStatus(), 'u2')).toBe(null)
    expect(ownStatus(getSendToPhoneStatus(), null)).toBe(null)
    const fetchImpl = vi.fn(async () => json({ available: false, reason: 'no_phone', message: 'x', phones: [] }))
    const mine = await loadSendToPhoneStatus('u2', { fetchImpl, now: 2 })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(canSend(mine)).toBe(false)
  })
  it.each([
    ['push is not armed', { available: false, reason: 'push_off', message: 'not yet', phones: [] }],
    ['no phone', { available: false, reason: 'no_phone', message: 'none', phones: [] }],
    ['the flag is off', { available: false, reason: 'off', message: 'off', phones: [] }],
    ['available but no phone listed', { available: true, phones: [] }],
    ['a phone listed but not available (no paid plan)', { available: false, reason: 'plan', phones: [IPHONE] }],
    ['junk', { phones: 'x' }],
  ])('cannot send: %s', async (_name, body) => {
    expect(canSend(await loadSendToPhoneStatus('u1', { fetchImpl: async () => json(body) }))).toBe(false)
  })
  it('a failed read after a good one keeps the last answer ("not known" is never "no phone")', async () => {
    await loadSendToPhoneStatus('u1', { fetchImpl: async () => json(YES), now: 1 })
    const again = await loadSendToPhoneStatus('u1', { fetchImpl: async () => { throw new Error('offline') }, now: 2, force: true })
    expect(canSend(again)).toBe(true)
    expect(canSend(await loadSendToPhoneStatus('u1', { fetchImpl: async () => json({}, 503), now: 3, force: true }))).toBe(true)
  })
  it('a read that fails leaves the control hidden and throws nothing', async () => {
    expect(canSend(await loadSendToPhoneStatus('u1', { fetchImpl: async () => { throw new Error('offline') } }))).toBe(false)
    expect(canSend(await loadSendToPhoneStatus('u1', { fetchImpl: async () => json({}, 503) }))).toBe(false)
    expect(getSendToPhoneStatus()).toBe(null)
  })
})

describe('the test host switch', () => {
  it('off: no request, no answer (what every other suite gets by default)', async () => {
    __setSendToPhoneStatusOffForTests(true)
    const fetchImpl = vi.fn(async () => json(YES))
    expect(await loadSendToPhoneStatus('u1', { fetchImpl })).toBe(null)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('the send', () => {
  it('posts the target and says where it went', async () => {
    const fetchImpl = vi.fn(async () => json({ sent: true, count: 1, label: 'iPhone', url: '/charts?sym=NVDA', title: 'Open NVDA chart' }))
    const out = await sendToPhone({ url: '/charts?sym=NVDA', title: 'NVDA chart' }, { fetchImpl })
    expect(out).toMatchObject({ ok: true, tone: 'info', message: 'Sent to your iPhone' })
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe(SEND_TO_PHONE_URL)
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ url: '/charts?sym=NVDA', title: 'NVDA chart' })
  })
  it('names a chosen device', async () => {
    const fetchImpl = vi.fn(async () => json({ sent: true, count: 1, label: 'iPad' }))
    await sendToPhone({ url: '/alerts' }, { fetchImpl, device: 'abc123def456' })
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ url: '/alerts', device: 'abc123def456' })
  })
  it('says the count for several devices, and "phone" when the server names none', () => {
    expect(sentSentence({ label: '2 devices' })).toBe('Sent to your 2 devices')
    expect(sentSentence({})).toBe('Sent to your phone')
  })
  it('still sending is said as that', async () => {
    const out = await sendToPhone({ url: '/alerts' }, { fetchImpl: async () => json({ sent: false, queued: true, message: 'Sending to your phone.' }) })
    expect(out).toMatchObject({ ok: true, tone: 'info', message: 'Sending to your phone.' })
  })
  it.each([
    ['not available', json({ sent: false, reason: 'push_off', message: 'Send to my phone is not available yet.' }), 'Send to my phone is not available yet.'],
    ['no phone', json({ sent: false, reason: 'no_phone', message: 'No phone is connected yet.' }), 'No phone is connected yet.'],
    ['too many', json({ detail: 'That is a lot of sends. Wait a minute and try again.' }, 429), 'That is a lot of sends. Wait a minute and try again.'],
    ['refused page', json({ detail: 'That page cannot be sent to a phone.' }, 400), 'That page cannot be sent to a phone.'],
    ['a validation list is never shown raw', json({ detail: [{ loc: ['body', 'url'], msg: 'x' }] }, 422), SENT_FAILED],
    ['a server error', new Response('oops', { status: 500 }), SENT_FAILED],
  ])('not sent: %s', async (_name, res, message) => {
    const out = await sendToPhone({ url: '/alerts' }, { fetchImpl: async () => res })
    expect(out).toMatchObject({ ok: false, tone: 'error', message })
  })
  it('offline is a sentence, never a thrown error or its message', async () => {
    const out = await sendToPhone({ url: '/alerts' }, { fetchImpl: async () => { throw new Error('Failed to fetch') } })
    expect(out).toEqual({ ok: false, tone: 'error', message: SENT_FAILED, result: null })
    expect(await sendToPhone(null)).toMatchObject({ ok: false })
  })
})
