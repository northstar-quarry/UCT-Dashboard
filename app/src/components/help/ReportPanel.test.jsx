// The report panel (Release 2 spec B1 to B5): what it says per kind, when Send wakes, what it posts, what happens
// when it does not send, the draft, and the receipt.
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetSheetHistory } from '../mobile/useSheetHistory'
import { provideReportContext } from '../feedbackDoor'
import { setPlaceDetail } from '../../lib/places'
import { notePage, resetTrail } from '../../lib/reportTrail'
import { TOO_MANY_LINE } from '../../lib/supportLimits'
import ReportPanel, { REPORTS_URL } from './ReportPanel'
import { getDraft, resetDrafts, sendInFlight, unseenReceipt } from './reportDraft'
import { setReplyTime } from './replyTime'
import { narrow, restoreWindow, wide } from './testing/reportWindow'

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const sent = (no = 1042, kind = 'problem') => json({ id: 'r_1', public_no: no, kind, status_word: 'Sent', created: 1_766_500_000 })
const posts = () => globalThis.fetch.mock.calls.filter((c) => c[0] === REPORTS_URL)
const bodyOf = (call) => JSON.parse(call[1].body)
const box = () => screen.getByRole('textbox')
const send = () => screen.getByRole('button', { name: /^Send/ })
const type = (text) => fireEvent.change(box(), { target: { value: text } })
const releases = []
const FAILED = 'It didn’t send. Your words are still here. Try again.'
const TOO_SHORT = 'Write a few words first.'
/** What the panel's status lines say right now (Release 3: the picture row and the offline line have quiet ones of
 *  their own, silent until they have something to say). */
const saidStatuses = () => screen.getAllByRole('status').map((s) => s.textContent).filter(Boolean)
/** Send says it is off without being `disabled` (a disabled button cannot hold focus). */
const isOff = (el) => el.getAttribute('aria-disabled') === 'true'
/** A fetch that answers when the test says so. */
function heldFetch() {
  const h = {}
  globalThis.fetch = vi.fn(() => new Promise((resolve, reject) => { h.answer = resolve; h.fail = reject }))
  return h
}
/** A control of the page behind the panel (the card and the docked pane leave the page live). */
function pageField() {
  const el = document.createElement('input')
  el.setAttribute('aria-label', 'Symbol search')
  document.body.appendChild(el)
  releases.push(() => el.remove())
  return el
}

beforeEach(() => {
  __resetSheetHistory()
  resetDrafts()
  resetTrail()
  setPlaceDetail(null)
  wide()
  window.history.pushState({}, '', '/charts')
  // how long a reply takes is ReportPanel.box.test.jsx's: here nothing asks, so a held fetch holds the report alone
  setReplyTime(null)
  globalThis.fetch = vi.fn(async () => sent())
})
afterEach(() => {
  cleanup()
  while (releases.length) releases.pop()()
  setPlaceDetail(null)
  restoreWindow()
  window.history.pushState({}, '', '/')
  vi.restoreAllMocks()
})

describe('what it says', () => {
  it.each([
    ['problem', 'Report a problem', 'What went wrong?', 'What went wrong? A few words is enough.'],
    ['idea', 'Share an idea', 'What would make this better?', 'What would make this better?'],
    ['question', 'Ask a question', 'What do you want to know?', 'What do you want to know?'],
  ])('%s: its title, the question its text box asks, and its placeholder', (kind, title, ask, placeholder) => {
    render(<ReportPanel kind={kind} onClose={() => {}} />)
    expect(screen.getByRole('dialog', { name: title })).toBeTruthy()
    expect(box().getAttribute('placeholder')).toBe(placeholder)
    // the box is named by its question: the dialog around it already says the title, and a name that repeats it is
    // read out twice
    expect(box()).toHaveAccessibleName(ask)
    expect(screen.getByText('We read every one. We reply within one business day.')).toBeTruthy()
  })

  it('a kind it does not know opens as a problem', () => {
    render(<ReportPanel kind="message" onClose={() => {}} />)
    expect(screen.getByRole('dialog', { name: 'Report a problem' })).toBeTruthy()
  })

  it('names the page, the symbol and the timeframe under the title', () => {
    setPlaceDetail({ path: '/charts', sym: 'NVDA', tf: 'D' })
    render(<ReportPanel onClose={() => {}} />)
    expect(screen.getByText('Charts, NVDA, 1D')).toBeTruthy()
  })

  it('wide: says which keys send, by platform', () => {
    render(<ReportPanel onClose={() => {}} />)
    expect(screen.getByText(/^(Ctrl|Cmd) Enter sends$/)).toBeTruthy()
  })

  it('narrow: no key hint (there is no keyboard to press it on)', () => {
    narrow()
    render(<ReportPanel onClose={() => {}} />)
    expect(screen.queryByText(/Enter sends$/)).toBeNull()
  })
})

describe('the text box', () => {
  it('has focus the moment the panel opens, in every layout', () => {
    render(<ReportPanel onClose={() => {}} />)
    expect(document.activeElement).toBe(box())
    cleanup()
    narrow()
    render(<ReportPanel onClose={() => {}} />)
    expect(document.activeElement).toBe(box())
    cleanup()
    narrow({ dock: true })
    render(<ReportPanel onClose={() => {}} />)
    expect(document.activeElement).toBe(box())
  })

  it('stops at the length the server accepts', () => {
    render(<ReportPanel onClose={() => {}} />)
    expect(box().getAttribute('maxlength')).toBe('5000')
  })
})

