// Lane FIN-A11Y (review R4: M-4 and the library's items in M-16). In the Template library
// three actions swapped a control for another one and dropped focus (Unpublish to its
// confirm row, "Keep it" back again, closing the Report form), the admin's actions
// did not say which template, and results were written into a status region that mounted
// together with its text.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SWRConfig } from 'swr'
import { MemoryRouter } from 'react-router-dom'
import TemplateGallery from './TemplateGallery'
import { latchNotebookFlags, __resetNotebookFlags } from '../../lib/offline/notebookFlags'
import { choicesOf, choose, libraryFilter, optionsOf, optionsOffered, pressOption } from '../../tabs/__tests__/menuDoors'

let admin
const GALLERY = [
  { id: 'g-firm', title: 'Pre-Market Plan', description: 'Your day, planned.', category: 'trade_plan', author: 'UCT',
    firm: true, featured: true, usedBy: 4, preview: [], mine: false },
  { id: 'g-alice', title: 'Breakout checklist', description: 'Before a breakout.', category: 'trade_plan',
    author: 'Alice Trader', firm: false, featured: false, usedBy: 1, preview: [], mine: false },
]
const MINE = [
  { id: 'g-mine-1', title: 'My weekly', status: 'pending', hidden: false, reviewNote: '', mine: true, category: 'review', author: 'Me' },
  { id: 'g-mine-2', title: 'My earnings', status: 'approved', hidden: false, reviewNote: '', mine: true, category: 'research', author: 'Me' },
]
const QUEUE = {
  pending: [{ id: 'g-p', title: 'Pending one', author: 'Bob', category: 'journal', description: '' }],
  reported: [{ id: 'g-r', title: 'Reported one', author: 'Carl', category: 'review', openReports: 1,
    reports: [{ id: 'r1', reason: 'spam', note: 'ads', createdAt: '1' }] }],
  hidden: [],
}
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })

beforeEach(() => {
  admin = false
  latchNotebookFlags({ notebook_template_gallery_enabled: true })
  global.fetch = vi.fn(async (url, init = {}) => {
    const u = new URL(String(url), 'http://x')
    const method = init.method || 'GET'
    if (u.pathname === '/api/j2/template-gallery' && method === 'GET') {
      const section = u.searchParams.get('section') || 'all'
      const list = section === 'mine' ? MINE : GALLERY.filter((g) => (section === 'picks' ? g.featured : true))
      return json({ templates: list, viewer: { admin } })
    }
    if (u.pathname === '/api/j2/template-gallery/admin/queue') return json(QUEUE)
    return json({ ok: true, template: { id: 'x', status: 'x' } })
  })
})
afterEach(() => { __resetNotebookFlags(); vi.restoreAllMocks() })

const renderGallery = () => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <MemoryRouter><TemplateGallery onUseNow={() => {}} /></MemoryRouter>
  </SWRConfig>,
)

describe('M-4 -- the Report window gives focus back', () => {
  const REPORT = { name: 'Report “Breakout checklist”' }
  const openReport = async () => {
    renderGallery()
    await screen.findByRole('button', { name: 'Options for Breakout checklist' })
    pressOption('Breakout checklist', 'Report')
    return screen.findByRole('dialog', REPORT)
  }

  it('closing it returns focus to the card\'s "…"', async () => {
    const user = userEvent.setup()
    const win = await openReport()
    await user.click(within(win).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog', REPORT)).toBeNull())
    await waitFor(() => expect(optionsOf('Breakout checklist')).toHaveFocus())
  })

  it('sending the report returns focus there too', async () => {
    const user = userEvent.setup()
    const win = await openReport()
    choose('Why are you reporting it?', choicesOf('Why are you reporting it?', within(win))[1], within(win))
    await user.click(within(win).getByRole('button', { name: 'Send report' }))
    await waitFor(() => expect(screen.queryByRole('dialog', REPORT)).toBeNull())
    await waitFor(() => expect(optionsOf('Breakout checklist')).toHaveFocus())
  })
})

describe('M-4 -- Unpublish and "Keep it" keep focus', () => {
  const openMine = async () => {
    renderGallery()
    libraryFilter('Shared by you')
    return screen.findByRole('list', { name: 'Shared by you' })
  }

  it('Unpublish moves focus to "Keep it" in the confirm row (the safe answer)', async () => {
    const user = userEvent.setup()
    const list = await openMine()
    await user.click(within(list).getByRole('button', { name: 'Unpublish My weekly' }))
    const confirm = within(list).getByRole('group', { name: 'Unpublish My weekly?' })
    expect(within(confirm).getByRole('button', { name: 'Keep it' })).toHaveFocus()
  })

  it('"Keep it" returns focus to that template\'s Unpublish button', async () => {
    const user = userEvent.setup()
    const list = await openMine()
    await user.click(within(list).getByRole('button', { name: 'Unpublish My earnings' }))
    await user.click(within(list).getByRole('button', { name: 'Keep it' }))
    expect(within(list).getByRole('button', { name: 'Unpublish My earnings' })).toHaveFocus()
  })
})

describe('M-16 -- results go into a status region that was already there', () => {
  it('the region is mounted and empty before anything happens, and is refilled, not replaced', async () => {
    renderGallery()
    await screen.findByRole('button', { name: 'Options for Breakout checklist' })
    const region = document.querySelector('[data-gallery-message]')
    expect(region).not.toBeNull()
    expect(region).toHaveAttribute('role', 'status')
    expect(region).toHaveTextContent('')
    pressOption('Breakout checklist', 'Add to my templates')
    await waitFor(() => expect(region.textContent.length).toBeGreaterThan(0))
    expect(document.querySelector('[data-gallery-message]')).toBe(region)
  })
})

describe('M-4 and M-16 -- admin controls say which template', () => {
  it('the admin rows are in the "…" that carries the template\'s name; a member has none', async () => {
    admin = true
    const { unmount } = renderGallery()
    await screen.findByRole('button', { name: 'Options for Breakout checklist' })
    await waitFor(() => expect(optionsOffered('Breakout checklist')).toEqual(
      ['Add to my templates', 'Report', 'Make it a UCT pick', 'Hide from the library']))
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(optionsOffered('Pre-Market Plan')).toContain('Remove from UCT picks')
    unmount()
    admin = false
    renderGallery()
    await screen.findByRole('button', { name: 'Options for Breakout checklist' })
    expect(optionsOffered('Breakout checklist')).toEqual(['Add to my templates', 'Report'])
  })

  it('the review queue names the template on Hide and Dismiss, and its items are headings', async () => {
    admin = true
    renderGallery()
    await screen.findByRole('button', { name: 'Options for Breakout checklist' })
    libraryFilter('Review queue')
    expect(await screen.findByRole('button', { name: 'Hide template Reported one' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Dismiss the report on Reported one' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Reported one' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Pending one' })).toBeInTheDocument()
  })
})
