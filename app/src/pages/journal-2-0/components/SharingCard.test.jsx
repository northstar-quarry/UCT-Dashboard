import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SharingCard from './SharingCard'
import { __resetNotebookFlags, latchNotebookFlags } from '../lib/offline/notebookFlags'
import { SHARE_LINKS_ENDPOINT } from '../lib/noteShareLink'
import { PUBLISH_ENDPOINT } from '../lib/notePublishLink'

// Settings → Sharing & publishing (wave 8: seam S8-5's stub, filled by lane 8B).
//
// ⛔ DARK MEANS ABSENT. Both gates (J2_SHARE_LINKS_ENABLED, NOTEBOOK_PUBLISH_ENABLED) stay
// off until the owner's legal sign-off (ruling D-B9), so for every member today this card
// renders NOTHING — and a tab that has not heard from the server yet (nothing latched) is
// treated as off, never as on.
// ⛔ COPY CONTRACT: every row's text and every confirmation is asserted as RENDERED TEXT.

const SHARE = { kind: 'share', token: 'tok1', noteId: 'n1', title: 'March AMD post-mortem',
  createdAt: '2026-09-01T12:00:00Z', expiresAt: '2026-10-01T12:00:00Z', state: 'active' }
const EXPIRED_SHARE = { kind: 'share', token: 'tok2', noteId: 'n2', title: 'Old idea',
  createdAt: '2026-08-01T12:00:00Z', expiresAt: '2026-08-08T12:00:00Z', state: 'expired' }
const NOTE_PUB = { slug: 'slugN', kind: 'note', targetId: 'n3', name: 'Weekly thesis', path: '/p/slugN',
  createdAt: '2026-09-10T12:00:00Z', updatedAt: '2026-09-10T12:00:00Z', expiresAt: null, state: 'active' }
const FOLDER_PUB = { slug: 'slugF', kind: 'folder', targetId: 'f1', name: 'Weekly plans', path: '/p/slugF',
  createdAt: '2026-09-11T12:00:00Z', updatedAt: '2026-09-11T12:00:00Z', expiresAt: null, state: 'active',
  memberCount: 3, memberCap: 500 }

const S = { calls: [], shares: [], pubs: [] }
const json = (status, body) => Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body) })

beforeEach(() => {
  S.calls = []
  S.shares = [SHARE, EXPIRED_SHARE]
  S.pubs = [NOTE_PUB, FOLDER_PUB]
  vi.stubGlobal('fetch', vi.fn((url, opts = {}) => {
    const method = opts.method || 'GET'
    const u = String(url)
    S.calls.push(`${method} ${u}`)
    if (u === PUBLISH_ENDPOINT && method === 'GET') return json(200, { publications: S.pubs, shares: S.shares })
    if (u === SHARE_LINKS_ENDPOINT && method === 'GET') return json(200, { shares: S.shares })
    if (u === '/api/j2/publish/slugF/refresh' && method === 'POST') {
      return json(200, { publication: { ...FOLDER_PUB, memberCount: 4 } })
    }
    if (method === 'DELETE') return json(200, { revoked: true })
    return json(404, { detail: 'Not found' })
  }))
})

afterEach(() => { cleanup(); vi.unstubAllGlobals(); __resetNotebookFlags() })