describe('⛔ the three-character rule', () => {
  it('Send says it is off until there are 3 characters that are not spaces', () => {
    render(<ReportPanel onClose={() => {}} />)
    expect(isOff(send())).toBe(true)
    for (const tooShort of ['a', 'ab', '  a b  ', ' \n\t ', 'a  \n b']) {
      type(tooShort)
      expect(isOff(send()), JSON.stringify(tooShort)).toBe(true)
    }
    type('abc')
    expect(isOff(send())).toBe(false)
    expect(send().hasAttribute('aria-disabled')).toBe(false)
    type(' a b c ')
    expect(isOff(send())).toBe(false)
    type('ab')
    expect(isOff(send())).toBe(true)
  })

  it('⛔ off is said, never enforced with `disabled`: Send can always hold focus', () => {
    render(<ReportPanel onClose={() => {}} />)
    expect(send().disabled).toBe(false)
    send().focus()
    expect(document.activeElement).toBe(send())
    type('enough words')
    expect(send().disabled).toBe(false)
  })

  it('counts characters as the server does, by code point: two characters outside the BMP are two, not four', () => {
    render(<ReportPanel onClose={() => {}} />)
    const wide2 = '\u{20000}\u{20000}'
    expect(wide2).toHaveLength(4)                 // CONTROL: four UTF-16 units, which `.length` would call enough
    type(wide2)
    expect(isOff(send())).toBe(true)
    type(`${wide2} `)
    expect(isOff(send())).toBe(true)
    type('\u{20000}\u{20000}\u{20000}')
    expect(isOff(send())).toBe(false)
  })

  it('pressing Send with too little says "Write a few words first." in the alert line, and focus goes to the text box', () => {
    render(<ReportPanel onClose={() => {}} />)
    type('ab')
    send().focus()
    fireEvent.click(send())
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toBe(TOO_SHORT)
    expect(box().getAttribute('aria-describedby')).toBe(alert.id)
    expect(document.activeElement).toBe(box())
    expect(posts()).toHaveLength(0)
    expect(sendInFlight('problem')).toBeNull()
  })

  it('Ctrl Enter with too little written does the same, and sends nothing', () => {
    render(<ReportPanel onClose={() => {}} />)
    type('ab')
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true })
    expect(screen.getByRole('alert').textContent).toBe(TOO_SHORT)
    expect(document.activeElement).toBe(box())
    expect(posts()).toHaveLength(0)
  })

  it('once the words are there the line says nothing more, and keeps its room so nothing moves under the typing', () => {
    render(<ReportPanel onClose={() => {}} />)
    type('ab')
    fireEvent.click(send())
    expect(screen.getByRole('alert')).toBeTruthy()
    type('abc')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(box().hasAttribute('aria-describedby')).toBe(false)
    const kept = document.querySelector('[data-spent]')
    expect(kept).toBeTruthy()
    expect(kept.getAttribute('aria-hidden')).toBe('true')
    // typing less again does not bring it back: only a press does
    type('ab')
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(send())
    expect(screen.getByRole('alert').textContent).toBe(TOO_SHORT)
    expect(document.querySelector('[data-spent]')).toBeNull()
  })
})

describe('Send', () => {
  it('posts the kind, the words as written, a token and the context to /api/auth/reports', async () => {
    setPlaceDetail({ path: '/charts', sym: 'NVDA', tf: 'D' })
    notePage('/screener?q=hidden')
    render(<ReportPanel kind="problem" onClose={() => {}} />)
    type('  The chart froze when I changed the timeframe.  ')
    fireEvent.click(send())
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    expect(posts()).toHaveLength(1)
    const [url, init] = posts()[0]
    expect(url).toBe('/api/auth/reports')
    expect(init.method).toBe('POST')
    expect(init.credentials).toBe('same-origin')
    expect(init.headers['Content-Type']).toBe('application/json')
    const body = bodyOf(posts()[0])
    expect(Object.keys(body).sort()).toEqual(['context', 'kind', 'message', 'token'])
    expect(body.kind).toBe('problem')
    expect(body.message).toBe('  The chart froze when I changed the timeframe.  ')
    expect(body.token).toMatch(/^[A-Za-z0-9_-]{16,64}$/)
    expect(body.context).toMatchObject({ v: 1, page: { path: '/charts', name: 'Charts' }, symbol: 'NVDA', timeframe: '1D', crash: false })
    expect(body.context.trail).toEqual([{ path: '/screener', at: expect.any(Number) }])
    expect(init.body).not.toContain('hidden')
  })

  it.each([['idea', 'Idea'], ['question', 'Question']])('a %s is sent as its own kind and the receipt calls it by its noun', async (kind, noun) => {
    globalThis.fetch = vi.fn(async () => sent(1043, kind))
    render(<ReportPanel kind={kind} onClose={() => {}} />)
    type('Something worth saying')
    fireEvent.click(send())
    await screen.findByRole('heading', { name: `Sent. ${noun} 1043.` })
    expect(bodyOf(posts()[0]).kind).toBe(kind)
  })

  it('Ctrl Enter and Cmd Enter send from the text box', async () => {
    render(<ReportPanel onClose={() => {}} />)
    type('Send by keyboard')
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true })
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    cleanup()
    render(<ReportPanel onClose={() => {}} />)
    type('Send by keyboard again')
    fireEvent.keyDown(box(), { key: 'Enter', metaKey: true })
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    expect(posts()).toHaveLength(2)
  })

  it('a plain Enter is a new line, not a send', () => {
    render(<ReportPanel onClose={() => {}} />)
    type('first line')
    const ev = fireEvent.keyDown(box(), { key: 'Enter' })
    expect(ev).toBe(true)   // not prevented
    expect(posts()).toHaveLength(0)
  })

  it('while sending: Send reads "Sending…" and is off, a status says so, and a second press sends nothing more', async () => {
    let answer
    globalThis.fetch = vi.fn(() => new Promise((resolve) => { answer = resolve }))
    render(<ReportPanel onClose={() => {}} />)
    type('Slow network')
    fireEvent.click(send())
    const busy = await screen.findByRole('button', { name: 'Sending…' })
    expect(isOff(busy)).toBe(true)
    expect(busy.disabled).toBe(false)
    expect(saidStatuses()).toEqual(['Sending…'])
    expect(box().readOnly).toBe(true)
    fireEvent.click(busy)
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true })
    expect(posts()).toHaveLength(1)
    await act(async () => { answer(sent()) })
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
  })

  it('the context is collected once, when the panel opens: what the fold showed is what is sent', async () => {
    setPlaceDetail({ path: '/charts', sym: 'NVDA', tf: 'D' })
    render(<ReportPanel onClose={() => {}} />)
    // the page moves on while the member writes
    setPlaceDetail({ path: '/charts', sym: 'AMD', tf: '5' })
    releases.push(provideReportContext(() => ({ board: 'Later board' })))
    type('It was NVDA when I opened this')
    fireEvent.click(send())
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    const ctx = bodyOf(posts()[0]).context
    expect(ctx.symbol).toBe('NVDA')
    expect(ctx.timeframe).toBe('1D')
    expect(ctx.board).toBeUndefined()
  })

  it('what the caller passes rides on the report (the error screen marks a crash)', async () => {
    render(<ReportPanel context={{ crash: true }} onClose={() => {}} />)
    type('The page went blank')
    fireEvent.click(send())
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    expect(bodyOf(posts()[0]).context.crash).toBe(true)
  })
})

