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
import { getDraft, resetDrafts } from './reportDraft'
import { narrow, restoreWindow, wide } from './testing/reportWindow'

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const sent = (no = 1042, kind = 'problem') => json({ id: 'r_1', public_no: no, kind, status_word: 'Sent', created: 1_766_500_000 })
const posts = () => globalThis.fetch.mock.calls.filter((c) => c[0] === REPORTS_URL)
const bodyOf = (call) => JSON.parse(call[1].body)
const box = () => screen.getByRole('textbox')
const send = () => screen.getByRole('button', { name: /^Send/ })
const type = (text) => fireEvent.change(box(), { target: { value: text } })
const releases = []

beforeEach(() => {
  __resetSheetHistory()
  resetDrafts()
  resetTrail()
  setPlaceDetail(null)
  wide()
  window.history.pushState({}, '', '/charts')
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
    ['problem', 'Report a problem', 'What went wrong? A few words is enough.'],
    ['idea', 'Share an idea', 'What would make this better?'],
    ['question', 'Ask a question', 'What do you want to know?'],
  ])('%s: its title and its placeholder', (kind, title, placeholder) => {
    render(<ReportPanel kind={kind} onClose={() => {}} />)
    expect(screen.getByRole('dialog', { name: title })).toBeTruthy()
    expect(box().getAttribute('placeholder')).toBe(placeholder)
    expect(box()).toHaveAccessibleName(title)
    expect(screen.getByText('We read every one and reply within one business day.')).toBeTruthy()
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
  it('Send is off until there are 3 characters that are not spaces', () => {
    render(<ReportPanel onClose={() => {}} />)
    expect(send()).toBeDisabled()
    for (const tooShort of ['a', 'ab', '  a b  ', ' \n\t ', 'a  \n b']) {
      type(tooShort)
      expect(send(), JSON.stringify(tooShort)).toBeDisabled()
    }
    type('abc')
    expect(send()).not.toBeDisabled()
    type(' a b c ')
    expect(send()).not.toBeDisabled()
    type('ab')
    expect(send()).toBeDisabled()
  })

  it('Ctrl Enter with too little written sends nothing', () => {
    render(<ReportPanel onClose={() => {}} />)
    type('ab')
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true })
    expect(posts()).toHaveLength(0)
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
    expect(busy).toBeDisabled()
    expect(screen.getByRole('status').textContent).toBe('Sending…')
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
    expect(send()).not.toBeDisabled()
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
    expect(send()).not.toBeDisabled()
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

  it('a prefill is used only when the kind has no draft: the member\'s own words are never overwritten', () => {
    const first = render(<ReportPanel kind="question" prefill="How do I add an alert?" onClose={() => {}} />)
    expect(box().value).toBe('How do I add an alert?')
    type('My own question')
    first.unmount()
    render(<ReportPanel kind="question" prefill="How do I add an alert?" onClose={() => {}} />)
    expect(box().value).toBe('My own question')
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
    expect(within(receipt).getByText('We read every one and reply within one business day.')).toBeTruthy()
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

  it('shows back at most the first 200 characters of what was sent', async () => {
    render(<ReportPanel onClose={() => {}} />)
    type('x'.repeat(450))
    fireEvent.click(send())
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    expect(screen.getByText(/^x+$/).textContent).toHaveLength(200)
  })

  it('without a number from the server it still says what was sent', async () => {
    globalThis.fetch = vi.fn(async () => new Response('', { status: 200 }))
    render(<ReportPanel kind="idea" onClose={() => {}} />)
    type('An idea')
    fireEvent.click(send())
    expect(await screen.findByRole('heading', { name: 'Sent. Idea.' })).toBeTruthy()
  })

  it('"See your reports" goes to the Support page through the app and closes the panel', async () => {
    const onNavigate = vi.fn()
    const { onClose } = await sendOne({ onNavigate })
    const link = screen.getByRole('link', { name: 'See your reports' })
    const notPrevented = fireEvent.click(link)
    expect(notPrevented).toBe(false)
    expect(onNavigate).toHaveBeenCalledWith('/support')
    expect(onClose).toHaveBeenCalledTimes(1)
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
    expect(terms).toEqual(['Page', 'Symbol', 'Timeframe', 'Screen size', 'Browser', 'Recent errors'])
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
