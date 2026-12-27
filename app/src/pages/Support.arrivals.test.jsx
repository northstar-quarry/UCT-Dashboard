// A reply that arrives while its conversation is open, and buttons that stay where focus left them (2026-12-26).
//   · the arrival is said once, politely, to a screen reader;
//   · the page follows it down only for a member who is already at the end; one reading further up keeps their place
//     and gets a small "New reply" button;
//   · a button that is busy says so with aria-disabled and never with `disabled`, so it keeps the keyboard focus.
// Every name and address is made up.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { SWRConfig } from 'swr'
import Support from './Support'
import { AuthContext } from '../context/AuthContext'
import { __resetNotebookFlags } from './journal-2-0/lib/offline/notebookFlags'
import { NEW_REPLY_JUMP, NEW_REPLY_SPOKEN } from '../lib/supportWords'

let ticket
let messages
let posts
let hold            // a POST whose address ends with this waits for letGo()
let letGo
let ticks           // the conversation's 5-second look for something new, run by hand
let scrolls         // every scrollIntoView the page asked for: { el, opts }
let lessMotion

beforeEach(() => {
  __resetNotebookFlags()
  window.localStorage.clear()
  posts = []
  hold = ''
  letGo = () => {}
  ticks = []
  scrolls = []
  lessMotion = false
  ticket = { id: 't1', public_no: 1042, kind: 'problem', subject: 'Chart froze', status: 'in_progress', status_word: 'We replied',
    category: 'bug', created_at: '2026-12-10 10:00:00', updated_at: '2026-12-10 11:00:00', admin_seen_at: null, rating: null }
  messages = [
    { id: 'm1', sender_role: 'user', message: 'It froze', created_at: '2026-12-10 10:00:00' },
    { id: 'm2', sender_role: 'admin', message: 'Looking at it now', created_at: '2026-12-10 11:00:00' },
  ]
  // jsdom scrolls nothing: the call is what is checked
  Element.prototype.scrollIntoView = function scrollIntoView(opts) { scrolls.push({ el: this, opts }) }
  window.matchMedia = (query) => ({
    matches: lessMotion && /prefers-reduced-motion/.test(query), media: query, onchange: null,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent() { return false },
  })
  const realInterval = globalThis.setInterval
  vi.spyOn(globalThis, 'setInterval').mockImplementation((fn, ms, ...rest) => {
    if (ms !== 5000) return realInterval(fn, ms, ...rest)
    ticks.push(fn)
    return realInterval(() => {}, 2 ** 30)       // a real id, so the page's clearInterval has something to clear
  })
  globalThis.fetch = vi.fn(async (url, init) => {
    const u = String(url)
    if (init?.method === 'POST') {
      posts.push({ url: u, body: typeof init.body === 'string' ? JSON.parse(init.body) : null })
      if (hold && u.endsWith(hold)) await new Promise((resolve) => { letGo = resolve })
      if (u.endsWith('/messages')) {
        messages = [...messages, { id: `m${messages.length + 1}`, sender_role: 'user', message: JSON.parse(init.body).message, created_at: '2026-12-10 12:00:00' }]
        return { ok: true, status: 200, json: async () => ({ id: `m${messages.length}` }) }
      }
      if (u.endsWith('/resolve')) ticket = { ...ticket, status: 'resolved', resolved_by: 'member' }
      if (u === '/api/auth/tickets') return { ok: true, status: 200, json: async () => ({ id: 't1', message_id: 'm1' }) }
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }
    if (u === '/api/auth/support/response-time') return { ok: true, json: async () => ({ median_minutes: null, sample: 0 }) }
    if (u === '/api/auth/tickets/t1') return { ok: true, status: 200, json: async () => ({ ticket, messages }) }
    if (u === '/api/auth/tickets/t1/attachments') return { ok: true, json: async () => ({ attachments: [] }) }
    if (u === '/api/auth/tickets/t1/recording') return { ok: true, json: async () => ({ recording: null }) }
    if (u === '/api/auth/tickets') return { ok: true, json: async () => [] }
    if (u === '/api/auth/faq-votes') return { ok: true, json: async () => ({ votes: [] }) }
    if (u === '/api/support/status') return { ok: true, json: async () => ({ status: 'operational', components: [] }) }
    return { ok: true, json: async () => ({}) }
  })
})
afterEach(() => {
  __resetNotebookFlags()
  vi.restoreAllMocks()
  delete Element.prototype.scrollIntoView
})

