// The window of shared boards: reading, opening, sharing (only on a press, and it says what leaves), the review, a failed read.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('../screener/focus/board/communityApi', async (real) => ({ ...(await real()), listCommunity: vi.fn(), publishLayout: vi.fn(), countUse: vi.fn(), adminAct: vi.fn(), unpublishLayout: vi.fn(), reportLayout: vi.fn() }))
import { adminAct, countUse, listCommunity, publishLayout, unpublishLayout } from '../screener/focus/board/communityApi'
import CommunityBoards from './CommunityBoards'
import { defaultLayout, normalizeLayout, setCount } from './boardModel'
import { expectNoAxeViolations } from '../journal-2-0/a11y/axeHarness'

const item = (id, more = {}) => ({ id, name: `Board ${id}`, author: 'Sam', status: 'approved', uses: 3, layout: { v: 3, count: 2, arr: '2a', panels: [{ code: 'GP' }, { code: 'NEWS' }] }, ...more })
const LAYOUT = normalizeLayout({ ...setCount(defaultLayout(), 1), panels: [{ id: 'p1', code: 'GP', channel: null, sym: 'NVDA', args: ['W'] }] })
const serve = (data) => listCommunity.mockResolvedValue({ ok: true, data })
beforeEach(() => { vi.clearAllMocks(); serve({ items: [item('a'), item('old', { layout: { widgets: [] } })], mine: [], queue: [] }) })
afterEach(cleanup)

describe('CommunityBoards', () => {
  it('lists the Terminal\'s shared boards in plain names, and opening one counts it', async () => {
    const onOpen = vi.fn(() => true)
    const { container } = render(<CommunityBoards layout={LAYOUT} onOpen={onOpen} />)
    const row = await screen.findByTestId('terminal-community-a')
    expect(listCommunity).toHaveBeenCalledWith({ kind: 'terminal' })
    expect(row.textContent).toContain('Price chart, Every headline')
    expect(row.textContent).toContain('by Sam, opened 3 times')
    expect(screen.queryByTestId('terminal-community-old')).toBeNull()
    fireEvent.click(screen.getByTestId('terminal-community-open'))
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }))
    expect(countUse).toHaveBeenCalledWith('a')
    await expectNoAxeViolations(container)
  })
  it('shares only on the member\'s own press, says what leaves, and sends no stock', async () => {
    publishLayout.mockResolvedValue({ ok: true, data: {} })
    render(<CommunityBoards layout={LAYOUT} name="My desk" />)
    await screen.findByTestId('terminal-community-a')
    fireEvent.click(screen.getByTestId('terminal-community-share'))
    expect(screen.getByTestId('terminal-community-form').textContent).toMatch(/Your stocks, watchlists, positions and notes are never sent/)
    expect(publishLayout).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('terminal-community-send'))
    await screen.findByText(/UCT looks at it before other members see it/)
    expect(publishLayout).toHaveBeenCalledWith('My desk', { v: 3, count: 1, arr: '1a', panels: [{ code: 'GP', args: ['W'] }] })
  })
  it('a refusal is said and the form stays', async () => {
    publishLayout.mockResolvedValue({ ok: false, error: 'You already share a layout with that name.' })
    render(<CommunityBoards layout={LAYOUT} name="My desk" />)
    fireEvent.click(await screen.findByTestId('terminal-community-share'))
    fireEvent.click(screen.getByTestId('terminal-community-send'))
    expect((await screen.findByRole('alert')).textContent).toContain('already share')
    expect(screen.getByTestId('terminal-community-name').value).toBe('My desk')
  })
  it('the review is an admin\'s, and approving acts on that board', async () => {
    serve({ items: [], mine: [], queue: [item('q', { status: 'pending' })] })
    adminAct.mockResolvedValue({ ok: true, data: {} })
    const view = render(<CommunityBoards layout={LAYOUT} auth={{ user: { role: 'user' } }} />)
    await screen.findByTestId('terminal-community-empty')
    expect(screen.queryByTestId('terminal-community-approve')).toBeNull()
    view.unmount()
    render(<CommunityBoards layout={LAYOUT} auth={{ user: { role: 'admin' } }} />)
    fireEvent.click(await screen.findByTestId('terminal-community-approve'))
    await waitFor(() => expect(adminAct).toHaveBeenCalledWith('q', 'approve'))
  })
  it('a member\'s own board says where it stands and can be taken back', async () => {
    serve({ items: [], mine: [item('m', { mine: true, status: 'pending' })], queue: [] })
    unpublishLayout.mockResolvedValue({ ok: true, data: {} })
    render(<CommunityBoards layout={LAYOUT} />)
    expect((await screen.findByTestId('terminal-community-m')).textContent).toContain('Waiting for UCT to look at it')
    fireEvent.click(screen.getByRole('button', { name: 'Stop sharing' }))
    await waitFor(() => expect(unpublishLayout).toHaveBeenCalledWith('m'))
  })
  it('a failed read is an error with a way to try again, never an empty list', async () => {
    listCommunity.mockResolvedValue({ ok: false, error: 'Could not reach the server.' })
    render(<CommunityBoards layout={LAYOUT} />)
    expect((await screen.findByRole('alert')).textContent).toContain('Could not reach the server.')
    expect(screen.queryByTestId('terminal-community-empty')).toBeNull()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  })
})
