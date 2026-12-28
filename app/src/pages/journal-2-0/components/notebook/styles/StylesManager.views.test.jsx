// Follow-up C (one room for templates): the manager's three lists (Active, Archived, Recently deleted), a template's
// Archive and "Used in N notes" in Active, the Undo line that says where a deleted template went, and `show`.
// The REAL clients (lib/journalStyles.js, lib/templateLibrary.js) over a fake server that MOVES rows between its three
// lists the way the store does, so a row archived in Active is really in Archived next time it is read. Every
// assertion reads what the member sees (roles, names, text) or what the server was sent.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, within, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { __resetNotebookFlags, latchNotebookFlags } from '../../../lib/offline/notebookFlags'
import { AuthContext } from '../../../../../context/AuthContext'
import { BUILTIN_NOTE_KINDS } from '../../../lib/noteKinds'
import { __resetOfferApplied } from './offerApplied'
import {
  choiceBtn, choicesOf, choose, chosen, optionsOf, optionsOffered, pressOption,
} from '../../../tabs/__tests__/menuDoors'

vi.mock('../../../../../hooks/usePreferences', () => ({
  default: () => ({ prefs: {}, setPref: vi.fn(), setPrefMerged: vi.fn(), loading: false }),
}))

import StylesManager from './StylesManager'

const KINDS = BUILTIN_NOTE_KINDS.map((k, i) => ({ ...k, builtin: true, sortOrder: i }))
const own = (x) => ({ builtin: false, isDefault: false, version: 1, blocks: [], properties: {}, credit: null,
  fromLibrary: false, sourceGalleryId: null, archivedAt: null, deletedAt: null, ...x })