describe('SharingCard — who sees it', () => {
  it('renders NOTHING while no flag has latched (the payload has not arrived)', () => {
    const { container } = render(<SharingCard />)
    expect(container).toBeEmptyDOMElement()
    expect(S.calls).toEqual([])
  })

  it('renders NOTHING while both sharing gates are off', () => {
    latchNotebookFlags({ j2_share_links_enabled: false, notebook_publish_enabled: false })
    const { container } = render(<SharingCard />)
    expect(container).toBeEmptyDOMElement()
  })

  it.each([
    ['share links on', { j2_share_links_enabled: true, notebook_publish_enabled: false }],
    ['publish on', { j2_share_links_enabled: false, notebook_publish_enabled: true }],
    ['both on', { j2_share_links_enabled: true, notebook_publish_enabled: true }],
  ])('renders the card when %s', async (_label, flags) => {
    latchNotebookFlags(flags)
    render(<SharingCard />)
    expect(screen.getByRole('region', { name: 'Sharing & publishing' })).toBeInTheDocument()
    await screen.findByText('Anyone with one of these addresses can read the note or folder without signing in, until you revoke it.')
  })

  it('an unrelated flag being on does not open it', () => {
    latchNotebookFlags({ notebook_onboarding_enabled: true, notebook_writing_help_enabled: true })
    const { container } = render(<SharingCard />)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('SharingCard — the list', () => {
  const open = async (flags = { j2_share_links_enabled: true, notebook_publish_enabled: true }) => {
    latchNotebookFlags(flags)
    render(<SharingCard />)
    return screen.findByRole('list', { name: 'Your share links and published pages' })
  }

  it('every row names its note or folder, its dates and its state; Revoke on every row, Update on folders only', async () => {
    const list = await open()
    const rows = within(list).getAllByRole('listitem')
    expect(rows).toHaveLength(4)
    const facts = (row) => [...row.querySelector('div > span:nth-of-type(2)').children].map((x) => x.textContent)
    expect(rows[0]).toHaveTextContent('March AMD post-mortem')
    expect(facts(rows[0])).toEqual(['Share link', 'Live until Oct 1, 2026', 'Made Sep 1, 2026', 'P&L widgets and images shown'])
    expect(facts(rows[1])).toEqual(['Share link', 'Expired Aug 8, 2026', 'Made Aug 1, 2026', 'P&L widgets and images shown'])
    expect(facts(rows[2])).toEqual(['Published note', 'Live, no end date', 'Made Sep 10, 2026'])
    expect(facts(rows[3])).toEqual(['Published folder', 'Live, no end date', 'Made Sep 11, 2026', '3 of up to 500 notes'])
    expect(rows[3]).toHaveTextContent('A note added to the folder appears when you update the page.')
    // What does not work is said louder than what does.
    expect(within(rows[1]).getByText('Expired Aug 8, 2026')).toHaveAttribute('data-level', '2')
    expect(within(rows[0]).getByText('Live until Oct 1, 2026')).not.toHaveAttribute('data-level')
    for (const row of rows) expect(within(row).getByRole('button', { name: /^Revoke/ })).toBeInTheDocument()
    expect(within(list).getAllByRole('button', { name: /^Update/ })).toHaveLength(1)
    expect(within(rows[3]).getByRole('button', { name: 'Update the published folder "Weekly plans"' })).toBeInTheDocument()
  })

  it('an address that shows nothing says why', async () => {
    S.shares = [{ ...SHARE, state: 'note in trash' }]
    S.pubs = [{ ...FOLDER_PUB, state: 'folder deleted' }]
    const list = await open()
    expect(within(list).getByText('Not live, the note is in Trash')).toHaveAttribute('data-level', '2')
    expect(within(list).getByText('Not live, the folder was deleted')).toHaveAttribute('data-level', '2')
  })

  it('Tier 3a fix round 1 (minor 11): each share link says whether it hides P&L widgets and images', async () => {
    S.shares = [{ ...SHARE, hidePnl: true }, { ...EXPIRED_SHARE, hidePnl: false }]
    const list = await open()
    const rows = within(list).getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('P&L widgets and images hidden')
    expect(rows[1]).toHaveTextContent('P&L widgets and images shown')
  })

  it('the empty state says there is nothing to revoke', async () => {
    S.shares = []
    S.pubs = []
    latchNotebookFlags({ j2_share_links_enabled: true, notebook_publish_enabled: true })
    render(<SharingCard />)
    expect(await screen.findByText('You have no share links or published pages.')).toBeInTheDocument()
  })

  it('Revoke asks first: Cancel sends nothing and the link stays', async () => {
    const list = await open()
    fireEvent.click(within(list).getByRole('button', { name: 'Revoke the share link to "March AMD post-mortem"' }))
    const ask = await screen.findByRole('dialog', { name: 'Revoke the link to “March AMD post-mortem”?' })
    expect(ask).toHaveTextContent('The address stops working at once, for everybody who has it. The note stays in your Notebook.')
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(S.calls.filter((x) => x.startsWith('DELETE'))).toEqual([])
    expect(screen.getByText('March AMD post-mortem')).toBeInTheDocument()
  })

  const revoke = async (list, name, title) => {
    const button = within(list).getByRole('button', { name })
    button.focus()
    fireEvent.click(button)
    fireEvent.click(within(await screen.findByRole('dialog', { name: title })).getByRole('button', { name: 'Revoke' }))
  }

  it('Revoke on a share link revokes it and says so', async () => {
    const list = await open()
    await revoke(list, 'Revoke the share link to "March AMD post-mortem"', 'Revoke the link to “March AMD post-mortem”?')
    expect(await screen.findByText('Link to "March AMD post-mortem" revoked. It no longer works.')).toBeInTheDocument()
    expect(S.calls).toContain('DELETE /api/j2/notes/n1/share')
    expect(screen.queryByText('March AMD post-mortem')).toBeNull()
  })

  it('Revoke on a published page unpublishes it and says so', async () => {
    const list = await open()
    await revoke(list, 'Revoke the published note "Weekly thesis"', 'Take “Weekly thesis” off the web?')
    expect(await screen.findByText('"Weekly thesis" unpublished. The page no longer works.')).toBeInTheDocument()
    expect(S.calls).toContain('DELETE /api/j2/publish/slugN')
  })

  it('Update re-snapshots a folder and says how many notes it now shows', async () => {
    const list = await open()
    fireEvent.click(within(list).getByRole('button', { name: 'Update the published folder "Weekly plans"' }))
    expect(await screen.findByText('"Weekly plans" updated. The page now shows 4 notes.')).toBeInTheDocument()
    expect(S.calls).toContain('POST /api/j2/publish/slugF/refresh')
    expect(screen.getByText('4 of up to 500 notes')).toBeInTheDocument()
  })

  it('what did not work is said, with what is true now, and never as the server put it', async () => {
    const real = globalThis.fetch
    const list = await open()
    vi.stubGlobal('fetch', vi.fn((url, opts = {}) => (opts.method ? json(500, { detail: 'database is locked' }) : real(url, opts))))
    fireEvent.click(within(list).getByRole('button', { name: 'Update the published folder "Weekly plans"' }))
    expect(await screen.findByText('Couldn\'t update "Weekly plans". The page shows what it showed before. Try again.')).toHaveAttribute('data-level', '3')
    await revoke(list, 'Revoke the published note "Weekly thesis"', 'Take “Weekly thesis” off the web?')
    expect(await screen.findByText('Couldn\'t unpublish "Weekly thesis". The page still works. Try again.')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await revoke(list, 'Revoke the share link to "March AMD post-mortem"', 'Revoke the link to “March AMD post-mortem”?')
    expect(await screen.findByText('Couldn\'t revoke the link to "March AMD post-mortem". It still works. Try again.')).toBeInTheDocument()
    expect(screen.queryByText(/database is locked/)).toBeNull()
    expect(within(list).getAllByRole('listitem')).toHaveLength(4)
  })

  it('a list that did not load says so and can be read again', async () => {
    const real = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(() => json(502, {})))
    latchNotebookFlags({ j2_share_links_enabled: true, notebook_publish_enabled: true })
    render(<SharingCard />)
    expect(await screen.findByText("Couldn't load your share links and published pages.")).toBeInTheDocument()
    expect(screen.queryByText('You have no share links or published pages.')).toBeNull()
    vi.stubGlobal('fetch', real)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('March AMD post-mortem')).toBeInTheDocument()
  })

  // ⛔ Final review M-1: Revoke removes its own row, and the button that held focus with it.
  // Focus goes to the list (named, so a screen reader says what it is and what is left), or to
  // the empty-state sentence when that was the last row -- never to <body>.
  it('M-1: after a Revoke, focus is on the list, not dropped with the row', async () => {
    const list = await open()
    await revoke(list, 'Revoke the share link to "March AMD post-mortem"', 'Revoke the link to “March AMD post-mortem”?')
    await screen.findByText('Link to "March AMD post-mortem" revoked. It no longer works.')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('list', { name: 'Your share links and published pages' })))
    expect(document.activeElement.tabIndex).toBe(-1)
  })

  it('M-1: revoking the LAST row puts focus on the sentence that says there are none', async () => {
    S.shares = []
    S.pubs = [NOTE_PUB]
    const list = await open()
    await revoke(list, 'Revoke the published note "Weekly thesis"', 'Take “Weekly thesis” off the web?')
    await screen.findByText('"Weekly thesis" unpublished. The page no longer works.')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText('You have no share links or published pages.')))
  })

  it('with only share links on it reads the share list and shows no publications', async () => {
    await open({ j2_share_links_enabled: true, notebook_publish_enabled: false })
    expect(S.calls).toEqual([`GET ${SHARE_LINKS_ENDPOINT}`])
    expect(screen.queryByText('Weekly thesis')).toBeNull()
    expect(screen.getByText('March AMD post-mortem')).toBeInTheDocument()
  })

  it('with only publishing on it shows no share links', async () => {
    await open({ j2_share_links_enabled: false, notebook_publish_enabled: true })
    expect(S.calls).toEqual([`GET ${PUBLISH_ENDPOINT}`])
    expect(screen.queryByText('March AMD post-mortem')).toBeNull()
    expect(screen.getByText('Weekly thesis')).toBeInTheDocument()
  })
})

describe('SharingCard — the 44px touch floor', () => {
  it('every button reaches var(--tap-min) on the touch tier (<=1024px)', () => {
    const src = readFileSync(join(process.cwd(), 'src/pages/journal-2-0/components/SharingCard.jsx'), 'utf8')
    const css = readFileSync(join(process.cwd(), 'src/pages/journal-2-0/components/connectors/connections.module.css'), 'utf8')
    const buttons = [...src.matchAll(/<button type="button" className=\{c\.(\w+)\}/g)].map((m) => m[1])
    expect(buttons).toHaveLength(3)
    const [, floor] = /@media \(max-width: 1024px\) \{\s*([^{]+)\{ min-height: var\(--tap-min\); \}/.exec(css)
    for (const cls of buttons) expect(floor.split(',').map((x) => x.trim())).toContain(`.${cls}`)
  })
})