describe('when it does not send', () => {
  const failWith = async (answer) => {
    globalThis.fetch = vi.fn(answer)
    render(<ReportPanel onClose={() => {}} />)
    type('My words must survive')
    fireEvent.click(send())
    return screen.findByRole('alert')
  }

  it('a network failure: one line, the words still there, Send awake again', async () => {
    const alert = await failWith(async () => { throw new TypeError('Failed to fetch') })
    expect(alert.textContent).toBe('It didn’t send. Your words are still here. Try again.')
    expect(box().value).toBe('My words must survive')
    expect(box().readOnly).toBe(false)
    expect(isOff(send())).toBe(false)
    expect(screen.queryByRole('heading', { name: /^Sent/ })).toBeNull()
    expect(box().getAttribute('aria-describedby')).toBe(alert.id)
  })

  it('a server error says the same', async () => {
    const alert = await failWith(async () => json({ detail: 'Internal Server Error' }, 500))
    expect(alert.textContent).toBe('It didn’t send. Your words are still here. Try again.')
  })

  it('too many in an hour (429) says so, in the Support page\'s own words', async () => {
    const alert = await failWith(async () => json({ detail: 'rate limited' }, 429))
    expect(alert.textContent).toBe(TOO_MANY_LINE)
  })

  it('a refusal with a reason (400, 413) shows the server\'s sentence', async () => {
    const alert = await failWith(async () => json({ detail: 'That message is too long' }, 413))
    expect(alert.textContent).toBe('That message is too long.')
  })

  it('a refusal with no reason falls back to the plain line', async () => {
    const alert = await failWith(async () => new Response('nope', { status: 400 }))
    expect(alert.textContent).toBe('It didn’t send. Your words are still here. Try again.')
  })

  it('⛔ pressing Send again is the SAME report: the same token, the same words', async () => {
    globalThis.fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(json({}, 502))
      .mockResolvedValueOnce(sent())
    render(<ReportPanel onClose={() => {}} />)
    type('Lost on the way back')
    fireEvent.click(send())
    await screen.findByRole('alert')
    fireEvent.click(send())
    await waitFor(() => expect(posts()).toHaveLength(2))
    await screen.findByRole('alert')
    fireEvent.click(send())
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    const tokens = posts().map((c) => bodyOf(c).token)
    expect(tokens).toHaveLength(3)
    expect(new Set(tokens).size).toBe(1)
    expect(new Set(posts().map((c) => bodyOf(c).message)).size).toBe(1)
  })

  it('the token survives closing and reopening the panel on the same draft', async () => {
    globalThis.fetch = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(sent())
    const first = render(<ReportPanel onClose={() => {}} />)
    type('Closed in between')
    fireEvent.click(send())
    await screen.findByRole('alert')
    first.unmount()
    render(<ReportPanel onClose={() => {}} />)
    expect(box().value).toBe('Closed in between')
    fireEvent.click(send())
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    expect(bodyOf(posts()[0]).token).toBe(bodyOf(posts()[1]).token)
  })

  it('the line goes away on the next try', async () => {
    let answer
    globalThis.fetch = vi.fn().mockRejectedValueOnce(new TypeError('x')).mockImplementationOnce(() => new Promise((r) => { answer = r }))
    render(<ReportPanel onClose={() => {}} />)
    type('Try twice')
    fireEvent.click(send())
    await screen.findByRole('alert')
    fireEvent.click(send())
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    await act(async () => { answer(sent()) })
  })
})

