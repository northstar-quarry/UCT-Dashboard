// Beside one of the owner's replies: what happened to its email, and "Send the email again" (ReplyEmailLine.jsx).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import ReplyEmailLine, {
  EMAILED, EMAIL_AGAIN, EMAIL_FAILED, EMAIL_PENDING, EMAIL_QUIET, EMAIL_SENDING, EMAIL_STILL_FAILED, EMAIL_UNKNOWN, EMAIL_WAIT,
  PENDING_IS_LOST_MS, PENDING_STANDS_MS,
} from './ReplyEmailLine'

// An em dash or an en dash: a pause is a comma, a colon or a full stop on these screens.
const DASH = new RegExp('[' + String.fromCharCode(0x2014, 0x2013) + ']')

let posts
let answer
beforeEach(() => {
  posts = []
  answer = () => ({ ok: true, status: 200, json: async () => ({ email: 'sent' }) })
  global.fetch = vi.fn(async (url, init) => { posts.push({ url: String(url), method: init?.method }); return answer() })
})
afterEach(() => { vi.restoreAllMocks() })

const line = (email, props = {}) => render(<ReplyEmailLine ticketId="t1" message={{ id: 'm3', sender_role: 'admin', email }} {...props} />)

describe('what it says', () => {
  it('the words, with no dash and no developer word in them', () => {
    expect(EMAILED).toBe('Emailed')
    expect(EMAIL_FAILED).toBe('The email didn’t go.')
    expect(EMAIL_QUIET).toBe('No email was sent for this one.')
    expect(EMAIL_AGAIN).toBe('Send the email again')
    for (const words of [EMAILED, EMAIL_FAILED, EMAIL_QUIET, EMAIL_AGAIN, EMAIL_SENDING, EMAIL_STILL_FAILED, EMAIL_PENDING, EMAIL_WAIT, EMAIL_UNKNOWN]) {
      expect(words).not.toMatch(DASH)
      expect(words).not.toMatch(/ticket|null|payload|status code/i)
    }
  })

  it.each([[undefined], [null], [''], ['queued'], ['m@local.dev'], [0]])('nothing at all for %j (an older server, or nothing was owed)', (email) => {
    const { container } = line(email)
    expect(container).toBeEmptyDOMElement()
  })

  it('sent: "Emailed", and no button', () => {
    const { container } = line('sent')
    expect(container.textContent).toBe('Emailed')
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('failed: says so, with the button', () => {
    const { container } = line('failed')
    expect(container.querySelector('[data-reply-email="failed"]')).not.toBeNull()
    expect(screen.getByText(EMAIL_FAILED)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: EMAIL_AGAIN })).toBeInTheDocument()
  })

  it('quiet: a quiet line, with the same button', () => {
    const { container } = line('quiet')
    expect(container.querySelector('[data-reply-email="quiet"]')).not.toBeNull()
    expect(screen.getByText(EMAIL_QUIET)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: EMAIL_AGAIN })).toBeInTheDocument()
  })
})