const BUILTIN = { id: 'builtin:trade_plan', name: 'Trade plan', kindId: 'trade_plan', builtin: true, isDefault: true, version: 1, blocks: [], properties: {} }
const USED_IN = { s1: [{ id: 'n1', title: 'Monday prep', updatedAt: '2025-03-03T17:00:00Z' },
  { id: 'n2', title: 'Tuesday', updatedAt: '2025-03-02T17:00:00Z' }, { id: 'n3', title: '', updatedAt: '2025-03-01T17:00:00Z' }] }

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body })
let server
function installServer(overrides = {}) {
  const lists = {
    live: [own({ id: 's1', name: 'Morning prep', kindId: 'daily_prep', usedIn: 3 }),
      own({ id: 's2', name: 'Gap plan', kindId: 'trade_plan', usedIn: 0, credit: "Based on Sam's Gap plan", fromLibrary: true,
        sourceGalleryId: 'g9' })],
    archived: [own({ id: 'sa1', name: 'Old prep', kindId: 'daily_prep', usedIn: 2, archivedAt: '2025-01-10T17:00:00Z' })],
    deleted: [own({ id: 'sx1', name: 'Gone prep', kindId: 'daily_prep', usedIn: 0, deletedAt: '2025-01-20T17:00:00Z' })],
  }
  const calls = []
  const move = (id, from, to, patch) => {
    const i = lists[from].findIndex((s) => s.id === id)
    if (i < 0) return null
    const [row] = lists[from].splice(i, 1)
    const next = { ...row, ...patch }
    lists[to].unshift(next)
    return next
  }
  globalThis.fetch = vi.fn(async (input, init = {}) => {
    const method = (init.method || 'GET').toUpperCase()
    const url = String(typeof input === 'string' ? input : input.url)
    const path = url.replace(/^\/api\/j2\//, '')
    calls.push({ method, path })
    const over = overrides[`${method} ${path}`]
    if (over) return over()
    if (method === 'GET' && path === 'journal-styles') return json(200, { kinds: KINDS, styles: [BUILTIN, ...lists.live], blockKinds: [] })
    const view = /^journal-styles\?view=(\w+)$/.exec(path)
    if (method === 'GET' && view) return json(200, { kinds: KINDS, styles: lists[view[1]] })
    const used = /^journal-styles\/([^/]+)\/used-in$/.exec(path)
    if (method === 'GET' && used) return json(200, { notes: USED_IN[used[1]] || [] })
    const act = /^journal-styles\/([^/]+)\/(archive|unarchive|restore)$/.exec(path)
    if (method === 'POST' && act) {
      const [, id, verb] = act
      let style = null
      if (verb === 'archive') style = move(id, 'live', 'archived', { archivedAt: '2025-04-01T17:00:00Z' })
      if (verb === 'unarchive') style = move(id, 'archived', 'live', { archivedAt: null })
      if (verb === 'restore') {
        const row = lists.deleted.find((s) => s.id === id)
        style = row && move(id, 'deleted', row.archivedAt ? 'archived' : 'live', { deletedAt: null })
      }
      return style ? json(200, { style }) : json(404, { detail: 'Not found' })
    }
    const one = /^journal-styles\/([^/?]+)$/.exec(path)
    if (method === 'DELETE' && one) {
      const style = move(one[1], 'live', 'deleted', { deletedAt: '2025-04-02T17:00:00Z' })
      return style ? json(200, { ok: true, style }) : json(404, { detail: 'Not found' })
    }
    if (method === 'GET' && path === 'note-kinds/mapping-offer') return json(200, { offer: null })
    if (method === 'GET' && path === 'note-templates') return json(200, { templates: [] })
    return json(404, { detail: 'Not found' })
  })
  return { lists, calls }
}
const sent = (method, path) => server.calls.filter((c) => c.method === method && c.path === path)

beforeEach(() => {
  __resetNotebookFlags()
  latchNotebookFlags({ notebook_journal_styles_enabled: true, notebook_widgets_w11_enabled: true })
  __resetOfferApplied()
  Element.prototype.scrollIntoView = vi.fn()
  server = installServer()
})
afterEach(() => { cleanup(); __resetNotebookFlags() })

const tree = (props = {}) => (
  <AuthContext.Provider value={{ user: { id: 'u1' } }}>
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <StylesManager open onClose={vi.fn()} {...props} />
    </SWRConfig>
  </AuthContext.Provider>
)
const open = (props) => render(tree(props))
const show = (name) => choose('Show', name)
/** The member's own templates, in Active. */
const yours = async () => (await screen.findByRole('heading', { name: 'Your templates', level: 3 })).closest('section')
const activeRow = async (name) => (await screen.findByText(name, { selector: '[data-template-name]' })).closest('li')
/** The same row once its "Used in" words are there. */
const countedRow = async (name) => {
  const row = await activeRow(name)
  await waitFor(() => expect(row).toHaveTextContent(/Used in|Not in any note/))
  return row
}
const listRow = (name) => screen.getAllByTestId('my-tools-template-row')
  .find((r) => r.querySelector('[data-template-name]')?.textContent === name)
const live = () => screen.getByTestId('my-tools-message')

describe('the manager is the one room: its lists', () => {
  it('one choice, Show: Active first, then Archived and Recently deleted', async () => {
    open()
    expect(await screen.findByRole('button', { name: 'Show: Active' })).toBeInTheDocument()
    expect(choicesOf('Show')).toEqual(['Active', 'Archived', 'Recently deleted'])
    expect(screen.queryByRole('tablist')).toBeNull()
  })

  it('a list picked is shown, and focus is on the choice again', async () => {
    open()
    await screen.findByRole('button', { name: 'Show: Active' })
    show('Archived')
    await screen.findByRole('heading', { name: '1 archived' })
    expect(chosen('Show')).toBe('Archived')
    await waitFor(() => expect(choiceBtn('Show')).toHaveFocus())
    show('Recently deleted')
    await screen.findByRole('heading', { name: '1 recently deleted' })
    expect(chosen('Show')).toBe('Recently deleted')
    show('Active')
    expect(await activeRow('Morning prep')).toBeInTheDocument()
    expect(chosen('Show')).toBe('Active')
  })

  it('each list holds the right rows', async () => {
    open()
    // Active: the member's own templates, each with the note type it is for
    const list = within(await yours())
    expect(await list.findByText('Morning prep')).toBeInTheDocument()
    expect(list.getByText('Gap plan')).toBeInTheDocument()
    expect(await countedRow('Morning prep')).toHaveTextContent(/Daily prep.*Used in 3 notes/)
    expect(await countedRow('Gap plan')).toHaveTextContent(/Trade plan.*Not in any note/)
    expect(screen.queryByText('Old prep')).toBeNull()
    expect(screen.queryByText('Gone prep')).toBeNull()
    // Archived: My tools' list for that filter
    show('Archived')
    expect(await screen.findByRole('heading', { name: '1 archived' })).toBeInTheDocument()
    expect(listRow('Old prep')).toBeTruthy()
    expect(screen.queryByText('Morning prep')).toBeNull()
    // Recently deleted: the deleted row with its "Kept until" date
    show('Recently deleted')
    expect(await screen.findByRole('heading', { name: '1 recently deleted' })).toBeInTheDocument()
    expect(listRow('Gone prep')).toHaveTextContent('Kept until Feb 19, 2025')
    expect(sent('GET', 'journal-styles?view=archived')).toHaveLength(1)
    expect(sent('GET', 'journal-styles?view=deleted')).toHaveLength(1)
  })

  it('Archive moves a row to Archived (asking first when it is in notes), and Restore brings it back', async () => {
    open()
    await countedRow('Morning prep')
    pressOption('Morning prep', 'Archive')
    expect(await screen.findByTestId('archive-sentence')).toHaveTextContent("It stays in your 3 notes. New notes can't use it until you restore it.")
    expect(sent('POST', 'journal-styles/s1/archive')).toHaveLength(0)              // asked first: nothing sent yet
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
    await screen.findByText('Archived “Morning prep”. Restore it from Archived.')
    expect(sent('POST', 'journal-styles/s1/archive')).toHaveLength(1)
    await waitFor(() => expect(screen.queryByText('Morning prep', { selector: '[data-template-name]' })).toBeNull())
    // it is in Archived now, and Restore brings it back to Active
    show('Archived')
    await screen.findByRole('heading', { name: '2 archived' })
    fireEvent.click(screen.getByRole('button', { name: 'Restore Morning prep' }))
    await waitFor(() => expect(live()).toHaveTextContent('Restored “Morning prep” to your templates.'))
    expect(sent('POST', 'journal-styles/s1/unarchive')).toHaveLength(1)
    show('Active')
    expect(await within(await yours()).findByText('Morning prep')).toBeInTheDocument()
  })

  it('a template in no note archives at once: nothing to ask', async () => {
    open()
    await countedRow('Gap plan')
    pressOption('Gap plan', 'Archive')
    await screen.findByText('Archived “Gap plan”. Restore it from Archived.')
    expect(screen.queryByTestId('archive-sentence')).toBeNull()
    expect(sent('POST', 'journal-styles/s2/archive')).toHaveLength(1)
  })

  it('soft Delete moves a row to Recently deleted, and the Undo line names it and says so', async () => {
    open()
    await activeRow('Morning prep')
    pressOption('Morning prep', 'Delete')
    const line = await screen.findByText('Deleted “Morning prep”. Moved to Recently deleted.')
    expect(within(line.closest('p')).getByRole('button', { name: 'Undo' })).toBeInTheDocument()
    expect(sent('DELETE', 'journal-styles/s1')).toHaveLength(1)
    show('Recently deleted')
    await screen.findByRole('heading', { name: '2 recently deleted' })
    expect(listRow('Morning prep')).toBeTruthy()
  })

  it('"Used in N notes" opens the list of those notes; Back returns focus to the row\'s "…"', async () => {
    open()
    await countedRow('Morning prep')
    expect(optionsOffered('Gap plan').filter((x) => /note/.test(x))).toEqual([])    // in no note: nothing to list
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    pressOption('Morning prep', 'Used in 3 notes')
    expect(await screen.findByRole('heading', { name: '“Morning prep” is in 3 notes' })).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: /Monday prep/ })).toHaveAttribute('href', '/journal/notebook?note=n1')
    expect(sent('GET', 'journal-styles/s1/used-in')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Back to your templates' }))
    await waitFor(() => expect(optionsOf('Morning prep')).toHaveFocus())
  })

  it('`show` opens Archived or Recently deleted once; an unknown value opens Active', async () => {
    open({ show: 'archived', showKey: 1 })
    expect(await screen.findByRole('heading', { name: '1 archived' })).toBeInTheDocument()
    expect(chosen('Show')).toBe('Archived')
    cleanup()
    server = installServer()
    open({ show: 'deleted', showKey: 1 })
    expect(await screen.findByRole('heading', { name: '1 recently deleted' })).toBeInTheDocument()
    cleanup()
    server = installServer()
    open({ show: 'everything', showKey: 1 })
    expect(await screen.findByRole('button', { name: 'Show: Active' })).toBeInTheDocument()
    expect(await within(await yours()).findByText('Morning prep')).toBeInTheDocument()
  })

  it('with wave 11 off: no other lists, no Archive, no "Used in", the Undo line only names it, and `show` is ignored', async () => {
    __resetNotebookFlags()
    latchNotebookFlags({ notebook_journal_styles_enabled: true, notebook_widgets_w11_enabled: false })
    open({ show: 'archived', showKey: 1 })
    const row = await activeRow('Morning prep')                                   // control: Active rendered
    expect(screen.queryByRole('button', { name: /^Show:/ })).toBeNull()
    expect(optionsOffered('Morning prep')).toEqual(['Duplicate', 'Set as default', 'Delete'])
    expect(row).not.toHaveTextContent(/Used in|Not in any note/)
    expect(server.calls.some((c) => c.path.includes('?view='))).toBe(false)        // the wave 11 routes are not asked
    pressOption('Morning prep', 'Delete')
    expect(await screen.findByText('Deleted “Morning prep”.')).toBeInTheDocument()
    expect(screen.queryByText(/Moved to Recently deleted/)).toBeNull()
  })

  // ── fix round 1 ──────────────────────────────────────────────────────────────────────────────────
  it('(1) Archive pressed BEFORE the usage read answers asks with the real count, and archives only on confirm', async () => {
    let release
    const gate = new Promise((r) => { release = r })
    server = installServer({ 'GET journal-styles?view=live': async () => { await gate; return json(200, { kinds: KINDS, styles: [] }) } })
    open()
    const row = await activeRow('Morning prep')
    // the count is not known yet: the row never claims "no notes"
    expect(row).not.toHaveTextContent(/Used in|Not in any note/)
    pressOption('Morning prep', 'Archive')
    expect(await screen.findByTestId('archive-sentence')).toHaveTextContent("It stays in your 3 notes. New notes can't use it until you restore it.")
    expect(sent('GET', 'journal-styles/s1/used-in')).toHaveLength(1)        // its own notes, read on the press
    expect(sent('POST', 'journal-styles/s1/archive')).toHaveLength(0)       // asked, nothing sent
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
    await screen.findByText('Archived “Morning prep”. Restore it from Archived.')
    expect(sent('POST', 'journal-styles/s1/archive')).toHaveLength(1)
    release()
  })

  it('(1) with the usage read answering 500 the panel still asks, and with its own read failing too it asks without a number', async () => {
    server = installServer({
      'GET journal-styles?view=live': async () => json(500, {}),
      'GET journal-styles/s2/used-in': async () => json(500, {}),
    })
    open()
    await activeRow('Gap plan')
    await waitFor(() => expect(sent('GET', 'journal-styles?view=live').length).toBeGreaterThan(0))
    pressOption('Gap plan', 'Archive')
    expect(await screen.findByText('Archive this template? Notes that use it keep it.')).toBeInTheDocument()
    expect(sent('POST', 'journal-styles/s2/archive')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
    await screen.findByText('Archived “Gap plan”. Restore it from Archived.')
    expect(sent('POST', 'journal-styles/s2/archive')).toHaveLength(1)
  })

  it('(final 2a) while the template\'s own notes are being read, the panel\'s Archive is off and pressing it sends nothing', async () => {
    let releaseList
    let releaseUsed
    const listGate = new Promise((r) => { releaseList = r })
    const usedGate = new Promise((r) => { releaseUsed = r })
    server = installServer({
      'GET journal-styles?view=live': async () => { await listGate; return json(200, { kinds: KINDS, styles: [] }) },
      'GET journal-styles/s1/used-in': async () => { await usedGate; return json(200, { notes: USED_IN.s1 }) },
    })
    open()
    await activeRow('Morning prep')
    pressOption('Morning prep', 'Archive')
    expect(await screen.findByTestId('archive-sentence')).toHaveTextContent('Checking which notes use it…')
    const confirm = within(screen.getByTestId('my-tools-archive')).getByRole('button', { name: 'Archive' })
    expect(confirm).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(confirm)
    await new Promise((r) => setTimeout(r, 0))
    expect(sent('POST', 'journal-styles/s1/archive')).toHaveLength(0)          // nothing sent while checking
    // CONTROL: the read answers, the sentence has its count, and the same button now archives
    releaseUsed()
    expect(await screen.findByText("It stays in your 3 notes. New notes can't use it until you restore it.")).toBeInTheDocument()
    expect(confirm).not.toHaveAttribute('aria-disabled')
    fireEvent.click(confirm)
    await screen.findByText('Archived “Morning prep”. Restore it from Archived.')
    expect(sent('POST', 'journal-styles/s1/archive')).toHaveLength(1)
    releaseList()
  })

  it('(final I2) a "Delete" panel opened in Archived is gone after the switch to Recently deleted', async () => {
    open()
    await screen.findByRole('button', { name: 'Show: Active' })
    show('Archived')
    await screen.findByRole('heading', { name: '1 archived' })
    fireEvent.click(optionsOf('Old prep'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }))
    expect(await screen.findByRole('heading', { name: 'Delete “Old prep”?' })).toBeInTheDocument()
    show('Recently deleted')
    expect(await screen.findByRole('heading', { name: '1 recently deleted' })).toBeVisible()
    expect(screen.queryByRole('heading', { name: 'Delete “Old prep”?' })).toBeNull()
    expect(listRow('Gone prep')).toBeVisible()
    expect(sent('POST', 'journal-styles/sa1/delete')).toHaveLength(0)
  })

  it('(round 2 B1) a Restore that answers after the switch to Recently deleted still tells the manager (Active and the counts read again)', async () => {
    let release
    const gate = new Promise((r) => { release = r })
    server = installServer({
      'POST journal-styles/sa1/unarchive': async () => {
        await gate
        const [row] = server.lists.archived.splice(server.lists.archived.findIndex((s) => s.id === 'sa1'), 1)
        server.lists.live.unshift({ ...row, archivedAt: null })
        return json(200, { style: { ...row, archivedAt: null } })
      },
    })
    open()
    await screen.findByRole('button', { name: 'Show: Active' })
    show('Archived')
    await screen.findByRole('heading', { name: '1 archived' })
    fireEvent.click(screen.getByRole('button', { name: 'Restore Old prep' }))
    show('Recently deleted')                                                         // the Archived list unmounts
    await screen.findByRole('heading', { name: '1 recently deleted' })
    const stylesReads = sent('GET', 'journal-styles').length
    const usageReads = sent('GET', 'journal-styles?view=live').length
    release()
    await waitFor(() => expect(sent('GET', 'journal-styles').length).toBeGreaterThan(stylesReads))
    await waitFor(() => expect(sent('GET', 'journal-styles?view=live').length).toBeGreaterThan(usageReads))
    show('Active')
    expect(await within(await yours()).findByText('Old prep')).toBeInTheDocument()
  })

  it('(final M1) while a template is open the lists are not offered; the way back asks over unsaved changes, and focus is on the button that opened it', async () => {
    open()
    fireEvent.click(await screen.findByRole('button', { name: /New template/ }))
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Half done' } })
    expect(screen.queryByRole('button', { name: /^Show:/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Back to your templates' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }))
    await waitFor(() => expect(chosen('Show')).toBe('Active'))
    expect(screen.queryByLabelText('Name')).toBeNull()
    await waitFor(() => expect(screen.getByRole('button', { name: /New template/ })).toHaveFocus())
  })

  it('(final M4) closed on Archived, a plain reopen starts on Active and never reads the Archived list again', async () => {
    const onClose = vi.fn()
    const { rerender } = render(tree({ onClose, show: 'archived', showKey: 1 }))
    expect(await screen.findByRole('heading', { name: '1 archived' })).toBeInTheDocument()
    expect(sent('GET', 'journal-styles?view=archived')).toHaveLength(1)
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0])
    expect(onClose).toHaveBeenCalledTimes(1)
    rerender(tree({ onClose, open: false, show: 'archived', showKey: 1 }))
    // the "…" menu's "Manage templates": no place, a new ask
    rerender(tree({ onClose, open: true, show: null, showKey: 2 }))
    expect(await within(await yours()).findByText('Morning prep')).toBeInTheDocument()
    expect(chosen('Show')).toBe('Active')
    expect(sent('GET', 'journal-styles?view=archived')).toHaveLength(1)           // not mounted again for one render
  })

  it('(final M4) CONTROL: a reopen that names a list (`?styles=1&show=deleted`, a new ask) still opens on it', async () => {
    const onClose = vi.fn()
    const { rerender } = render(tree({ onClose, show: 'archived', showKey: 1 }))
    await screen.findByRole('heading', { name: '1 archived' })
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0])
    rerender(tree({ onClose, open: false, show: 'archived', showKey: 1 }))
    rerender(tree({ onClose, open: true, show: 'deleted', showKey: 2 }))
    expect(await screen.findByRole('heading', { name: '1 recently deleted' })).toBeInTheDocument()
    expect(chosen('Show')).toBe('Recently deleted')
  })

  it('(1) CONTROL: a KNOWN zero archives at once, as before (no panel, no extra read)', async () => {
    open()
    expect(await countedRow('Gap plan')).toHaveTextContent('Not in any note')
    pressOption('Gap plan', 'Archive')
    await screen.findByText('Archived “Gap plan”. Restore it from Archived.')
    expect(screen.queryByTestId('my-tools-archive')).toBeNull()
    expect(sent('GET', 'journal-styles/s2/used-in')).toHaveLength(0)
  })

  it('(2f) Escape in the Active "Used in" and Archive panels goes back one level; the next Escape closes the manager', async () => {
    const onClose = vi.fn()
    open({ onClose })
    await countedRow('Morning prep')
    pressOption('Morning prep', 'Used in 3 notes')
    await screen.findByRole('heading', { name: '“Morning prep” is in 3 notes' })
    fireEvent.keyDown(document.activeElement || document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('heading', { name: '“Morning prep” is in 3 notes' })).toBeNull())
    await waitFor(() => expect(optionsOf('Morning prep')).toHaveFocus())
    expect(onClose).not.toHaveBeenCalled()
    // the Archive panel the same way
    pressOption('Morning prep', 'Archive')
    await screen.findByTestId('archive-sentence')
    fireEvent.keyDown(document.activeElement || document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('archive-sentence')).toBeNull())
    expect(onClose).not.toHaveBeenCalled()
    expect(sent('POST', 'journal-styles/s1/archive')).toHaveLength(0)
    // nothing open: Escape is the Sheet's again
    fireEvent.keyDown(document.activeElement || document.body, { key: 'Escape' })
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it("(2h) an adopted copy's row says whose template it is based on, the member's own work nothing", async () => {
    open()
    expect(await countedRow('Gap plan')).toHaveTextContent("Based on Sam's Gap plan")
    expect(await countedRow('Morning prep')).not.toHaveTextContent('Based on')
  })
})