function open(entry = '/support?t=t1') {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <AuthContext.Provider value={{ user: { id: 'u1', email: 'm@local.dev' }, plan: 'pro', isPaid: true }}>
        <MemoryRouter initialEntries={[entry]}>
          <Routes><Route path="/support" element={<Support />} /></Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    </SWRConfig>,
  )
}
const spoken = () => document.querySelector('[data-new-reply-spoken]')
const jump = () => document.querySelector('[data-new-reply-jump]')
const end = () => document.querySelector('[data-messages-end]')
const list = () => screen.getByRole('list', { name: 'Messages' })
/** The page's own look for something new (every 5 s while the conversation is open), now. */
const look = async () => { await act(async () => { ticks.forEach((fn) => fn()) }) }
/** We reply. */
const weReply = (text, id = `m${messages.length + 1}`) => {
  messages = [...messages, { id, sender_role: 'admin', message: text, created_at: '2026-12-10 12:30:00' }]
}
/** The member has scrolled up: the end of the conversation is far below the bottom of the screen. */
const readingFurtherUp = () => { end().getBoundingClientRect = () => ({ top: 5000, bottom: 5000, left: 0, right: 0, width: 0, height: 0 }) }
/** ...and has scrolled back down to it. */
const backAtTheEnd = () => { end().getBoundingClientRect = () => ({ top: 400, bottom: 400, left: 0, right: 0, width: 0, height: 0 }) }
// Opening scrolls once, to the latest message. That is waited for and then set aside, so it is never mistaken for a later one.
const opened = async () => {
  await screen.findByText('Looking at it now')
  await waitFor(() => expect(scrolls).toHaveLength(1))
  scrolls.length = 0
}

