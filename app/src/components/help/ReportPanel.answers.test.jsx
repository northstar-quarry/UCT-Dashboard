// "This might answer it" (2026-12-26): the Support page's own Quick Answers, offered as a member types a problem or
// a question. Matched here in the browser; nothing typed is sent anywhere for it. Reading one and pressing
// "That answered it" closes the panel with nothing sent.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetSheetHistory } from '../mobile/useSheetHistory'
import { setPlaceDetail } from '../../lib/places'
import { resetTrail } from '../../lib/reportTrail'

const ans = vi.hoisted(() => ({ list: null, loads: 0, votes: [] }))
vi.mock('./helpAnswers', () => ({
  loadAnswers: () => { ans.loads += 1; return Promise.resolve(ans.list) },
  answersForPath: () => [],
  voteHelpful: (id) => { ans.votes.push(id) },
}))

import ReportPanel, { REPORTS_URL } from './ReportPanel'
import { getDraft, resetDrafts } from './reportDraft'
import { narrow, restoreWindow, wide } from './testing/reportWindow'

const FAQS = [
  { id: 'chart-blank', topic: 'charts', q: 'My chart is blank or not loading', keywords: 'chart empty frozen', a: 'Reload the page. If it stays blank, report it with the ticker.' },
  { id: 'chart-slow', topic: 'charts', q: 'Charts feel slow', keywords: 'chart slow lag loading', a: 'Close the widgets you are not using.' },
  { id: 'billing', topic: 'billing', q: 'How do I change my card?', keywords: 'billing payment card', a: 'Open Settings, then Billing.' },
]
/** An answer that points at a page, as the Support page's Quick Answers do. */
const LINKED = {
  id: 'billing-where', topic: 'billing', q: 'Where do I change my card?', keywords: 'billing payment card change',
  a: (
    <span>
      Open <a href="/settings">Settings</a>, then Billing. The <a href="https://example.com/guide" target="_blank" rel="noreferrer">guide</a> has
      pictures, or <a href="mailto:m@local.dev">write to us</a>.
    </span>
  ),
}
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const sent = () => json({ id: 'r_1', public_no: 1042, kind: 'problem', status_word: 'Sent', created: 1_766_500_000 })
const box = () => screen.getByRole('textbox')
const type = (text) => fireEvent.change(box(), { target: { value: text } })
const answers = () => screen.queryByRole('region', { name: 'This might answer it' })
const shown = () => screen.findByRole('region', { name: 'This might answer it' })
const rows = () => [...document.querySelectorAll('[data-report-answer]')].map((el) => el.getAttribute('data-report-answer'))
const posts = () => globalThis.fetch.mock.calls.filter((c) => c[0] === REPORTS_URL)
/** Longer than the wait before the typed words are matched. */
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 320)) })

const realViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport')
function keyboardUp(height) {
  Object.defineProperty(window, 'visualViewport', {
    configurable: true,
    value: { height, addEventListener() {}, removeEventListener() {} },
  })
}

beforeEach(() => {
  ans.list = FAQS
  ans.loads = 0
  ans.votes = []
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
  restoreWindow()
  if (realViewport) Object.defineProperty(window, 'visualViewport', realViewport)
  else delete window.visualViewport
  window.history.pushState({}, '', '/')
  vi.restoreAllMocks()
})