describe('⛔ the draft', () => {
  it('closing with words written keeps them for the next open of the same kind', () => {
    const first = render(<ReportPanel kind="problem" onClose={() => {}} />)
    type('Half a thought about the screener')
    first.unmount()
    render(<ReportPanel kind="problem" onClose={() => {}} />)
    expect(box().value).toBe('Half a thought about the screener')
    expect(isOff(send())).toBe(false)
  })

  it('each kind has its own', () => {
    const first = render(<ReportPanel kind="problem" onClose={() => {}} />)
    type('a problem')
    first.unmount()
    const second = render(<ReportPanel kind="idea" onClose={() => {}} />)
    expect(box().value).toBe('')
    type('an idea')
    second.unmount()
    render(<ReportPanel kind="problem" onClose={() => {}} />)
    expect(box().value).toBe('a problem')
  })

  it('opened again from the same door, the draft is as the member left it: their words are never overwritten', () => {
    const first = render(<ReportPanel kind="question" prefill="How do I add an alert?" onClose={() => {}} />)
    expect(box().value).toBe('How do I add an alert?')
    type('My own question')
    first.unmount()
    render(<ReportPanel kind="question" prefill="How do I add an alert?" onClose={() => {}} />)
    expect(box().value).toBe('My own question')
  })

  it('opened about something ELSE while a draft waits: the new start leads and the draft follows, nothing is dropped', () => {
    const first = render(<ReportPanel kind="problem" prefill="From Discord report 1043: " onClose={() => {}} />)
    expect(box().value).toBe('From Discord report 1043: ')
    type('From Discord report 1043: the first bar is missing')
    first.unmount()
    const second = render(<ReportPanel kind="problem" prefill="From Discord report 1047: " onClose={() => {}} />)
    expect(box().value).toBe('From Discord report 1047:\n\nFrom Discord report 1043: the first bar is missing')
    // closed without a word typed: the draft is still the one they wrote, and the same door shows the same start again
    second.unmount()
    expect(getDraft('problem').text).toBe('From Discord report 1043: the first bar is missing')
    const third = render(<ReportPanel kind="problem" prefill="From Discord report 1047: " onClose={() => {}} />)
    expect(box().value).toBe('From Discord report 1047:\n\nFrom Discord report 1043: the first bar is missing')
    type('From Discord report 1047: a dark print view')
    third.unmount()
    // now the draft is about 1047: it comes back as written, from that door and from the plain Help menu
    const fourth = render(<ReportPanel kind="problem" prefill="From Discord report 1047: " onClose={() => {}} />)
    expect(box().value).toBe('From Discord report 1047: a dark print view')
    fourth.unmount()
    render(<ReportPanel kind="problem" onClose={() => {}} />)
    expect(box().value).toBe('From Discord report 1047: a dark print view')
  })

  it('a draft written from the plain menu, then a door with a start of its own: the start leads, the draft follows', () => {
    const first = render(<ReportPanel kind="problem" onClose={() => {}} />)
    type('The legend covers the price')
    first.unmount()
    render(<ReportPanel kind="problem" prefill={'Create Indicator did not give me what I asked for.\nWhat went wrong: '} onClose={() => {}} />)
    expect(box().value).toBe('Create Indicator did not give me what I asked for.\nWhat went wrong:\n\nThe legend covers the price')
  })

  it('a sent report clears its draft: the next one starts empty, with a new token', async () => {
    const first = render(<ReportPanel onClose={() => {}} />)
    type('First report')
    fireEvent.click(send())
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    expect(getDraft('problem')).toBeNull()
    first.unmount()
    render(<ReportPanel onClose={() => {}} />)
    expect(box().value).toBe('')
    type('Second report')
    fireEvent.click(send())
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    expect(bodyOf(posts()[0]).token).not.toBe(bodyOf(posts()[1]).token)
  })

  it('writes nothing to storage', () => {
    const set = vi.spyOn(Storage.prototype, 'setItem')
    render(<ReportPanel onClose={() => {}} />)
    type('I am down 4,000 on this trade')
    expect(set.mock.calls.filter((c) => /4,000|down/.test(String(c[1])))).toEqual([])
  })

  it('the panel\'s chunk hands the host a way to drop every draft (another member on the page)', () => {
    const first = render(<ReportPanel onClose={() => {}} />)
    type('the last member\'s words')
    first.unmount()
    ReportPanel.resetDrafts()
    render(<ReportPanel onClose={() => {}} />)
    expect(box().value).toBe('')
  })
})

