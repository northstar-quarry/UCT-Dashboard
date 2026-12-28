// Sharing a board with a table on it: the table as it is on screen goes with it, and the form says so (or says why not).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

vi.mock('../screener/focus/board/communityApi', async (real) => ({ ...(await real()), listCommunity: vi.fn(async () => ({ ok: true, data: { items: [], mine: [], queue: [] } })), publishLayout: vi.fn(async () => ({ ok: true, data: {} })) }))
const lib = vi.hoisted(() => ({ saved: [], loaded: true }))
vi.mock('../screener/hooks/useSavedScreens', () => ({ default: () => lib }))
import { publishLayout } from '../screener/focus/board/communityApi'
import CommunityBoards from './CommunityBoards'
import { defaultLayout, normalizeLayout, setCount } from './boardModel'
import { tableOf, writeDraft } from './panels/buildTableModel'

const LAYOUT = normalizeLayout({ ...setCount(defaultLayout(), 1), panels: [{ id: 'p1', code: 'TABLE', channel: 'A', sym: null, args: ['12'] }] })
const spec = (more) => ({ filters: [{ key: 'price', op: 'lte', max: 50 }], sort: { key: 'price', dir: 'asc' }, columns: ['ticker', 'price'], terminal_table: true, ...more })
beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); lib.saved = [{ id: 12, name: 'SECRET', spec: spec() }] })
afterEach(cleanup)
const share = async () => {
  render(<CommunityBoards layout={LAYOUT} name="Cheap ones" />)
  fireEvent.click(await screen.findByTestId('terminal-community-share'))
  return screen.getByTestId('terminal-community-form').textContent
}
const sent = async () => { fireEvent.click(screen.getByTestId('terminal-community-send')); await screen.findByText(/was sent/); return publishLayout.mock.calls[0][1].panels }

it('the saved table goes, without its name or number', async () => {
  expect(await share()).toContain('Your table goes with its columns, its order and its conditions')
  expect(await sent()).toEqual([{ code: 'TABLE', table: { filters: [{ key: 'price', op: 'lte', max: 50 }], sort: { key: 'price', dir: 'asc' }, columns: ['ticker', 'price'] } }])
})
it('changes not saved yet are what is on screen, so they are what goes', async () => {
  writeDraft(12, tableOf(spec({ columns: ['ticker', 'rs_rank'] })))
  await share()
  expect((await sent())[0].table.columns).toEqual(['ticker', 'rs_rank'])
})
it('a table that cannot go whole is said, and the board goes without it', async () => {
  lib.saved = [{ id: 12, name: 'x', spec: spec({ logic: { all: [{ key: 'price', op: 'lte', max: 5 }] } }) }]
  expect(await share()).toContain('Your table is not sent')
  expect(await sent()).toEqual([{ code: 'TABLE' }])
})