describe('"Send the email again"', () => {
  it('posts to that reply\'s own route, says it is sending, then "Emailed"', async () => {
    let finish
    answer = () => new Promise(resolve => { finish = () => resolve({ ok: true, status: 200, json: async () => ({ email: 'sent' }) }) })
    const onChanged = vi.fn()
    line('failed', { onChanged })
    fireEvent.click(screen.getByRole('button', { name: EMAIL_AGAIN }))
    expect(posts).toEqual([{ url: '/api/auth/admin/tickets/t1/messages/m3/email', method: 'POST' }])
    const busy = screen.getByRole('button', { name: EMAIL_SENDING })
    expect(busy).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(busy)                                    // a second press while it is out sends nothing more
    expect(posts).toHaveLength(1)
    finish()
    expect(await screen.findByText(EMAILED)).toBeInTheDocument()
    expect(screen.getByRole('status').textContent).toBe(EMAILED)
    expect(screen.queryByRole('button')).toBeNull()
    expect(onChanged).toHaveBeenCalledTimes(1)
  })

  it('the server says it failed again: it says so in other words, and the button is back', async () => {
    answer = () => ({ ok: true, status: 200, json: async () => ({ email: 'failed' }) })
    line('failed')
    fireEvent.click(screen.getByRole('button', { name: EMAIL_AGAIN }))
    expect(await screen.findByText(EMAIL_STILL_FAILED)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: EMAIL_AGAIN })).not.toHaveAttribute('aria-disabled')
    expect(screen.queryByText(EMAILED)).toBeNull()
  })

  it.each([[409], [500], [401]])('a refusal (%i) is not "Emailed"', async (status) => {
    answer = () => ({ ok: false, status, json: async () => ({ detail: 'no' }) })
    line('quiet')
    fireEvent.click(screen.getByRole('button', { name: EMAIL_AGAIN }))
    expect(await screen.findByText(EMAIL_STILL_FAILED)).toBeInTheDocument()
    expect(screen.queryByText(EMAILED)).toBeNull()
  })

  it('no answer at all is not "Emailed" either, and it can be pressed again', async () => {
    answer = () => Promise.reject(new Error('offline'))
    line('failed')
    fireEvent.click(screen.getByRole('button', { name: EMAIL_AGAIN }))
    expect(await screen.findByText(EMAIL_STILL_FAILED)).toBeInTheDocument()
    answer = () => ({ ok: true, status: 200, json: async () => ({ email: 'sent' }) })
    fireEvent.click(screen.getByRole('button', { name: EMAIL_AGAIN }))
    expect(await screen.findByText(EMAILED)).toBeInTheDocument()
    expect(posts).toHaveLength(2)
  })

  it('when the conversation is read again and says it was sent, the line follows', async () => {
    answer = () => ({ ok: true, status: 200, json: async () => ({ email: 'failed' }) })
    const { rerender } = line('failed')
    fireEvent.click(screen.getByRole('button', { name: EMAIL_AGAIN }))
    await screen.findByText(EMAIL_STILL_FAILED)
    rerender(<ReplyEmailLine ticketId="t1" message={{ id: 'm3', sender_role: 'admin', email: 'sent' }} />)
    await waitFor(() => expect(screen.getByText(EMAILED)).toBeInTheDocument())
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('a send that is still on its way', () => {
  it('pending: it says so, and there is no button (a second send is how a member gets the same email twice)', () => {
    const { container } = line('pending')
    expect(container.querySelector('[data-reply-email="pending"]')).not.toBeNull()
    expect(screen.getByRole('status').textContent).toBe(EMAIL_PENDING)
    expect(screen.queryByRole('button')).toBeNull()
  })

  const stampAgo = (ms) => new Date(Date.now() - ms).toISOString().slice(0, 19).replace('T', ' ')
  const written = (email, ago) => render(<ReplyEmailLine ticketId="t1" message={{ id: 'm3', sender_role: 'admin', email, created_at: stampAgo(ago) }} />)

  it('a reply written a moment ago that is on its way has no button', () => {
    written('pending', 20000)
    expect(screen.getByRole('status').textContent).toBe(EMAIL_PENDING)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('⛔ one that has said so for minutes (the server restarted under its send): nobody can tell, it says so, and the button is back', async () => {
    const { container } = written('pending', PENDING_IS_LOST_MS + 60000)
    expect(container.querySelector('[data-reply-email="unknown"]')).not.toBeNull()
    expect(screen.getByText(EMAIL_UNKNOWN)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: EMAIL_AGAIN }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(EMAILED))
    expect(posts).toEqual([{ url: '/api/auth/admin/tickets/t1/messages/m3/email', method: 'POST' }])
  })

  it('... and if a send of it is in fact still going, the server says so and the line goes back to "on its way"', async () => {
    answer = () => ({ ok: false, status: 409, json: async () => ({ detail: 'email_still_sending' }) })
    written('pending', PENDING_IS_LOST_MS + 60000)
    fireEvent.click(screen.getByRole('button', { name: EMAIL_AGAIN }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(EMAIL_PENDING))
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('an old reply whose email went, failed or was held back reads as it always did', () => {
    expect(written('sent', 86400000).container.textContent).toBe(EMAILED)
    cleanup()
    written('failed', 86400000)
    expect(screen.getByText(EMAIL_FAILED)).toBeInTheDocument()
  })

  it.each([
    ['the press itself is still on its way', () => ({ ok: true, status: 200, json: async () => ({ email: 'pending' }) })],
    ['another send for this reply is still running (409)', () => ({ ok: false, status: 409, json: async () => ({ detail: 'email_still_sending' }) })],
  ])('%s: the button goes, the line says it is on its way, and focus stays on the line', async (_name, how) => {
    answer = how
    line('failed')
    const button = screen.getByRole('button', { name: EMAIL_AGAIN })
    button.focus()
    fireEvent.click(button)
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(EMAIL_PENDING))
    expect(screen.queryByRole('button')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('status'))
  })

  it('with nothing new from the conversation, "still on its way" stands for half a minute and no longer', async () => {
    vi.useFakeTimers()
    try {
      answer = () => ({ ok: true, status: 200, json: async () => ({ email: 'pending' }) })
      line('failed')
      fireEvent.click(screen.getByRole('button', { name: EMAIL_AGAIN }))
      await act(async () => { await vi.advanceTimersByTimeAsync(10) })
      expect(screen.getByRole('status').textContent).toBe(EMAIL_PENDING)
      await act(async () => { await vi.advanceTimersByTimeAsync(PENDING_STANDS_MS - 1000) })
      expect(screen.getByRole('status').textContent).toBe(EMAIL_PENDING)
      await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
      expect(screen.getByText(EMAIL_FAILED)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: EMAIL_AGAIN })).toBeInTheDocument()
    } finally { vi.useRealTimers() }
  })

  it('once the conversation says how it ended, the line follows: sent, or failed with the button back', async () => {
    answer = () => ({ ok: true, status: 200, json: async () => ({ email: 'pending' }) })
    const view = line('failed')
    fireEvent.click(screen.getByRole('button', { name: EMAIL_AGAIN }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(EMAIL_PENDING))
    view.rerender(<ReplyEmailLine ticketId="t1" message={{ id: 'm3', sender_role: 'admin', email: 'pending' }} />)
    expect(screen.getByRole('status').textContent).toBe(EMAIL_PENDING)
    view.rerender(<ReplyEmailLine ticketId="t1" message={{ id: 'm3', sender_role: 'admin', email: 'failed' }} />)
    expect(screen.getByText(EMAIL_FAILED)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: EMAIL_AGAIN })).toBeInTheDocument()
    view.rerender(<ReplyEmailLine ticketId="t1" message={{ id: 'm3', sender_role: 'admin', email: 'sent' }} />)
    expect(view.container.textContent).toBe(EMAILED)
  })
})

describe('where focus goes, and a press the server did not try', () => {
  it('⛔ after a press that worked the button is gone: focus is on "Emailed", inside the drawer, never on the page behind', async () => {
    line('failed')
    const button = screen.getByRole('button', { name: EMAIL_AGAIN })
    button.focus()
    fireEvent.click(button)
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(EMAILED))
    expect(document.activeElement).toBe(screen.getByRole('status'))
    expect(document.activeElement).not.toBe(document.body)
  })

  it('a reply that was emailed all along takes no focus when it is drawn', () => {
    line('sent')
    expect(document.activeElement).toBe(document.body)
  })

  it('too many presses in a minute (429): it says to wait, not that the email failed again', async () => {
    answer = () => ({ ok: false, status: 429, json: async () => ({ detail: 'Too many requests' }) })
    line('failed')
    fireEvent.click(screen.getByRole('button', { name: EMAIL_AGAIN }))
    await waitFor(() => expect(screen.getByText(EMAIL_WAIT)).toBeInTheDocument())
    expect(screen.queryByText(EMAIL_STILL_FAILED)).toBeNull()
    expect(screen.getByRole('button', { name: EMAIL_AGAIN })).toBeInTheDocument()
  })
})