describe('⛔ the receipt', () => {
  const sendOne = async (props = {}) => {
    const onClose = vi.fn()
    const utils = render(<ReportPanel onClose={onClose} {...props} />)
    type('The chart froze when I changed the timeframe.')
    fireEvent.click(send())
    const heading = await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    return { onClose, heading, ...utils }
  }

  it('replaces the form: the heading, the promise, the member\'s own words, and two buttons', async () => {
    const { heading } = await sendOne()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Send/ })).toBeNull()
    const receipt = document.querySelector('[data-report-receipt]')
    expect(within(receipt).getByText('We read every one. We reply within one business day.')).toBeTruthy()
    expect(within(receipt).getByText('Sent')).toBeTruthy()
    expect(within(receipt).getByText('The chart froze when I changed the timeframe.')).toBeTruthy()
    expect(within(receipt).getByRole('link', { name: 'See your reports' }).getAttribute('href')).toBe('/support')
    expect(within(receipt).getByRole('button', { name: 'Done' })).toBeTruthy()
    // read out, and where Tab starts from
    expect(document.activeElement).toBe(heading)
  })

  it('stays until it is closed: no timer takes it away, and nothing closes the panel for the member', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const { onClose } = await sendOne()
      await act(async () => { vi.advanceTimersByTime(10 * 60 * 1000) })
      expect(screen.getByRole('heading', { name: 'Sent. Report 1042.' })).toBeTruthy()
      expect(onClose).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })

  it('Done closes the panel', async () => {
    const { onClose } = await sendOne()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('shows back the first 200 characters of what was sent, and marks the cut with an ellipsis', async () => {
    render(<ReportPanel onClose={() => {}} />)
    type('x'.repeat(450))
    fireEvent.click(send())
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    expect(document.querySelector('[data-report-receipt] p[class*="quietWords"]').textContent).toBe(`${'x'.repeat(200)}…`)
  })

  it('words that fit are shown whole, with no ellipsis; the cut never splits a character', async () => {
    render(<ReportPanel onClose={() => {}} />)
    type(`  ${'y'.repeat(200)}  `)
    fireEvent.click(send())
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    expect(document.querySelector('p[class*="quietWords"]').textContent).toBe('y'.repeat(200))
    cleanup()
    render(<ReportPanel onClose={() => {}} />)
    type('\u{20000}'.repeat(201))
    fireEvent.click(send())
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    expect(document.querySelector('p[class*="quietWords"]').textContent).toBe(`${'\u{20000}'.repeat(200)}…`)
  })

  it('without a number from the server it still says what was sent', async () => {
    globalThis.fetch = vi.fn(async () => new Response('', { status: 200 }))
    render(<ReportPanel kind="idea" onClose={() => {}} />)
    type('An idea')
    fireEvent.click(send())
    expect(await screen.findByRole('heading', { name: 'Sent. Idea.' })).toBeTruthy()
  })

  it('"See your reports" opens the list here, in the panel: the page under it stays, and the panel stays open', async () => {
    const onNavigate = vi.fn()
    const { onClose } = await sendOne({ onNavigate })
    globalThis.fetch = vi.fn(async () => json([]))
    const link = screen.getByRole('link', { name: 'See your reports' })
    const notPrevented = fireEvent.click(link)
    expect(notPrevented).toBe(false)
    expect(onNavigate).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(await screen.findByRole('dialog', { name: 'Your reports' })).toBeTruthy()
    expect(await screen.findByText('Nothing here yet. What you report, suggest or ask shows up here, with our reply.')).toBeTruthy()
    expect(globalThis.fetch).toHaveBeenCalledWith('/api/auth/tickets')
  })

  it('a Ctrl or middle click on it is the member\'s own new tab: the app does not take it', async () => {
    const onNavigate = vi.fn()
    const { onClose } = await sendOne({ onNavigate })
    const link = screen.getByRole('link', { name: 'See your reports' })
    link.addEventListener('click', (e) => e.preventDefault())   // jsdom would try to navigate
    fireEvent.click(link, { ctrlKey: true })
    fireEvent.click(link, { metaKey: true })
    expect(onNavigate).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('standalone (the error screen, no router): a plain link that loads the Support page fresh', async () => {
    const onNavigate = vi.fn()
    const { onClose } = await sendOne({ standalone: true, onNavigate })
    const link = screen.getByRole('link', { name: 'See your reports' })
    let prevented = null
    link.addEventListener('click', (e) => { prevented = e.defaultPrevented; e.preventDefault() })
    fireEvent.click(link)
    expect(prevented).toBe(false)
    expect(onNavigate).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(link.getAttribute('href')).toBe('/support')
  })
})

describe('"What we send"', () => {
  it('is closed at first, says what is inside, and opens to the rows and the never-sent line', () => {
    setPlaceDetail({ path: '/charts', sym: 'NVDA', tf: 'D' })
    render(<ReportPanel onClose={() => {}} />)
    const toggle = screen.getByRole('button', { name: /^What we send: Page, symbol, timeframe and \d+ more$/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    const region = document.getElementById(toggle.getAttribute('aria-controls'))
    expect(region.hidden).toBe(true)
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(region.hidden).toBe(false)
    const terms = within(region).getAllByRole('term').map((t) => t.textContent)
    expect(terms).toEqual(['Page', 'Symbol', 'Timeframe', 'Screen', 'Browser', 'Account', 'Failed requests', 'Picture'])
    expect(within(region).getByText('NVDA')).toBeTruthy()
    expect(region.textContent).toContain('Never sent: notes, amounts, watchlist names, passwords.')
    fireEvent.click(toggle)
    expect(region.hidden).toBe(true)
  })

  it('opening it does not move the text box, change what was typed, or take focus from the button', () => {
    render(<ReportPanel onClose={() => {}} />)
    type('still here')
    const before = box()
    const toggle = screen.getByRole('button', { name: /^What we send/ })
    toggle.focus()
    fireEvent.click(toggle)
    expect(box()).toBe(before)
    expect(box().value).toBe('still here')
    expect(document.activeElement).toBe(toggle)
  })
})

describe('the order of its parts', () => {
  const order = () => {
    const form = document.querySelector('[data-report-form]')
    const marks = []
    const walk = (el) => {
      if (el.matches('textarea')) marks.push('words')
      else if (el.matches('button[aria-expanded]')) marks.push('fold')
      else if (el.matches('button') && /^Send/.test(el.textContent)) marks.push('send')
      else if (el.matches('p') && /reply within one business day/.test(el.textContent)) marks.push('promise')
      else if (el.matches('p') && el.textContent === 'Charts, NVDA, 1D') marks.push('context')
      for (const child of el.children) walk(child)
    }
    walk(form)
    return marks
  }

  it('wide: the words, the fold, Send, the promise (the context line is in the head)', () => {
    setPlaceDetail({ path: '/charts', sym: 'NVDA', tf: 'D' })
    render(<ReportPanel onClose={() => {}} />)
    expect(order()).toEqual(['words', 'fold', 'send', 'promise'])
    expect(screen.getAllByText('Charts, NVDA, 1D')).toHaveLength(1)
  })

  it('narrow: Send sits right under the words, so the keyboard never covers it; then the context, the fold, the promise', () => {
    narrow()
    setPlaceDetail({ path: '/charts', sym: 'NVDA', tf: 'D' })
    render(<ReportPanel onClose={() => {}} />)
    expect(order()).toEqual(['words', 'send', 'context', 'fold', 'promise'])
  })

  it('over another dialog on a wide screen: the modal keeps the wide order, with the context line in the body', () => {
    setPlaceDetail({ path: '/charts', sym: 'NVDA', tf: 'D' })
    render(<ReportPanel overModal onClose={() => {}} />)
    expect(order()).toEqual(['context', 'words', 'fold', 'send', 'promise'])
  })
})

describe('closing', () => {
  it('Close and Escape call onClose and hand focus back to the opener', () => {
    function Page() {
      const [open, setOpen] = useState(false)
      const [opener, setOpener] = useState(null)
      return (<>
        <button ref={setOpener} onClick={() => setOpen(true)}>Help</button>
        {open && <ReportPanel returnTo={opener} onClose={() => setOpen(false)} />}
      </>)
    }
    render(<Page />)
    const opener = screen.getByRole('button', { name: 'Help' })
    fireEvent.click(opener)
    expect(document.activeElement).toBe(box())
    fireEvent.keyDown(box(), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
    fireEvent.click(opener)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })
})

// ── Fix round (2026-12-23) ──────────────────────────────────────────────────────────────────────────────────────

describe('⛔ focus never falls to the page body while the panel is open', () => {
  const LAYOUTS = [
    ['the desktop card', () => wide()],
    ['the bottom sheet', () => narrow()],
    ['the docked pane', () => narrow({ dock: true })],
  ]
  const notOnBody = () => {
    expect(document.activeElement).not.toBe(document.body)
    expect(document.activeElement).not.toBeNull()
  }

  it.each(LAYOUTS)('%s: Send keeps focus while it sends; after a failure focus is in the text box, tied to the alert', async (_name, shape) => {
    shape()
    const h = heldFetch()
    const onClose = vi.fn()
    render(<ReportPanel onClose={onClose} />)
    type('My words must survive')
    send().focus()
    fireEvent.click(send())
    const busy = await screen.findByRole('button', { name: 'Sending…' })
    expect(document.activeElement).toBe(busy)          // a `disabled` Send would have dropped it to the body here
    await act(async () => { h.fail(new TypeError('Failed to fetch')) })
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(FAILED)
    expect(document.activeElement).toBe(box())
    expect(box().getAttribute('aria-describedby')).toBe(alert.id)
    notOnBody()
    // and so Escape still closes the panel
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it.each(LAYOUTS)('%s: a refusal (429) and a server error (500) do the same', async (_name, shape) => {
    shape()
    globalThis.fetch = vi.fn().mockResolvedValueOnce(json({ detail: 'rate limited' }, 429)).mockResolvedValueOnce(json({ detail: 'x' }, 500))
    render(<ReportPanel onClose={() => {}} />)
    type('My words must survive')
    send().focus()
    fireEvent.click(send())
    await screen.findByText(TOO_MANY_LINE)
    expect(document.activeElement).toBe(box())
    send().focus()
    fireEvent.click(send())
    await screen.findByText(FAILED)
    expect(document.activeElement).toBe(box())
  })

  it.each(LAYOUTS)('%s: every step of a send that works has focus in the panel', async (_name, shape) => {
    shape()
    const h = heldFetch()
    render(<ReportPanel onClose={() => {}} />)
    const panel = screen.getByRole('dialog')
    notOnBody()
    type('The chart froze')
    send().focus()
    fireEvent.click(send())
    await screen.findByRole('button', { name: 'Sending…' })
    expect(panel.contains(document.activeElement)).toBe(true)
    await act(async () => { h.answer(sent()) })
    const heading = await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    expect(document.activeElement).toBe(heading)
  })

  it('a member who has gone back to the page keeps their place: a failure does not pull focus out of the page', async () => {
    const h = heldFetch()
    render(<ReportPanel onClose={() => {}} />)
    type('My words must survive')
    fireEvent.click(send())
    await screen.findByRole('button', { name: 'Sending…' })
    const field = pageField()
    field.focus()
    await act(async () => { h.fail(new TypeError('Failed to fetch')) })
    await screen.findByRole('alert')
    expect(document.activeElement).toBe(field)
  })

  it('nor does the receipt', async () => {
    const h = heldFetch()
    render(<ReportPanel onClose={() => {}} />)
    type('The chart froze')
    fireEvent.click(send())
    await screen.findByRole('button', { name: 'Sending…' })
    const field = pageField()
    field.focus()
    await act(async () => { h.answer(sent()) })
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    expect(document.activeElement).toBe(field)
  })
})

describe('Ctrl or Cmd Enter: one press, one send', () => {
  it('a held key (key repeat) sends once', async () => {
    const h = heldFetch()
    render(<ReportPanel onClose={() => {}} />)
    type('Send by keyboard')
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true })
    for (let i = 0; i < 5; i += 1) fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true, repeat: true })
    expect(posts()).toHaveLength(1)
    await act(async () => { h.answer(sent()) })
  })

  it('a repeat alone sends nothing, and still does not type a new line', () => {
    render(<ReportPanel onClose={() => {}} />)
    type('Send by keyboard')
    const notPrevented = fireEvent.keyDown(box(), { key: 'Enter', metaKey: true, repeat: true })
    expect(notPrevented).toBe(false)
    expect(posts()).toHaveLength(0)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([
    ['isComposing', { isComposing: true }],
    ['keyCode 229 (what Safari reports)', { keyCode: 229 }],
  ])('⛔ an input method is composing (%s): the key is its own, and nothing is sent', (_name, init) => {
    render(<ReportPanel onClose={() => {}} />)
    type('にほんご')
    const notPrevented = fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true, ...init })
    expect(notPrevented).toBe(true)
    expect(posts()).toHaveLength(0)
    // CONTROL: the same key once composing is over does send
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true })
    expect(posts()).toHaveLength(1)
  })
})

describe('⛔ a token stands for one exact text', () => {
  it('the answer is lost, the member edits, and sends again: other words, another token', async () => {
    globalThis.fetch = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(sent())
    render(<ReportPanel onClose={() => {}} />)
    type('The chart froze')
    fireEvent.click(send())
    await screen.findByRole('alert')
    type('The chart froze when I changed the timeframe')
    fireEvent.click(send())
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    const [first, second] = posts().map(bodyOf)
    expect(first.message).toBe('The chart froze')
    expect(second.message).toBe('The chart froze when I changed the timeframe')
    expect(second.token).toMatch(/^[A-Za-z0-9_-]{16,64}$/)
    expect(second.token).not.toBe(first.token)
  })

  it('one space more is other words too', async () => {
    globalThis.fetch = vi.fn().mockRejectedValueOnce(new TypeError('x')).mockResolvedValueOnce(sent())
    render(<ReportPanel onClose={() => {}} />)
    type('The chart froze')
    fireEvent.click(send())
    await screen.findByRole('alert')
    type('The chart froze ')
    fireEvent.click(send())
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    expect(bodyOf(posts()[1]).token).not.toBe(bodyOf(posts()[0]).token)
  })

  it('edited and then put back as it was: the same words again carry the token they first went out with', async () => {
    globalThis.fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('x')).mockRejectedValueOnce(new TypeError('x')).mockResolvedValueOnce(sent())
    render(<ReportPanel onClose={() => {}} />)
    type('The chart froze')
    fireEvent.click(send())
    await screen.findByRole('alert')
    type('The chart froze!')
    fireEvent.click(send())
    await waitFor(() => expect(posts()).toHaveLength(2))
    await screen.findByRole('alert')
    type('The chart froze')
    fireEvent.click(send())
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    const tokens = posts().map((c) => bodyOf(c).token)
    expect(tokens[2]).toBe(tokens[0])
    expect(tokens[1]).not.toBe(tokens[0])
  })

  it('"created: false" (the server already had this one) is as true a receipt as the first', async () => {
    globalThis.fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(json({ id: 'r_1', public_no: 1042, kind: 'problem', status_word: 'Sent', created: false }))
    render(<ReportPanel onClose={() => {}} />)
    type('Lost on the way back')
    fireEvent.click(send())
    await screen.findByRole('alert')
    fireEvent.click(send())
    const heading = await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    expect(document.activeElement).toBe(heading)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('link', { name: 'See your reports' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy()
    expect(getDraft('problem')).toBeNull()
    expect(bodyOf(posts()[1]).token).toBe(bodyOf(posts()[0]).token)
  })

  it('a 503 with a reason of its own is a failed send like any other: the words stay and the line shows', async () => {
    globalThis.fetch = vi.fn(async () => json({ error: 'Reports are switched off for a moment' }, 503))
    render(<ReportPanel onClose={() => {}} />)
    type('My words must survive')
    fireEvent.click(send())
    expect((await screen.findByRole('alert')).textContent).toBe(FAILED)
    expect(box().value).toBe('My words must survive')
    expect(getDraft('problem').text).toBe('My words must survive')
  })
})

describe('⛔ closing the panel while it is sending loses nothing', () => {
  const settle = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }) }

  it('it was sent after all: the next open, by any door, shows that receipt first, with its usual actions', async () => {
    const h = heldFetch()
    const first = render(<ReportPanel kind="problem" onClose={() => {}} />)
    type('The chart froze when I changed the timeframe.')
    fireEvent.click(send())
    await screen.findByRole('button', { name: 'Sending…' })
    first.unmount()                                    // Escape, Close or the shortcut: the panel is gone
    h.answer(sent(1042))
    await settle()
    expect(unseenReceipt()).toMatchObject({ kind: 'problem', no: 1042 })
    expect(getDraft('problem')).toBeNull()

    // another door, another kind
    const onClose = vi.fn()
    const second = render(<ReportPanel kind="idea" onClose={onClose} />)
    const heading = screen.getByRole('heading', { name: 'Sent. Report 1042.' })
    expect(document.activeElement).toBe(heading)
    expect(screen.getByRole('dialog', { name: 'Report a problem' })).toBeTruthy()   // named for what was sent
    expect(screen.queryByRole('textbox')).toBeNull()
    const receipt = document.querySelector('[data-report-receipt]')
    expect(within(receipt).getByText('The chart froze when I changed the timeframe.')).toBeTruthy()
    expect(within(receipt).getByText('We read every one. We reply within one business day.')).toBeTruthy()
    expect(within(receipt).getByRole('link', { name: 'See your reports' }).getAttribute('href')).toBe('/support')
    fireEvent.click(within(receipt).getByRole('button', { name: 'Done' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    second.unmount()

    // shown once: the door the member pressed now opens what it says
    render(<ReportPanel kind="idea" onClose={() => {}} />)
    expect(screen.getByRole('dialog', { name: 'Share an idea' })).toBeTruthy()
    expect(box().value).toBe('')
    expect(posts()).toHaveLength(1)
  })

  it('it failed after all: the words are still there when the panel is opened again, with why, and Send is the same report', async () => {
    const h = heldFetch()
    const first = render(<ReportPanel kind="problem" onClose={() => {}} />)
    type('The chart froze')
    fireEvent.click(send())
    await screen.findByRole('button', { name: 'Sending…' })
    first.unmount()
    h.fail(new TypeError('Failed to fetch'))
    await settle()
    expect(unseenReceipt()).toBeNull()

    globalThis.fetch.mockImplementation(async () => sent())
    render(<ReportPanel kind="problem" onClose={() => {}} />)
    expect(box().value).toBe('The chart froze')
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toBe(FAILED)
    expect(box().getAttribute('aria-describedby')).toBe(alert.id)
    expect(isOff(send())).toBe(false)
    fireEvent.click(send())
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    expect(bodyOf(posts()[1]).token).toBe(bodyOf(posts()[0]).token)
  })

  it('opened again while it is still sending: it says so, sends nothing more, and shows the receipt when the answer comes', async () => {
    const h = heldFetch()
    const first = render(<ReportPanel kind="problem" onClose={() => {}} />)
    type('The chart froze')
    fireEvent.click(send())
    await screen.findByRole('button', { name: 'Sending…' })
    first.unmount()

    render(<ReportPanel kind="problem" onClose={() => {}} />)
    const busy = screen.getByRole('button', { name: 'Sending…' })
    expect(isOff(busy)).toBe(true)
    expect(box().value).toBe('The chart froze')
    expect(box().readOnly).toBe(true)
    fireEvent.click(busy)
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true })
    expect(posts()).toHaveLength(1)
    await act(async () => { h.answer(sent()) })
    const heading = await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    expect(document.activeElement).toBe(heading)
    expect(unseenReceipt()).toBeNull()                  // shown here: not kept for the next open
    expect(posts()).toHaveLength(1)
  })

  it('a receipt the panel showed itself is not shown again on the next open', async () => {
    const first = render(<ReportPanel onClose={() => {}} />)
    type('First report')
    fireEvent.click(send())
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    expect(unseenReceipt()).toBeNull()
    first.unmount()
    render(<ReportPanel onClose={() => {}} />)
    expect(screen.queryByRole('heading', { name: /^Sent/ })).toBeNull()
    expect(box().value).toBe('')
  })

  it('another member takes the page before the answer comes: they are shown no receipt of it', async () => {
    const h = heldFetch()
    const first = render(<ReportPanel kind="problem" onClose={() => {}} />)
    type('The chart froze')
    fireEvent.click(send())
    await screen.findByRole('button', { name: 'Sending…' })
    first.unmount()
    ReportPanel.resetDrafts()
    h.answer(sent())
    await settle()
    render(<ReportPanel kind="problem" onClose={() => {}} />)
    expect(screen.queryByRole('heading', { name: /^Sent/ })).toBeNull()
    expect(box().value).toBe('')
    expect(isOff(send())).toBe(true)
  })
})

