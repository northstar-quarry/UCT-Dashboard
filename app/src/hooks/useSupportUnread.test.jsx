// The count of support replies a member has not read (useSupportUnread.js): one request and one cached answer for
// every surface that shows it, the words built from it, and the sign-out that forgets the Support page's kept words.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import useSupportUnread, {
  ADMIN_SUPPORT_DRAFTS_STORE_NAME, SIGNED_OUT_EVENT, SUPPORT_DRAFTS_STORE_NAME, SUPPORT_UNREAD_KEY, newReplyWords, withNewReplies,
} from './useSupportUnread'
import * as drafts from '../pages/support/supportDrafts'
import * as ownerDrafts from '../components/admin/supportDrafts'

let count
let answers

beforeEach(() => {
  window.localStorage.clear()
  count = 2
  answers = () => ({ ok: true, json: async () => ({ count }) })
  globalThis.fetch = vi.fn(async (url) => (String(url) === SUPPORT_UNREAD_KEY ? answers() : { ok: true, json: async () => ({}) }))
})
afterEach(() => { vi.restoreAllMocks() })

const asked = () => globalThis.fetch.mock.calls.filter(([url]) => String(url) === SUPPORT_UNREAD_KEY).length
function Shows({ id, enabled = true }) {
  return <output data-testid={id}>{useSupportUnread(enabled)}</output>
}
// the app's own SWR settings for what matters here (App.jsx SWR_CONFIG: one request per key inside 8 s)
const App = ({ children }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 8000 }}>{children}</SWRConfig>

describe('useSupportUnread', () => {
  it('gives the server\'s count', async () => {
    render(<App><Shows id="one" /></App>)
    await waitFor(() => expect(screen.getByTestId('one').textContent).toBe('2'))
  })

  it('⛔ three readers of the hook share ONE request and one answer (as the sidebar, the phone menu and the phone top bar do)', async () => {
    render(<App><Shows id="sidebar" /><Shows id="menu" /><Shows id="topbar" /></App>)
    await waitFor(() => expect(screen.getByTestId('topbar').textContent).toBe('2'))
    expect(['sidebar', 'menu'].map((id) => screen.getByTestId(id).textContent)).toEqual(['2', '2'])
    expect(asked()).toBe(1)
  })

  it('asks for nothing while it is switched off (nobody signed in), and says 0', async () => {
    render(<App><Shows id="off" enabled={false} /></App>)
    await Promise.resolve()
    expect(screen.getByTestId('off').textContent).toBe('0')
    expect(asked()).toBe(0)
  })

  it('a server that refuses is 0, not an error on screen', async () => {
    answers = () => ({ ok: false, status: 500, json: async () => ({}) })
    render(<App><Shows id="one" /></App>)
    await waitFor(() => expect(asked()).toBe(1))
    expect(screen.getByTestId('one').textContent).toBe('0')
  })
})

describe('the words made from the count', () => {
  it('newReplyWords', () => {
    expect(newReplyWords(1)).toBe('1 new reply')
    expect(newReplyWords(3)).toBe('3 new replies')
    expect([0, -1, null, undefined, 'x', NaN].map(newReplyWords)).toEqual(['', '', '', '', '', ''])
  })

  it('withNewReplies puts them after a control\'s name, and leaves the name alone when nothing is unread', () => {
    expect(withNewReplies('Support', 1)).toBe('Support, 1 new reply')
    expect(withNewReplies('Help', 4)).toBe('Help, 4 new replies')
    expect(withNewReplies('Support', 0)).toBe('Support')
  })
})

describe('a sign-out on any page forgets the words the Support page keeps', () => {
  it('the name of the store and the event are the store\'s own (spelled twice so the store stays out of the first load)', () => {
    expect(SUPPORT_DRAFTS_STORE_NAME).toBe(drafts.SUPPORT_DRAFTS_STORE_NAME)
    expect(SIGNED_OUT_EVENT).toBe(drafts.SIGNED_OUT_EVENT)
    // ... and the owner's inbox drafts, which live in the Admin page's own chunk
    expect(ADMIN_SUPPORT_DRAFTS_STORE_NAME).toBe(ownerDrafts.DRAFTS_KEY)
    expect(SIGNED_OUT_EVENT).toBe(ownerDrafts.SIGNED_OUT_EVENT)
  })

  it('this file does not load the store (it would ride in the first load): the store is only imported by this test', async () => {
    const fs = await import('node:fs')
    const { fileURLToPath } = await import('node:url')
    const source = fs.readFileSync(fileURLToPath(import.meta.url).replace(/\.test\.jsx$/, '.js'), 'utf8')
    expect(source).toContain('SUPPORT_DRAFTS_STORE_NAME')            // non-vacuity: the right file was read
    expect(source).not.toMatch(/from\s+['"][^'"]*supportDrafts['"]|import\(/)
  })

  it('the event removes the kept words', () => {
    window.localStorage.setItem(SUPPORT_DRAFTS_STORE_NAME, JSON.stringify({ v: 1, owner: 'u1', form: null, replies: { t1: { text: 'Still frozen', at: Date.now() } } }))
    window.localStorage.setItem('uct.somethingElse', 'kept')
    window.dispatchEvent(new Event(SIGNED_OUT_EVENT))
    expect(window.localStorage.getItem(SUPPORT_DRAFTS_STORE_NAME)).toBeNull()
    expect(window.localStorage.getItem('uct.somethingElse')).toBe('kept')   // and nothing else
  })

  it('the event removes the owner\'s inbox drafts too, on a page that never opened Admin', () => {
    window.localStorage.setItem(ADMIN_SUPPORT_DRAFTS_STORE_NAME, JSON.stringify({ owner: 'a1', drafts: { t1: { text: 'On it', mode: 'reply', outcome: '', at: Date.now() } } }))
    window.dispatchEvent(new Event(SIGNED_OUT_EVENT))
    expect(window.localStorage.getItem(ADMIN_SUPPORT_DRAFTS_STORE_NAME)).toBeNull()
  })
})