describe('when they are offered', () => {
  it('as a member types a problem: the answers that hold their words, most first, open on the card', async () => {
    render(<ReportPanel answers onClose={() => {}} />)
    type('My chart is not loading')
    const region = await shown()
    expect(rows()).toEqual(['chart-blank', 'chart-slow'])
    const head = within(region).getByRole('button', { name: /This might answer it/ })
    expect(head.getAttribute('aria-expanded')).toBe('true')
    // said politely, with how many, by the form's own status line: it was there before the answers were, so a
    // screen reader announces the change (a line that arrives with its words may not be read)
    expect(document.querySelector('[data-report-status]').textContent).toBe('2 answers that might help')
    expect(within(region).queryByRole('status')).toBeNull()
  })

  it('for a question too', async () => {
    render(<ReportPanel kind="question" answers onClose={() => {}} />)
    type('how do I change my billing card')
    await shown()
    expect(rows()).toEqual(['billing'])
  })

  it('never for an idea: an idea is not a question with an answer', async () => {
    render(<ReportPanel kind="idea" answers onClose={() => {}} />)
    type('My chart is not loading')
    await settle()
    expect(answers()).toBeNull()
    expect(ans.loads).toBe(0)
  })

  it('not unless the host says so, and never on the error screen', async () => {
    const first = render(<ReportPanel onClose={() => {}} />)
    type('My chart is not loading')
    await settle()
    expect(answers()).toBeNull()
    first.unmount()
    resetDrafts()
    render(<ReportPanel answers standalone onClose={() => {}} />)
    type('My chart is not loading')
    await settle()
    expect(answers()).toBeNull()
    expect(ans.loads).toBe(0)
  })

  it('the answers are not fetched until there are words to match', async () => {
    render(<ReportPanel answers onClose={() => {}} />)
    type('ch')
    await settle()
    expect(ans.loads).toBe(0)
    expect(answers()).toBeNull()
  })

  it('words that match nothing show nothing, and typing on brings them as the words change', async () => {
    render(<ReportPanel answers onClose={() => {}} />)
    type('The weather is lovely today')
    await settle()
    expect(answers()).toBeNull()
    type('My chart is not loading')
    await shown()
    type('The weather is lovely today')
    await settle()
    expect(answers()).toBeNull()
  })

  it('answers that could not load are simply not offered', async () => {
    ans.list = null
    render(<ReportPanel answers onClose={() => {}} />)
    type('My chart is not loading')
    await settle()
    expect(answers()).toBeNull()
    expect(box().value).toBe('My chart is not loading')
  })

  it('answers that could not load are asked for again as the member types on', async () => {
    ans.list = null
    render(<ReportPanel answers onClose={() => {}} />)
    type('My chart is not')
    await settle()
    expect(ans.loads).toBe(1)
    expect(answers()).toBeNull()
    ans.list = FAQS                                        // the connection is back
    type('My chart is not loading')
    await shown()
    expect(ans.loads).toBe(2)
    expect(rows()).toEqual(['chart-blank', 'chart-slow'])
    // and once they are here they are not fetched again
    type('My chart is not loading at all')
    await settle()
    expect(ans.loads).toBe(2)
  })

  it('nothing the member types is sent anywhere for this', async () => {
    render(<ReportPanel answers onClose={() => {}} />)
    type('My chart is not loading')
    await shown()
    expect(globalThis.fetch.mock.calls.filter((c) => c[1]?.method === 'POST')).toEqual([])
  })
})

