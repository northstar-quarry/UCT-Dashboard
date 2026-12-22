// Send to my phone (Lane P, roadmap X8): where the control shows, where it hides, and what a press does.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import SendToPhone from './SendToPhone'
import { dismissAppToast, subscribeAppToast } from '../lib/appToast'
import { publishPrefsUser, __resetPrefsSessionForTests } from '../lib/prefsSession'
import { SEND_TO_PHONE_URL, resetSendToPhoneForTests, __setSendToPhoneStatusOffForTests } from '../lib/sendToPhone'

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const IPHONE = { id: 'abc123def456', platform: 'ios', label: 'iPhone' }
const YES = { available: true, reason: null, message: null, phones: [IPHONE] }
const MEMBER = 'u1'

// a shell that receives the member's notifications: `native-push` with every method behind it (lib/nativeBridge.js)
const pushShell = (platform = 'ios', capabilities = ['native-push']) => ({
  platform, bridgeVersion: 6, capabilities,
  push: Object.fromEntries(['getPermission', 'requestPermission', 'register', 'onToken', 'onRegistrationError', 'onTap',
    'onForeground', 'clearDelivered', 'getToken'].map((k) => [k, vi.fn()])),
})

let status
let sendAnswer
let toast
let offToast
const posts = () => globalThis.fetch.mock.calls.filter(([, init]) => init?.method === 'POST')
const reads = () => globalThis.fetch.mock.calls.filter(([u, init]) => u === SEND_TO_PHONE_URL && !init?.method)

beforeEach(() => {
  resetSendToPhoneForTests()
  __setSendToPhoneStatusOffForTests(false)
  __resetPrefsSessionForTests()
  status = () => json(YES)
  sendAnswer = () => json({ sent: true, count: 1, label: 'iPhone' })
  globalThis.fetch = vi.fn(async (_url, init = {}) => (init.method === 'POST' ? sendAnswer() : status()))
  window.alert = vi.fn()
  offToast = subscribeAppToast((t) => { toast = t })
})
afterEach(() => {
  cleanup()
  offToast()
  dismissAppToast()
  delete window.uctNative
  delete globalThis.fetch
})

/** `member`: the signed-in member's id as AuthContext publishes it (lib/prefsSession.js); null = signed out. */
const ui = (props = { ticker: 'NVDA' }, member = MEMBER) => {
  publishPrefsUser(member)
  return render(<SendToPhone {...props} />)
}
/** Let the lazy chunk and the status read settle, then say whether the control is there. */
const settled = async () => {
  await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
  return screen.queryByTestId('send-to-phone')
}