describe('a reply arrives while the conversation is open', () => {
  it('the line for a screen reader is there from the start, polite and empty: opening a conversation announces nothing', async () => {
    open()
    await screen.findByText('Looking at it now')
    expect(spoken().getAttribute('role')).toBe('status')
    expect(spoken().getAttribute('aria-live')).toBe('polite')
    expect(spoken().textContent).toBe('')
    expect(jump()).toBeNull()
    // it opens at its latest message
    await waitFor(() => expect(scrolls.map((s) => s.el)).toEqual([end()]))
  })

  it('a member at the end: it is announced, and the page follows it down; no button', async () => {
    open()
    await opened()
    weReply('Fixed, try now')
    await look()
    expect(await screen.findByText('Fixed, try now')).toBeInTheDocument()
    expect(NEW_REPLY_SPOKEN).toBe('New reply from support')
    await waitFor(() => expect(spoken().textContent).toBe(NEW_REPLY_SPOKEN))
    expect(scrolls).toEqual([{ el: end(), opts: { behavior: 'smooth', block: 'nearest' } }])
    expect(jump()).toBeNull()
  })

  it('⛔ a member reading further up keeps their place: nothing scrolls, and a "New reply" button appears', async () => {
    open()
    await opened()
    readingFurtherUp()
    weReply('Fixed, try now')
    await look()
    await screen.findByText('Fixed, try now')
    await waitFor(() => expect(jump()).not.toBeNull())
    expect(jump().textContent).toBe(NEW_REPLY_JUMP)
    expect(NEW_REPLY_JUMP).toBe('New reply')
    expect(jump().tagName).toBe('BUTTON')
    expect(scrolls).toEqual([])                                  // the page did not move under them
    expect(spoken().textContent).toBe(NEW_REPLY_SPOKEN)          // and it is still announced
  })

  it('the button goes to the first new message, then leaves, and focus goes to the messages (never to the page)', async () => {
    open()
    await opened()
    readingFurtherUp()
    weReply('Fixed, try now', 'm3')
    await look()
    await waitFor(() => expect(jump()).not.toBeNull())
    weReply('One more thing', 'm4')                              // a second one before the member looked
    await look()
    await screen.findByText('One more thing')
    jump().focus()
    fireEvent.click(jump())
    expect(scrolls).toHaveLength(1)
    expect(scrolls[0].el).toBe(screen.getByText('Fixed, try now').closest('li'))   // the FIRST one not yet read
    expect(scrolls[0].opts).toEqual({ behavior: 'smooth', block: 'start' })
    expect(jump()).toBeNull()
    expect(document.activeElement).toBe(list())
  })

  it('the button leaves by itself once the member has scrolled down to the end', async () => {
    open()
    await opened()
    readingFurtherUp()
    weReply('Fixed, try now')
    await look()
    await waitFor(() => expect(jump()).not.toBeNull())
    fireEvent.scroll(window)                                     // still far from the end: it stays
    expect(jump()).not.toBeNull()
    backAtTheEnd()
    fireEvent.scroll(window)
    await waitFor(() => expect(jump()).toBeNull())
  })

  it('⛔ ... and when it held focus as it left, focus is on the messages, never on the page\'s body', async () => {
    open()
    await opened()
    readingFurtherUp()
    weReply('Fixed, try now')
    await look()
    await waitFor(() => expect(jump()).not.toBeNull())
    jump().focus()
    backAtTheEnd()
    fireEvent.scroll(window)
    await waitFor(() => expect(jump()).toBeNull())
    expect(document.activeElement).toBe(list())
  })

  it('the member\'s own reply is followed down wherever they were reading, with no button and nothing announced', async () => {
    open()
    await opened()
    readingFurtherUp()
    fireEvent.change(screen.getByLabelText('Your reply'), { target: { value: 'Any news?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    await screen.findByText('Any news?')
    await waitFor(() => expect(scrolls.map((s) => s.el)).toEqual([end()]))
    expect(jump()).toBeNull()
    expect(spoken().textContent).toBe('')
  })

  // 2026-12-27: we can attach a picture to a reply. It goes up a moment after the reply, so a look can find the
  // reply first and the picture later, with no new message and no change of status in between.
  it('a picture that arrives after its reply: the next look reads the pictures again, and says nothing new', async () => {
    ticket = { ...ticket, attachment_count: 0 }
    open()
    await opened()
    const asked = () => globalThis.fetch.mock.calls.filter(([u]) => String(u) === '/api/auth/tickets/t1/attachments').length
    const before = asked()
    await look()
    expect(asked()).toBe(before)                         // CONTROL: the same count, nothing is read again
    ticket = { ...ticket, attachment_count: 1 }
    await look()
    await waitFor(() => expect(asked()).toBe(before + 1))
    expect(spoken().textContent).toBe('')
    expect(jump()).toBeNull()
  })

  it('CONTROL: a server that sends no count (an older one) never makes the page read again', async () => {
    open()
    await opened()
    const asked = () => globalThis.fetch.mock.calls.filter(([u]) => String(u) === '/api/auth/tickets/t1/attachments').length
    const before = asked()
    await look()
    await look()
    expect(asked()).toBe(before)
  })

  it('a look that finds nothing new changes nothing', async () => {
    open()
    await opened()
    await look()
    await look()
    expect(scrolls).toEqual([])
    expect(spoken().textContent).toBe('')
    expect(jump()).toBeNull()
  })

  it('with less motion asked for, a scroll lands instead of gliding', async () => {
    lessMotion = true
    open()
    await opened()
    weReply('Fixed, try now')
    await look()
    await screen.findByText('Fixed, try now')
    await waitFor(() => expect(scrolls).toHaveLength(1))
    expect(scrolls[0].opts).toEqual({ behavior: 'auto', block: 'nearest' })
  })

  it('the line is taken away again, so the next reply is announced too', async () => {
    open()
    await opened()
    weReply('Fixed, try now')
    await look()
    await waitFor(() => expect(spoken().textContent).toBe(NEW_REPLY_SPOKEN))
    await waitFor(() => expect(spoken().textContent).toBe(''), { timeout: 6000 })
    weReply('One more thing')
    await look()
    await waitFor(() => expect(spoken().textContent).toBe(NEW_REPLY_SPOKEN))
  }, 12000)
})

describe('a button that is busy keeps the focus it holds', () => {
  const busy = (button) => {
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.disabled).toBe(false)                          // never `disabled`: that drops focus to the page
    expect(document.activeElement).toBe(button)
  }
  const press = (button) => { button.focus(); fireEvent.click(button) }

  it('Send reply: not ready while the box is empty (a press sends nothing), ready with words in it', async () => {
    open()
    await opened()
    const send = screen.getByRole('button', { name: 'Send reply' })
    expect(send.getAttribute('aria-disabled')).toBe('true')
    expect(send.disabled).toBe(false)
    press(send)
    expect(posts).toEqual([])
    expect(document.activeElement).toBe(send)
    fireEvent.change(screen.getByLabelText('Your reply'), { target: { value: 'Any news?' } })
    expect(send.hasAttribute('aria-disabled')).toBe(false)
  })

  it('Send reply: while it sends it dims, keeps focus, and a second press sends nothing more', async () => {
    hold = '/messages'
    open()
    await opened()
    fireEvent.change(screen.getByLabelText('Your reply'), { target: { value: 'Any news?' } })
    const send = screen.getByRole('button', { name: 'Send reply' })
    press(send)
    await waitFor(() => expect(send.textContent).toBe('Sending…'))
    busy(send)
    fireEvent.click(send)
    expect(posts).toHaveLength(1)
    await act(async () => { letGo() })
    await screen.findByText('Any news?')
    expect(document.activeElement).toBe(send)
  })

  it('"Yes, it’s solved" keeps focus while it is on its way', async () => {
    hold = '/resolve'
    open()
    await opened()
    const yes = screen.getByRole('button', { name: 'Yes, it’s solved' })
    press(yes)
    await waitFor(() => expect(posts).toHaveLength(1))
    busy(yes)
    fireEvent.click(yes)
    expect(posts).toHaveLength(1)
    await act(async () => { letGo() })
  })

  it('Reopen keeps focus while it is on its way', async () => {
    ticket = { ...ticket, status: 'resolved', status_word: 'Answered', resolved_by: 'member' }
    hold = '/messages'
    open()
    await opened()
    const reopen = screen.getByRole('button', { name: 'Reopen' })
    press(reopen)
    await waitFor(() => expect(posts).toHaveLength(1))
    busy(reopen)
    await act(async () => { letGo() })
  })

  it('Send rating keeps focus while it is on its way', async () => {
    ticket = { ...ticket, status: 'resolved', status_word: 'Answered', resolved_by: 'member' }
    hold = '/rating'
    open()
    await opened()
    fireEvent.click(screen.getByRole('button', { name: 'Not good' }))
    const send = screen.getByRole('button', { name: 'Send rating' })
    press(send)
    await waitFor(() => expect(send.textContent).toBe('Sending…'))
    busy(send)
    fireEvent.click(send)
    expect(posts.filter((p) => p.url.endsWith('/rating'))).toHaveLength(1)
    await act(async () => { letGo() })
  })

  it('Send to support: an early press sends nothing and lands on the box that is still empty', async () => {
    open('/support?view=new')
    const send = screen.getByRole('button', { name: 'Send to support' })
    expect(send.getAttribute('aria-disabled')).toBe('true')
    expect(send.disabled).toBe(false)
    press(send)
    expect(posts).toEqual([])
    expect(document.activeElement).toBe(screen.getByLabelText('Subject'))
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Chart froze' } })
    press(send)
    expect(posts).toEqual([])
    expect(document.activeElement).toBe(screen.getByLabelText('Message'))
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'It froze at the open.' } })
    expect(send.hasAttribute('aria-disabled')).toBe(false)
  })

  it('Send to support: while it sends it dims and keeps focus', async () => {
    hold = '/api/auth/tickets'
    open('/support?view=new')
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Chart froze' } })
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'It froze at the open.' } })
    const send = screen.getByRole('button', { name: 'Send to support' })
    press(send)
    await waitFor(() => expect(send.textContent).toBe('Sending…'))
    busy(send)
    fireEvent.click(send)
    expect(posts).toHaveLength(1)
    await act(async () => { letGo() })
  })

  it('the page\'s source has no `disabled` attribute on a button left', () => {
    const source = fs.readFileSync(fileURLToPath(import.meta.url).replace(/Support\.arrivals\.test\.jsx$/, 'Support.jsx'), 'utf8')
    const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
    expect(code).toMatch(/aria-disabled=\{/)                      // non-vacuity: the file was read
    expect(code.match(/[\s{]disabled=\{/g) || []).toEqual([])
  })

  it('the dimmed look follows aria-disabled, and a dimmed button shows no hover or press', () => {
    const css = fs.readFileSync(fileURLToPath(import.meta.url).replace(/Support\.arrivals\.test\.jsx$/, 'Support.module.css'), 'utf8')
    expect(css).toMatch(/\.btn\[aria-disabled='true'\], \.btnPrimary\[aria-disabled='true'\] \{ opacity: \.45; cursor: default; \}/)
    expect(css).toMatch(/\.btn:hover:not\(:disabled\):not\(\[aria-disabled='true'\]\)/)
    expect(css).toMatch(/\.btnPrimary:active:not\(:disabled\):not\(\[aria-disabled='true'\]\)/)
  })
})

describe('"New reply", the look', () => {
  const css = fs.readFileSync(fileURLToPath(import.meta.url).replace(/Support\.arrivals\.test\.jsx$/, 'Support.module.css'), 'utf8')
  const touch = css.slice(css.lastIndexOf('@media (max-width: 1024px)'))

  it('is a full touch target on touch sizes, and a message it scrolls to lands below the app\'s fixed top bar', () => {
    expect(touch).toMatch(/\.jumpBtn \{ min-height: var\(--tap-min, 44px\); \}|, \.jumpBtn \{ min-height: var\(--tap-min, 44px\); \}/)
    expect(touch).toMatch(/\.msg \{ scroll-margin-top: calc\(var\(--mobile-topbar-h, 0px\) \+ env\(safe-area-inset-top, 0px\) \+ 12px\); \}/)
  })

  it('takes no room of its own (the conversation does not move when it appears) and carries the one gold mark', () => {
    expect(css).toMatch(/\.jumpWrap \{[^}]*position: sticky;[^}]*height: 0;/)
    expect(css).toMatch(/\.jumpBtn::before \{[^}]*background: var\(--ut-gold\);/)
  })
})