describe('reading one', () => {
  it('a row opens its answer in place, with one button under it; pressed again it closes', async () => {
    render(<ReportPanel answers onClose={() => {}} />)
    type('My chart is not loading')
    const region = await shown()
    const row = within(region).getByRole('button', { name: 'My chart is blank or not loading' })
    expect(row.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(row)
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(within(region).getByText('Reload the page. If it stays blank, report it with the ticker.')).toBeTruthy()
    expect(within(region).getAllByRole('button', { name: 'That answered it' })).toHaveLength(1)
    fireEvent.click(row)
    expect(within(region).queryByRole('button', { name: 'That answered it' })).toBeNull()
  })

  it('"That answered it" counts as a helpful vote, closes the panel, sends nothing and keeps no draft', async () => {
    const onClose = vi.fn()
    render(<ReportPanel answers onClose={onClose} />)
    type('My chart is not loading')
    const region = await shown()
    fireEvent.click(within(region).getByRole('button', { name: 'My chart is blank or not loading' }))
    fireEvent.click(within(region).getByRole('button', { name: 'That answered it' }))
    expect(ans.votes).toEqual(['chart-blank'])
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(posts()).toEqual([])
    expect(getDraft('problem')).toBeNull()
  })

  // 2026-12-26: on a phone the panel is a sheet over the whole page, so a link that changed the page behind it looked
  // like a link that did nothing.
  describe('a link inside an answer', () => {
    async function openLinked(props = {}) {
      ans.list = [LINKED]
      const onClose = vi.fn()
      render(<ReportPanel kind="question" answers onClose={onClose} {...props} />)
      type('Where do I change my billing card')
      const region = await shown()
      fireEvent.click(within(region).getByRole('button', { name: 'Where do I change my card?' }))
      const link = (name) => {
        const el = within(region).getByRole('link', { name })
        el.addEventListener('click', (e) => e.preventDefault())      // jsdom would try to navigate; the app's router does this too
        return el
      }
      return { onClose, link, region }
    }

    it.each([['the desktop card', () => wide()], ['the phone sheet', () => narrow()]])('%s: a plain press closes the panel, keeps the words as a draft, and sends nothing', async (_name, shape) => {
      shape()
      const { onClose, link } = await openLinked()
      fireEvent.click(link('Settings'))
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(getDraft('question').text).toBe('Where do I change my billing card')
      expect(posts()).toEqual([])
      expect(ans.votes).toEqual([])                       // following a link is not "That answered it"
    })

    it('a press meant for a new tab or window leaves the panel where it is', async () => {
      const { onClose, link } = await openLinked()
      const settings = link('Settings')
      fireEvent.click(settings, { ctrlKey: true })
      fireEvent.click(settings, { metaKey: true })
      fireEvent.click(settings, { shiftKey: true })
      fireEvent.click(settings, { altKey: true })
      fireEvent.click(settings, { button: 1 })
      expect(onClose).not.toHaveBeenCalled()
    })

    it('a link that opens somewhere else by itself (a new tab, an email) leaves it too', async () => {
      const { onClose, link } = await openLinked()
      fireEvent.click(link('guide'))
      fireEvent.click(link('write to us'))
      expect(onClose).not.toHaveBeenCalled()
    })

    it('a press on the answer\'s words, or on "That answered it", is not a link', async () => {
      const { onClose, region } = await openLinked()
      fireEvent.click(region.querySelector('[data-report-answer-text]'))
      expect(onClose).not.toHaveBeenCalled()
      fireEvent.click(within(region).getByRole('button', { name: 'That answered it' }))
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(ans.votes).toEqual(['billing-where'])
      expect(getDraft('question')).toBeNull()             // answered: nothing is kept
    })
  })

  it('Send ignores them: the report goes as written', async () => {
    render(<ReportPanel answers onClose={() => {}} />)
    type('My chart is not loading')
    await shown()
    fireEvent.click(screen.getByRole('button', { name: /^Send/ }))
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    expect(JSON.parse(posts()[0][1].body).message).toBe('My chart is not loading')
    expect(ans.votes).toEqual([])
    expect(answers()).toBeNull()
  })
})

describe('putting them away', () => {
  it('"Hide these answers" takes them off for this panel and puts focus back in the box', async () => {
    render(<ReportPanel answers onClose={() => {}} />)
    type('My chart is not loading')
    const region = await shown()
    fireEvent.click(within(region).getByRole('button', { name: 'Hide these answers' }))
    expect(answers()).toBeNull()
    expect(document.activeElement).toBe(box())
    type('My chart is still not loading at all')
    await settle()
    expect(answers()).toBeNull()
  })

  it('the head folds them to one line and brings them back', async () => {
    render(<ReportPanel answers onClose={() => {}} />)
    type('My chart is not loading')
    const region = await shown()
    const head = within(region).getByRole('button', { name: /This might answer it/ })
    fireEvent.click(head)
    expect(head.getAttribute('aria-expanded')).toBe('false')
    expect(rows()).toEqual([])
    fireEvent.click(head)
    expect(rows()).toEqual(['chart-blank', 'chart-slow'])
  })
})

describe('on a phone', () => {
  it('with the keyboard up there is room for one line: folded, with how many; pressing it opens them', async () => {
    narrow()
    keyboardUp(380)
    render(<ReportPanel answers onClose={() => {}} />)
    type('My chart is not loading')
    const region = await shown()
    const head = within(region).getByRole('button', { name: /This might answer it/ })
    expect(head.getAttribute('aria-expanded')).toBe('false')
    expect(head.textContent).toContain('2')
    expect(rows()).toEqual([])
    fireEvent.click(head)
    expect(rows()).toEqual(['chart-blank', 'chart-slow'])
  })

  it('with no keyboard over the sheet they start open, as on the card', async () => {
    narrow()
    keyboardUp(820)
    render(<ReportPanel answers onClose={() => {}} />)
    type('My chart is not loading')
    await shown()
    expect(rows()).toEqual(['chart-blank', 'chart-slow'])
  })
})
