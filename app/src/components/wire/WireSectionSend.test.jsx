// Send to my phone, per Morning Wire segment (Lane P, roadmap X8).
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { render, cleanup, waitFor, fireEvent, act } from '@testing-library/react'
import { useRef } from 'react'
import { AuthContext } from '../../context/AuthContext'
import WireSectionSend, { SECTION_LABEL, wireSectionTarget } from './WireSectionSend'
import { dismissAppToast, subscribeAppToast } from '../../lib/appToast'
import { resetSendToPhoneForTests, __setSendToPhoneStatusOffForTests } from '../../lib/sendToPhone'

const HTML = '<div class="rd-sections">'
  + '<section class="rd-seg" data-seg="tape"><div class="rd-seg-label">THE TAPE<span class="rd-fb"><button data-fb-vote="up" data-seg="tape">x</button></span></div><p>a</p></section>'
  + '<section class="rd-seg" data-seg="picks"><div class="rd-seg-label">TOP PICKS ★</div><p>b</p></section></div>'
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const YES = { available: true, reason: null, message: null, phones: [{ id: 'abc123def456', platform: 'ios', label: 'iPhone' }] }

function Wire({ html = HTML }) {
  const ref = useRef(null)
  return (
    <>
      <div ref={ref} data-testid="wire" dangerouslySetInnerHTML={{ __html: html }} />
      <WireSectionSend rootRef={ref} html={html} />
    </>
  )
}
const ui = (auth = { user: { id: 'u1' } }) => render(<AuthContext.Provider value={auth}><Wire /></AuthContext.Provider>)

let status
let toast
let off
beforeEach(() => {
  resetSendToPhoneForTests()
  __setSendToPhoneStatusOffForTests(false)
  status = () => json(YES)
  globalThis.fetch = vi.fn(async (_u, init = {}) => (init.method === 'POST' ? json({ sent: true, count: 1, label: 'iPhone' }) : status()))
  off = subscribeAppToast((t) => { toast = t })
})
afterEach(() => { cleanup(); off(); dismissAppToast(); delete globalThis.fetch; window.history.replaceState(null, '', '/') })

test('each segment title gets one button, and a press sends THAT segment', async () => {
  const { getByTestId } = ui()
  const root = getByTestId('wire')
  await waitFor(() => expect(root.querySelectorAll('[data-send-phone]')).toHaveLength(2))
  const picks = root.querySelector('#wire-top-picks [data-send-phone]')
  expect(picks.getAttribute('aria-label')).toBe(SECTION_LABEL)
  fireEvent.click(picks)
  await waitFor(() => expect(toast?.message).toBe('Sent to your iPhone'))
  const post = globalThis.fetch.mock.calls.find(([, init]) => init?.method === 'POST')
  expect(JSON.parse(post[1].body)).toEqual({ url: '/morning-wire#wire-top-picks', title: 'Morning Wire, Top picks' })
  // the feedback controls already in the title are untouched
  expect(root.querySelectorAll('[data-fb-vote]')).toHaveLength(1)
})

test('a past issue keeps its date', () => {
  const el = document.createElement('div')
  el.id = 'wire-the-tape'
  el.textContent = 'THE TAPE'
  expect(wireSectionTarget(el, '?date=2026-12-18&x=1')).toEqual({ url: '/morning-wire?date=2026-12-18#wire-the-tape', title: 'Morning Wire, The tape' })
  expect(wireSectionTarget(document.createElement('div'))).toBe(null)
})

test.each([
  ['signed out', { user: null }, () => json(YES)],
  ['no phone connected', { user: { id: 'u1' } }, () => json({ available: false, reason: 'no_phone', message: 'x', phones: [] })],
  ['push not armed', { user: { id: 'u1' } }, () => json({ available: false, reason: 'push_off', message: 'x', phones: [] })],
])('%s: the brief is left exactly as it was', async (_name, auth, answer) => {
  status = answer
  const { getByTestId } = ui(auth)
  await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
  expect(getByTestId('wire').querySelectorAll('[data-send-phone]')).toHaveLength(0)
})

test('the buttons leave with the component', async () => {
  const { getByTestId, rerender } = ui()
  const root = getByTestId('wire')
  await waitFor(() => expect(root.querySelectorAll('[data-send-phone]')).toHaveLength(2))
  rerender(<AuthContext.Provider value={{ user: null }}><Wire /></AuthContext.Provider>)
  await waitFor(() => expect(root.querySelectorAll('[data-send-phone]')).toHaveLength(0))
})
