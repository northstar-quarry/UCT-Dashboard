// "Notice to members" (2026-12-26): one line the owner posts when something is wrong. It goes up when he presses
// Post and at no other time; it says when it clears itself; "Take down" removes it at once.
import { StrictMode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const swr = vi.hoisted(() => ({ mutated: [] }))
vi.mock('swr', async (orig) => ({ ...(await orig()), mutate: (key) => { swr.mutated.push(key); return Promise.resolve() } }))

import MemberNotice from './MemberNotice'
import { NOTICE_URL, clearsIn } from './memberNoticeCopy'

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
/** A server-style stamp (UTC, no zone) this many minutes from now. */
const stamp = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString().slice(0, 19).replace('T', ' ')

let notice
let calls
let refuse          // { POST?: status | [status, body], DELETE?: status }
beforeEach(() => {
  notice = null
  calls = []
  refuse = {}
  swr.mutated = []
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase()
    calls.push({ method, url, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined })
    if (url !== NOTICE_URL) return json({}, 404)
    const no = refuse[method]
    if (no) return Array.isArray(no) ? json(no[1], no[0]) : json({}, no)
    if (method === 'POST') {
      notice = { text: calls.at(-1).body.text, posted_at: stamp(0), expires_at: stamp(24 * 60) }
      return json({ notice })
    }
    if (method === 'DELETE') { notice = null; return json({ ok: true }) }
    return json({ notice, hours: 24, max: 160 })
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const card = () => document.querySelector('[data-member-notice]')
const input = () => screen.getByRole('textbox', { name: /New notice|Replace it with/ })
const type = (text) => fireEvent.change(input(), { target: { value: text } })
const button = (name) => within(card()).getByRole('button', { name })
const loaded = () => screen.findByText(/No notice is showing\.|Showing now\./)
const writes = () => calls.filter((c) => c.method !== 'GET')

describe('the card', () => {
  it('says what the notice is for, where members see it, and when it clears itself', async () => {
    render(<MemberNotice />)
    await loaded()
    expect(screen.getByRole('heading', { name: 'Notice to members' })).toBeTruthy()
    expect(card().textContent).toContain('One line every member sees at the top of the Help menu, above the report box and on the Support page.')
    expect(card().textContent).toContain('It clears itself after 24 hours.')
    // the line rides the status board, which needs no sign-in: the owner is told before writing one
    expect(card().textContent).toContain('It can be read without signing in, like a status page, so write nothing here that is not for everyone.')
    expect(screen.getByText('No notice is showing.')).toBeTruthy()
  })

  it('opening it posts nothing: a notice goes up only when Post is pressed', async () => {
    render(<MemberNotice />)
    await loaded()
    type('Charts are slow right now. We are on it.')
    expect(writes()).toEqual([])
    expect(swr.mutated).toEqual([])
  })

  it('counts what is typed against the limit, and stops at it', async () => {
    render(<MemberNotice />)
    await loaded()
    expect(input().maxLength).toBe(160)
    type('Charts   are   slow.')
    expect(screen.getByText('16 of 160')).toBeTruthy()       // counted as it will be stored: single spaces
  })

  it('Post is off until there are a few letters', async () => {
    render(<MemberNotice />)
    await loaded()
    expect(button('Post').disabled).toBe(true)
    type('ab')
    expect(button('Post').disabled).toBe(true)
    type('abc')
    expect(button('Post').disabled).toBe(false)
  })
})

// The app runs inside React's strict mode, which in development mounts every component, tears it down and mounts it
// again. Seen on the real screen (2026-12-26): the card then believed it was gone, so Post stayed on "Posting…" and
// the notice it had just put up never showed in the card.
describe('inside strict mode (how the app mounts it)', () => {
  it('Post still ends: the notice shows as live and the button comes back', async () => {
    render(<StrictMode><MemberNotice /></StrictMode>)
    await loaded()
    type('Charts are slow right now. We are on it.')
    fireEvent.click(button('Post'))
    await waitFor(() => expect(document.querySelector('[data-member-notice-live]')).toBeTruthy())
    expect(screen.getByText('Posted. Members see it now.')).toBeTruthy()
    expect(button('Replace').textContent).toBe('Replace')
    fireEvent.click(button('Take down'))
    await waitFor(() => expect(screen.getByText('Taken down.')).toBeTruthy())
    expect(document.querySelector('[data-member-notice-live]')).toBeNull()
    expect(button('Post').textContent).toBe('Post')
  })
})

describe('posting', () => {
  it('Post sends the line with single spaces, shows it as live, empties the box, and tells the member-facing status to read again', async () => {
    render(<MemberNotice />)
    await loaded()
    type('  Charts   are slow right now.  We are on it. ')
    fireEvent.click(button('Post'))
    const live = await waitFor(() => { const el = document.querySelector('[data-member-notice-live]'); expect(el).toBeTruthy(); return el })
    expect(writes()).toEqual([{ method: 'POST', url: NOTICE_URL, body: { text: 'Charts are slow right now. We are on it.' } }])
    expect(within(live).getByText('Charts are slow right now. We are on it.')).toBeTruthy()
    expect(live.textContent).toMatch(/Showing now\. Posted .+, clears itself in 24 hours\./)
    expect(input().value).toBe('')
    expect(screen.getByRole('status').textContent).toBe('Posted. Members see it now.')
    expect(swr.mutated).toEqual(['/api/support/status'])
  })

  it('Enter in the box posts too', async () => {
    render(<MemberNotice />)
    await loaded()
    type('Alerts are delayed.')
    fireEvent.submit(input().closest('form'))
    await waitFor(() => expect(writes()).toHaveLength(1))
  })

  it('with a notice showing, the box replaces it', async () => {
    notice = { text: 'Old line.', posted_at: stamp(-30), expires_at: stamp(23 * 60) }
    render(<MemberNotice />)
    await loaded()
    expect(within(document.querySelector('[data-member-notice-live]')).getByText('Old line.')).toBeTruthy()
    type('New line.')
    fireEvent.click(button('Replace'))
    await waitFor(() => expect(within(document.querySelector('[data-member-notice-live]')).getByText('New line.')).toBeTruthy())
  })

  it('a post that fails says so as an alert, keeps the words, and tells nobody to read again', async () => {
    refuse.POST = 500
    render(<MemberNotice />)
    await loaded()
    type('Charts are slow.')
    fireEvent.click(button('Post'))
    expect((await screen.findByRole('alert')).textContent).toBe('It didn’t post. Try again.')
    expect(input().value).toBe('Charts are slow.')
    expect(swr.mutated).toEqual([])
    expect(document.querySelector('[data-member-notice-live]')).toBeNull()
  })

  it('the server’s own reason is said when it gives one', async () => {
    refuse.POST = [400, { detail: 'A notice is one line of 3 to 160 characters' }]
    render(<MemberNotice />)
    await loaded()
    type('Charts are slow.')
    fireEvent.click(button('Post'))
    expect((await screen.findByRole('alert')).textContent).toBe('A notice is one line of 3 to 160 characters.')
  })

  it('an account that may not post is told so', async () => {
    refuse.POST = 403
    render(<MemberNotice />)
    await loaded()
    type('Charts are slow.')
    fireEvent.click(button('Post'))
    expect((await screen.findByRole('alert')).textContent).toBe('This account can’t post a notice.')
  })
})

describe('taking it down', () => {
  beforeEach(() => { notice = { text: 'Charts are slow.', posted_at: stamp(-60), expires_at: stamp(23 * 60) } })

  it('"Take down" removes it at once, says so, puts focus in the box, and tells the status to read again', async () => {
    render(<MemberNotice />)
    await loaded()
    fireEvent.click(button('Take down'))
    expect(await screen.findByText('No notice is showing.')).toBeTruthy()
    expect(writes()).toEqual([{ method: 'DELETE', url: NOTICE_URL, body: undefined }])
    expect(screen.getByRole('status').textContent).toBe('Taken down.')
    expect(document.activeElement).toBe(input())
    expect(swr.mutated).toEqual(['/api/support/status'])
  })

  it('one that does not come down says so, and stays showing', async () => {
    refuse.DELETE = 500
    render(<MemberNotice />)
    await loaded()
    fireEvent.click(button('Take down'))
    expect((await screen.findByRole('alert')).textContent).toBe('It didn’t come down. Try again.')
    expect(document.querySelector('[data-member-notice-live]')).toBeTruthy()
    expect(swr.mutated).toEqual([])
  })
})

describe('clearsIn: when it clears itself, in words', () => {
  const now = Date.parse('2026-12-26T12:00:00Z')
  it.each([
    ['2026-12-27 12:00:00', 'in 24 hours'],
    ['2026-12-26 14:10:00', 'in 2 hours'],
    ['2026-12-26 13:29:00', 'in 89 minutes'],
    ['2026-12-26 12:40:00', 'in 40 minutes'],
    ['2026-12-26 12:00:30', 'in a moment'],
    ['2026-12-26 11:00:00', 'in a moment'],
    ['', 'in a moment'],
    ['not a time', 'in a moment'],
  ])('%s -> %s', (expires, words) => {
    expect(clearsIn(expires, now)).toBe(words)
  })
})