describe('where it shows', () => {
  it('a signed-in member on a computer with a phone connected sees it', async () => {
    ui()
    expect(await screen.findByRole('button', { name: 'Send to my phone' })).toBeTruthy()
    expect(reads()).toHaveLength(1)
  })

  it('several controls on one page share one status read', async () => {
    publishPrefsUser(MEMBER)
    render(<><SendToPhone ticker="NVDA" testId="a" /><SendToPhone ticker="AMD" testId="b" /><SendToPhone testId="c" /></>)
    await screen.findByTestId('a')
    await screen.findByTestId('c')
    expect(reads()).toHaveLength(1)
  })

  it('signed out: nothing, and no request at all', async () => {
    ui({ ticker: 'NVDA' }, null)
    expect(await settled()).toBe(null)
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('before /api/auth/me has answered (no member published yet): nothing, then it appears', async () => {
    render(<SendToPhone ticker="NVDA" />)
    expect(await settled()).toBe(null)
    expect(globalThis.fetch).not.toHaveBeenCalled()
    act(() => { publishPrefsUser(MEMBER) })
    expect(await screen.findByRole('button', { name: 'Send to my phone' })).toBeTruthy()
  })

  it('a member change never shows the last member\'s answer, not even while the new one is being read', async () => {
    ui()
    await screen.findByRole('button', { name: 'Send to my phone' })
    let answer
    status = () => new Promise((r) => { answer = () => r(json({ available: false, reason: 'no_phone', message: 'x', phones: [] })) })
    act(() => { publishPrefsUser('u2') })
    // the read for u2 has not answered: u1's "yes" must already be gone
    expect(screen.queryByTestId('send-to-phone')).toBe(null)
    await waitFor(() => expect(reads()).toHaveLength(2))
    await act(async () => { answer() })
    expect(screen.queryByTestId('send-to-phone')).toBe(null)
  })

  it('on a phone: nothing, and no request', async () => {
    const mediaWas = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    const screenWas = Object.getOwnPropertyDescriptor(window, 'screen')
    Object.defineProperty(window, 'matchMedia', {
      configurable: true, writable: true,
      value: () => ({ matches: true, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
    })
    Object.defineProperty(window, 'screen', { value: { width: 390, height: 844 }, configurable: true })
    try {
      ui()
      expect(await settled()).toBe(null)
      expect(globalThis.fetch).not.toHaveBeenCalled()
    } finally {
      if (mediaWas) Object.defineProperty(window, 'matchMedia', mediaWas)
      else delete window.matchMedia
      if (screenWas) Object.defineProperty(window, 'screen', screenWas)
      else delete window.screen
    }
  })

  it('inside an app that receives the notifications itself: nothing, by capability, and no request', async () => {
    window.uctNative = pushShell('ios')
    const { container } = ui()
    expect(await settled()).toBe(null)
    expect(container.innerHTML).toBe('')
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it.each([
    ['push is not armed (production until the developer accounts exist)', { available: false, reason: 'push_off', message: 'Send to my phone is not available yet.', phones: [] }],
    ['no phone is registered', { available: false, reason: 'no_phone', message: 'No phone is connected yet.', phones: [] }],
    ['the flag is off', { available: false, reason: 'off', message: 'off', phones: [] }],
    ['no paid plan', { available: false, reason: 'plan', message: 'x', phones: [] }],
  ])('%s: nothing is drawn', async (_name, body) => {
    status = () => json(body)
    const { container } = ui()
    expect(await settled()).toBe(null)
    expect(container.innerHTML).toBe('')
    expect(reads()).toHaveLength(1)
  })

  it('a status read that fails draws nothing and shows no error', async () => {
    status = () => { throw new Error('offline') }
    ui()
    expect(await settled()).toBe(null)
    expect(toast).toBe(null)
  })
})

describe('a press', () => {
  it('sends the target once and confirms with a toast, never an alert()', async () => {
    const onSent = vi.fn()
    ui({ chart: { symbol: 'nvda', tf: 'D' }, onSent })
    fireEvent.click(await screen.findByRole('button', { name: 'Send to my phone' }))
    await waitFor(() => expect(toast?.message).toBe('Sent to your iPhone'))
    expect(toast.tone).toBe('info')
    expect(posts()).toHaveLength(1)
    expect(JSON.parse(posts()[0][1].body)).toEqual({ url: '/charts?sym=NVDA&tf=D', title: 'NVDA 1D chart' })
    expect(onSent).toHaveBeenCalledTimes(1)
    expect(window.alert).not.toHaveBeenCalled()
  })

  it('an alert row sends that alert on its chart; the icon-only form keeps its name', async () => {
    ui({ alert: { symbol: 'NVDA', id: 'a1' }, iconOnly: true, label: 'Send the NVDA alert to my phone' })
    const btn = await screen.findByRole('button', { name: 'Send the NVDA alert to my phone' })
    expect(btn.textContent).toBe('')
    fireEvent.click(btn)
    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(JSON.parse(posts()[0][1].body).url).toBe('/charts?sym=NVDA&alert=a1')
  })

  it('a refusal is the server\'s sentence in an error toast, and onSent does not run', async () => {
    sendAnswer = () => json({ detail: 'That is a lot of sends. Wait a minute and try again.' }, 429)
    const onSent = vi.fn()
    ui({ ticker: 'NVDA', onSent })
    fireEvent.click(await screen.findByRole('button', { name: 'Send to my phone' }))
    await waitFor(() => expect(toast?.message).toBe('That is a lot of sends. Wait a minute and try again.'))
    expect(toast.tone).toBe('error')
    expect(onSent).not.toHaveBeenCalled()
    expect(window.alert).not.toHaveBeenCalled()
  })

  it('"no phone is connected" hides the control after the next status read', async () => {
    ui()
    const btn = await screen.findByRole('button', { name: 'Send to my phone' })
    sendAnswer = () => json({ sent: false, reason: 'no_phone', message: 'No phone is connected yet.' })
    status = () => json({ available: false, reason: 'no_phone', message: 'No phone is connected yet.', phones: [] })
    fireEvent.click(btn)
    await waitFor(() => expect(toast?.message).toBe('No phone is connected yet.'))
    await waitFor(() => expect(screen.queryByTestId('send-to-phone')).toBe(null))
    expect(reads()).toHaveLength(2)
  })

  it('a second press while one is sending does nothing', async () => {
    let release
    sendAnswer = () => new Promise((r) => { release = () => r(json({ sent: true, count: 1, label: 'iPhone' })) })
    ui()
    const btn = await screen.findByRole('button', { name: 'Send to my phone' })
    fireEvent.click(btn)
    await waitFor(() => expect(btn.disabled).toBe(true))
    fireEvent.click(btn)
    release()
    await waitFor(() => expect(btn.disabled).toBe(false))
    expect(posts()).toHaveLength(1)
  })

  it('a host\'s own row class replaces the default look', async () => {
    ui({ ticker: 'NVDA', className: 'hostRow', label: 'Send NVDA to my phone' })
    const btn = await screen.findByRole('button', { name: 'Send NVDA to my phone' })
    expect(btn.className).toBe('hostRow')
  })
})

describe('where it is placed', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const read = (rel) => fs.readFileSync(path.join(here, rel), 'utf8')
  it.each([
    ['the ticker menu (right-click, long-press, the hub\'s more door)', './TickerActions.jsx', /<SendToPhone ticker=\{sym\}/],
    ['the ticker hub, as one more action tile', './mobile/TickerHubSheet.jsx', /<SendToPhone ticker=\{sym\} className=\{styles\.action\}/],
    ['the chart\'s Share menu', './chart/ScreenshotPopover.jsx', /<SendToPhone chart=\{phone\}/],
    ['a price alert\'s row', '../pages/AlertsCenter.jsx', /<SendToPhone alert=\{\{ symbol: sym, id: r\.id \}\}/],
    ['each Morning Wire segment', '../pages/MorningWire.jsx', /<SendToPhoneWire rootRef=\{rundownRef\}/],
    ['a research page', '../pages/research/ResearchHeader.jsx', /<SendToPhone path=\{`\/research\//],
    ['a Notebook note\'s Share sheet', '../pages/journal-2-0/components/notebook/NoteSharePanel.jsx', /<SendToPhone path=\{`\/journal\/notebook\?note=/],
  ])('%s', (_name, file, mount) => {
    expect(read(file)).toMatch(mount)
  })
  it('the chart hands its Share menu the symbol and timeframe on screen', () => {
    expect(read('./StockChart.jsx')).toMatch(/phone=\{\{ symbol: sym, tf: resolvedTf \}\}/)
  })
  it('no host imports the control itself: only the lazy mount', () => {
    for (const f of ['./TickerActions.jsx', './mobile/TickerHubSheet.jsx', './chart/ScreenshotPopover.jsx', '../pages/AlertsCenter.jsx',
      '../pages/MorningWire.jsx', '../pages/research/ResearchHeader.jsx',
      '../pages/journal-2-0/components/notebook/NoteSharePanel.jsx']) {
      expect(read(f)).not.toMatch(/from '[^']*(SendToPhoneButton|WireSectionSend)'/)
    }
  })
})