describe('takeFocus: the shortcut pressed while the panel is open and focus is elsewhere in the page', () => {
  it('brings focus to the text box and says it did; pressed again with focus inside, it says no (the host then closes)', () => {
    render(<ReportPanel onClose={() => {}} />)
    const words = box()
    const field = pageField()
    field.focus()
    expect(ReportPanel.takeFocus()).toBe(true)
    expect(document.activeElement).toBe(words)
    expect(ReportPanel.takeFocus()).toBe(false)
    screen.getByRole('button', { name: 'Close' }).focus()
    expect(ReportPanel.takeFocus()).toBe(false)
  })

  it('with the receipt up, focus goes to its heading', async () => {
    render(<ReportPanel onClose={() => {}} />)
    type('The chart froze')
    fireEvent.click(send())
    const heading = await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    const field = pageField()
    field.focus()
    expect(ReportPanel.takeFocus()).toBe(true)
    expect(document.activeElement).toBe(heading)
  })

  it('with no panel open there is nothing to focus', () => {
    expect(ReportPanel.takeFocus()).toBe(false)
  })
})

describe('⛔ what opens never moves the thing that was pressed', () => {
  const fold = () => document.querySelector('[data-opens]')
  const toggle = () => screen.getByRole('button', { name: /^What we send/ })

  it.each([
    ['the desktop card', 'up', () => wide(), {}],
    ['the phone sheet', 'up', () => narrow(), {}],
    ['the docked pane (it hangs from the top)', 'down', () => narrow({ dock: true }), {}],
    ['the modal over another dialog (centred)', 'down', () => wide(), { overModal: true }],
  ])('%s: the rows open %s', (_name, way, shape, props) => {
    shape()
    render(<ReportPanel {...props} onClose={() => {}} />)
    expect(fold().getAttribute('data-opens')).toBe(way)
  })

  it('in the document the button always comes before the region it opens, whichever way it is drawn', () => {
    for (const shape of [() => wide(), () => narrow(), () => narrow({ dock: true })]) {
      shape()
      render(<ReportPanel onClose={() => {}} />)
      const region = document.getElementById(toggle().getAttribute('aria-controls'))
      expect(toggle().compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(toggle().parentElement).toBe(region.parentElement)
      expect([...fold().children]).toEqual([toggle(), region])
      cleanup()
    }
  })

  const parts = () => {
    const marks = []
    const walk = (el) => {
      if (el.matches('textarea')) marks.push('words')
      else if (el.matches('[role="alert"]')) marks.push('alert')
      else if (el.matches('button') && /^Send/.test(el.textContent)) marks.push('send')
      else if (el.matches('button[aria-expanded]')) marks.push('fold')
      for (const child of el.children) walk(child)
    }
    walk(document.querySelector('[data-report-form]'))
    return marks
  }

  it('the phone sheet: the alert line is above Send (the sheet grows upward, so Send does not move when it appears)', async () => {
    narrow()
    globalThis.fetch = vi.fn(async () => { throw new TypeError('Failed to fetch') })
    render(<ReportPanel onClose={() => {}} />)
    type('My words must survive')
    fireEvent.click(send())
    await screen.findByRole('alert')
    expect(parts()).toEqual(['words', 'alert', 'send', 'fold'])
  })

  it('the docked pane hangs from the top, so there the alert line is UNDER Send: nothing above Send grows', async () => {
    narrow({ dock: true })
    globalThis.fetch = vi.fn(async () => { throw new TypeError('Failed to fetch') })
    render(<ReportPanel onClose={() => {}} />)
    type('My words must survive')
    fireEvent.click(send())
    const alert = await screen.findByRole('alert')
    expect(parts()).toEqual(['words', 'send', 'alert', 'fold'])
    expect(box().getAttribute('aria-describedby')).toBe(alert.id)
  })

  // Once a panel is as tall as it may be its content scrolls, and new lines above a control would push it down the
  // scroller. The panel then scrolls its own scroller by exactly as much as the control moved (useHeldPlace.js).
  // jsdom lays nothing out, so the push is played here: a control's top is 28 px lower for every line above it.
  describe('in a panel that has reached its full height and scrolls', () => {
    const pushedBy = (el, selector, px) => {
      vi.spyOn(el, 'getBoundingClientRect').mockImplementation(() => {
        // where it is in the scroller's content, less what the scroller has scrolled (as a browser reports it)
        const scrolled = el.closest('[data-report-scroll], [data-sheet-body]')?.scrollTop || 0
        const top = 300 + (document.querySelector(selector) ? px : 0) - scrolled
        return { top, bottom: top + 44, left: 0, right: 100, width: 100, height: 44 }
      })
    }

    it('the phone sheet: the alert appears above Send and the sheet scrolls by its height, so Send is where it was', async () => {
      narrow()
      globalThis.fetch = vi.fn(async () => { throw new TypeError('Failed to fetch') })
      render(<ReportPanel onClose={() => {}} />)
      const scroller = document.querySelector('[data-sheet-body]')
      expect(scroller.contains(send())).toBe(true)
      pushedBy(send(), '[role="alert"]', 28)
      type('My words must survive')
      expect(scroller.scrollTop).toBe(0)
      fireEvent.click(send())
      await screen.findByRole('alert')
      expect(scroller.scrollTop).toBe(28)
      expect(send().getBoundingClientRect().top).toBe(300)
    })

    it('the phone sheet: "Write a few words first." the same', () => {
      narrow()
      render(<ReportPanel onClose={() => {}} />)
      const scroller = document.querySelector('[data-sheet-body]')
      pushedBy(send(), '[role="alert"]', 28)
      type('ab')
      fireEvent.click(send())
      expect(screen.getByRole('alert').textContent).toBe(TOO_SHORT)
      expect(scroller.scrollTop).toBe(28)
    })

    it('the card: the rows open above the row that was pressed and the card scrolls by their height', () => {
      render(<ReportPanel onClose={() => {}} />)
      const scroller = document.querySelector('[data-report-scroll]')
      expect(scroller.contains(toggle())).toBe(true)
      pushedBy(toggle(), '[data-opens] > [id]:not([hidden])', 180)
      fireEvent.click(toggle())
      expect(toggle().getAttribute('aria-expanded')).toBe('true')
      expect(scroller.scrollTop).toBe(180)
      // and back when it closes
      fireEvent.click(toggle())
      expect(scroller.scrollTop).toBe(0)
    })

    it('CONTROL: a control that did not move scrolls nothing', () => {
      render(<ReportPanel onClose={() => {}} />)
      const scroller = document.querySelector('[data-report-scroll]')
      fireEvent.click(toggle())
      expect(scroller.scrollTop).toBe(0)
    })
  })

  it('the desktop card: the alert line is above Send too, in the part of the card that does not scroll', async () => {
    globalThis.fetch = vi.fn(async () => { throw new TypeError('Failed to fetch') })
    render(<ReportPanel onClose={() => {}} />)
    type('My words must survive')
    fireEvent.click(send())
    const alert = await screen.findByRole('alert')
    expect(parts()).toEqual(['words', 'fold', 'alert', 'send'])
    expect(alert.closest('[data-report-scroll]')).toBeNull()
    expect(box().closest('[data-report-scroll]')).toBeTruthy()
  })
})
