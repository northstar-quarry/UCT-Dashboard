// Follow-up C (one room for templates): the manager's plain templates, the member's "Save as template" copies
// (`/api/j2/note-templates`), the last rows of "Your templates". The REAL manager and the real clients over a faked
// network; the share form (lazy, dark behind the gallery switch) is a stand-in that shows what it was handed.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, within, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { SWRConfig, mutate as swrMutate } from 'swr'
import { __resetNotebookFlags, latchNotebookFlags } from '../../../lib/offline/notebookFlags'
import { AuthContext } from '../../../../../context/AuthContext'
import { BUILTIN_NOTE_KINDS } from '../../../lib/noteKinds'
import { __resetOfferApplied } from './offerApplied'
import { choiceBtn, choicesOf, choose, optionsOf, optionsOffered, pressOption } from '../../../tabs/__tests__/menuDoors'

const setPref = vi.fn()
let prefsNow = {}
vi.mock('../../../../../hooks/usePreferences', () => ({
  default: () => ({ prefs: prefsNow, setPref, setPrefMerged: vi.fn(), loading: false }),
}))
vi.mock('../GalleryPublishForm', () => ({
  default: ({ template, onDone }) => (
    <div data-testid="share-form">
      <p>{`Sharing ${template.name}`}</p>
      <button type="button" onClick={() => onDone('Sent for review.')}>Send</button>
    </div>
  ),
}))

import StylesManager from './StylesManager'

const KINDS = BUILTIN_NOTE_KINDS.map((k, i) => ({ ...k, builtin: true, sortOrder: i }))
const STYLE_LIST = { kinds: KINDS, styles: [{ id: 'builtin:trade_plan', name: 'Trade plan', kindId: 'trade_plan', builtin: true, isDefault: true, version: 1, blocks: [], properties: {} }], blockKinds: [] }
const PLAIN = [{ id: 't1', name: 'Morning plan', title: 'Plan', createdAt: '2' }, { id: 't2', name: 'Weekly wrap', title: '', createdAt: '1' }]
const EMPTY = "None of your own yet. Make one here, or open a note's options and choose Save as template."
const BODY = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Levels to watch' }] }] }

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body })
let calls
function installFetch({ plain: start = PLAIN, styles = () => json(200, STYLE_LIST) } = {}) {
  calls = []
  let plain = [...start]
  globalThis.fetch = vi.fn(async (input, init = {}) => {
    const method = (init.method || 'GET').toUpperCase()
    const path = String(typeof input === 'string' ? input : input.url)
    const body = init.body ? JSON.parse(init.body) : undefined
    calls.push({ method, path, body })
    if (method === 'GET' && path === '/api/j2/journal-styles') return styles()
    if (method === 'GET' && path === '/api/j2/note-kinds/mapping-offer') return json(200, { offer: null })
    if (method === 'GET' && path === '/api/j2/note-templates') return json(200, { templates: plain })
    const one = /^\/api\/j2\/note-templates\/([^/]+)$/.exec(path)
    if (one && method === 'GET') return json(200, { template: { ...plain.find((t) => t.id === one[1]), bodyJson: BODY, properties: {} } })
    if (one && method === 'PATCH') return json(200, { template: { ...plain.find((t) => t.id === one[1]), name: body.name } })
    if (one && method === 'DELETE') { plain = plain.filter((t) => t.id !== one[1]); return json(200, { ok: true }) }
    return json(404, { detail: 'Not found' })
  })
}
const sent = (method, path) => calls.filter((c) => c.method === method && c.path === path)

beforeEach(() => {
  __resetNotebookFlags()
  latchNotebookFlags({ notebook_journal_styles_enabled: true, notebook_template_gallery_enabled: true })
  __resetOfferApplied()
  setPref.mockClear()
  prefsNow = {}
  Element.prototype.scrollIntoView = vi.fn()
  installFetch()
})
afterEach(() => { cleanup(); __resetNotebookFlags() })

const tree = (props = {}) => (
  <AuthContext.Provider value={{ user: { id: 'u1' } }}>
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <StylesManager open onClose={vi.fn()} {...props} />
    </SWRConfig>
  </AuthContext.Provider>
)
const group = () => screen.findByRole('group', { name: 'Plain templates' })
const item = (name) => document.querySelector(`[data-plain-template="${PLAIN.find((t) => t.name === name).id}"]`)
/** The button that shows a plain template, once the list is there. */
const shownBy = (name) => screen.findByRole('button', { name: `Show ${name}` })
const yours = () => screen.findByRole('heading', { name: 'Your templates', level: 3 })
/** The note types' own list has arrived. */
const builtInsArrived = () => screen.findByRole('heading', { name: 'Built-in templates', level: 3 })

describe('Manage templates: the plain templates', () => {
  it('are the last rows of "Your templates", above the built-in ones; a press shows one, its "…" holds the rest', async () => {
    render(tree({ onUsePlain: vi.fn() }))
    await shownBy('Morning plan')
    const g = await group()
    expect((await yours()).closest('section')).toContainElement(g)
    expect(g.compareDocumentPosition(await builtInsArrived()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(optionsOffered('Morning plan')).toEqual(['Use', 'Rename', 'Share to the Template library', 'Delete'])
    expect(await shownBy('Weekly wrap')).toBeInTheDocument()
    cleanup()
    installFetch()
    render(tree())                                                          // no door to make a note: no Use
    await shownBy('Morning plan')
    expect(optionsOffered('Morning plan')).toEqual(['Rename', 'Share to the Template library', 'Delete'])
  })

  it('Rename sends the new name and says so', async () => {
    render(tree())
    await shownBy('Morning plan')
    pressOption('Morning plan', 'Rename')
    const field = screen.getByRole('textbox', { name: 'New name for Morning plan' })
    fireEvent.change(field, { target: { value: 'Opening plan' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Renamed to “Opening plan”.')).toBeInTheDocument()
    expect(sent('PATCH', '/api/j2/note-templates/t1')[0].body).toEqual({ name: 'Opening plan' })
  })

  it('Delete asks once, says it cannot be undone, and only then deletes', async () => {
    render(tree())
    await shownBy('Morning plan')
    pressOption('Morning plan', 'Delete')
    const ask = screen.getByRole('group', { name: 'Delete Morning plan?' })
    expect(ask).toHaveTextContent("Delete “Morning plan”? This can't be undone.")
    expect(sent('DELETE', '/api/j2/note-templates/t1')).toHaveLength(0)
    fireEvent.click(within(ask).getByRole('button', { name: 'Delete' }))
    expect(await screen.findByText('Deleted “Morning plan”. Notes made from it are unchanged.')).toBeInTheDocument()
    expect(sent('DELETE', '/api/j2/note-templates/t1')).toHaveLength(1)
  })

  it('Share opens the Template library form for that template', async () => {
    render(tree())
    await shownBy('Morning plan')
    pressOption('Morning plan', 'Share to the Template library')
    expect(await within(await screen.findByRole('dialog', { name: 'Share “Morning plan”' })).findByText('Sharing Morning plan')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText('Sent for review.')).toBeInTheDocument()
  })

  it('Use closes the manager and hands the template to the door that makes the note (the picker\'s own action)', async () => {
    const onUsePlain = vi.fn()
    const onClose = vi.fn()
    render(tree({ onUsePlain, onClose }))
    await shownBy('Morning plan')
    pressOption('Morning plan', 'Use')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onUsePlain).toHaveBeenCalledWith(expect.objectContaining({ id: 't1', name: 'Morning plan' }))
  })

  it('a press shows the body, and Use there makes the note from that same read', async () => {
    const onUsePlain = vi.fn()
    render(tree({ onUsePlain }))
    fireEvent.click(await shownBy('Morning plan'))
    const sheet = await screen.findByRole('dialog', { name: 'Morning plan' })
    expect(await within(sheet).findByText('Levels to watch')).toBeInTheDocument()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Use' }))
    await waitFor(() => expect(onUsePlain).toHaveBeenCalledWith(expect.objectContaining({ id: 't1', bodyJson: BODY })))
  })

  it('the daily choice stands under the rows, offers a blank page and each plain template, and writes the preference', async () => {
    render(tree())
    await shownBy('Weekly wrap')
    const btn = choiceBtn('Daily notes start from', within(await group()))
    expect(item('Weekly wrap').compareDocumentPosition(btn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(choicesOf('Daily notes start from')).toEqual(['A blank page', 'Morning plan', 'Weekly wrap'])
    choose('Daily notes start from', 'Weekly wrap')
    expect(setPref).toHaveBeenCalledWith('notebook_daily_template', 't2')
  })

  it('with no template of their own at all: one line that says where they come from, and no daily choice', async () => {
    installFetch({ plain: [] })
    render(tree())
    expect(await within(await group()).findByText(EMPTY)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Daily notes start from/ })).toBeNull()
  })

  it('show "plain" opens Active on the first plain template (it takes focus); show "daily" lands on the choice', async () => {
    render(tree({ show: 'plain', showKey: 1 }))
    const first = await shownBy('Morning plan')
    await waitFor(() => expect(first).toHaveFocus())
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
    cleanup()
    installFetch()
    render(tree({ show: 'daily', showKey: 1 }))
    await shownBy('Morning plan')
    await waitFor(() => expect(choiceBtn('Daily notes start from')).toHaveFocus())
  })

  it('CONTROL: opened with no place, focus goes to the dialog\'s Close button, not the group', async () => {
    render(tree())
    await shownBy('Morning plan')
    await waitFor(() => expect(document.activeElement).toBe(screen.getAllByRole('button', { name: 'Close' })[0]))
    expect(await group()).not.toContainElement(document.activeElement)
  })

  // ── fix round 1 ──────────────────────────────────────────────────────────────────────────────────
  it('(2c) the group reads its own list: with the note-type templates read failing, it still lists and manages', async () => {
    installFetch({ styles: () => json(500, {}) })
    render(tree())
    expect(await screen.findByText("Couldn't load your templates.")).toBeInTheDocument()   // the other list's failure line
    await shownBy('Morning plan')
    pressOption('Morning plan', 'Rename')
    fireEvent.change(screen.getByRole('textbox', { name: 'New name for Morning plan' }), { target: { value: 'Opening plan' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Renamed to “Opening plan”.')).toBeInTheDocument()
  })

  it('(2c) the group keeps ONE place: a focus landing survives the note-type list arriving after it', async () => {
    let release
    const gate = new Promise((r) => { release = r })
    installFetch({ styles: async () => { await gate; return json(200, STYLE_LIST) } })
    render(tree({ show: 'plain', showKey: 1 }))
    const first = await shownBy('Morning plan')
    await waitFor(() => expect(first).toHaveFocus())
    release()
    await builtInsArrived()
    expect(await shownBy('Morning plan')).toBe(first)                        // the same element
    expect(first).toHaveFocus()
  })

  it('(2a) deleting the template daily notes start from says so first, then clears the preference', async () => {
    prefsNow = { notebook_daily_template: 't1' }
    render(tree())
    await shownBy('Morning plan')
    pressOption('Morning plan', 'Delete')
    expect(screen.getByRole('group', { name: 'Delete Morning plan?' }))
      .toHaveTextContent("Delete “Morning plan”? This can't be undone. Daily notes start from this template. After deleting it they start from a blank page.")
    fireEvent.click(within(screen.getByRole('group', { name: 'Delete Morning plan?' })).getByRole('button', { name: 'Delete' }))
    await screen.findByText('Deleted “Morning plan”. Notes made from it are unchanged.')
    // ...carrying the prefs op begun BEFORE the delete's await (usePreferences.asyncBoundaries)
    expect(setPref).toHaveBeenCalledWith('notebook_daily_template', '', expect.objectContaining({ stale: expect.any(Function) }))
  })

  it('(2a) CONTROL: deleting another template says nothing of daily notes and leaves the preference alone', async () => {
    prefsNow = { notebook_daily_template: 't1' }
    render(tree())
    await shownBy('Weekly wrap')
    pressOption('Weekly wrap', 'Delete')
    expect(screen.getByRole('group', { name: 'Delete Weekly wrap?' })).not.toHaveTextContent('Daily notes')
    fireEvent.click(within(screen.getByRole('group', { name: 'Delete Weekly wrap?' })).getByRole('button', { name: 'Delete' }))
    await screen.findByText('Deleted “Weekly wrap”. Notes made from it are unchanged.')
    expect(setPref).not.toHaveBeenCalled()
  })

  it('(2b) deleting the LAST plain template keeps its line and puts focus on the list\'s heading', async () => {
    // The app's own cache (the list re-reads after a delete through it), cleared first so no other test's answer shows.
    await swrMutate(() => true, undefined, { revalidate: false })
    installFetch({ plain: [PLAIN[0]] })
    render(
      <AuthContext.Provider value={{ user: { id: 'u1' } }}>
        <SWRConfig value={{ dedupingInterval: 0, shouldRetryOnError: false }}>
          <StylesManager open onClose={vi.fn()} />
        </SWRConfig>
      </AuthContext.Provider>,
    )
    await shownBy('Morning plan')
    pressOption('Morning plan', 'Delete')
    fireEvent.click(within(screen.getByRole('group', { name: 'Delete Morning plan?' })).getByRole('button', { name: 'Delete' }))
    // the list re-read empty: the row is gone, the empty line shows, and the line and focus are still here
    // 2026-11-17 (fix/master-nb-screener-reds): wait for the LINE, the delete's last step, not the empty list.
    // `deleteMemberTemplate` re-reads the list (`refreshList`) BEFORE it returns, so the empty line is drawn a turn
    // before `doDelete` says "Deleted" and moves focus; awaiting the empty line raced that turn and lost on the
    // GitHub runners (red on master at 22cc0680b1; the same run waiting 100 ms more showed the line present).
    // The end state is what is pinned: all three hold together once the delete has finished.
    expect(await screen.findByText('Deleted “Morning plan”. Notes made from it are unchanged.')).toBeInTheDocument()
    expect(screen.getByText(EMPTY)).toBeInTheDocument()
    expect(await yours()).toHaveFocus()
    await swrMutate(() => true, undefined, { revalidate: false })
  })

  // Round 2, B2: jsdom has no layout, so these hold WHEN the template that took focus is scrolled into view (after the
  // templates above it arrived, once per ask, not after the member moved on); that it ends up on screen at 390 px is
  // the controller's browser look.
  const groupScrolls = () => Element.prototype.scrollIntoView.mock.contexts
    .filter((el) => el?.closest?.('[data-plain-templates]')).length
  it('(round 2 B2) opened at the group, its first template is scrolled into view again once what is above it has arrived, and only once', async () => {
    let release
    const gate = new Promise((r) => { release = r })
    installFetch({ styles: async () => { await gate; return json(200, STYLE_LIST) } })
    const { rerender } = render(tree({ show: 'plain', showKey: 1 }))
    const first = await shownBy('Morning plan')
    await waitFor(() => expect(first).toHaveFocus())
    expect(groupScrolls()).toBe(1)                                           // the group's own landing, the rest not in yet
    release()
    await builtInsArrived()
    await waitFor(() => expect(groupScrolls()).toBe(2))                      // after what is above it rendered
    expect(first).toHaveFocus()
    rerender(tree({ show: 'plain', showKey: 1 }))                            // later renders of the same ask: no more
    await swrMutate(() => true, undefined, { revalidate: false })
    await new Promise((r) => setTimeout(r, 20))
    expect(groupScrolls()).toBe(2)
    // the same ask seen again (hidden and shown with the same `showKey`): still once; a door's new ask is a new key
    rerender(tree({ open: false, show: 'plain', showKey: 1 }))
    rerender(tree({ show: 'plain', showKey: 1 }))
    await builtInsArrived()
    await new Promise((r) => setTimeout(r, 20))
    expect(groupScrolls()).toBe(2)
  })

  it('(round 2 B2) when focus has left the group before the lists arrive, the page is left where the member put it', async () => {
    let release
    const gate = new Promise((r) => { release = r })
    installFetch({ styles: async () => { await gate; return json(200, STYLE_LIST) } })
    render(tree({ show: 'plain', showKey: 1 }))
    const first = await shownBy('Morning plan')
    await waitFor(() => expect(first).toHaveFocus())
    screen.getAllByRole('button', { name: 'Close' })[0].focus()               // the member moved on
    release()
    await builtInsArrived()
    await new Promise((r) => setTimeout(r, 20))
    expect(groupScrolls()).toBe(1)
  })

  it('(round 2 B2) CONTROL: opened with no place, the group is never scrolled into view', async () => {
    render(tree())
    await builtInsArrived()
    await shownBy('Morning plan')
    await new Promise((r) => setTimeout(r, 20))
    expect(groupScrolls()).toBe(0)
  })

  it('(final M2) deleting a plain template that is NOT the last one puts focus on the list\'s heading', async () => {
    render(tree())
    await shownBy('Morning plan')
    pressOption('Morning plan', 'Delete')
    fireEvent.click(within(screen.getByRole('group', { name: 'Delete Morning plan?' })).getByRole('button', { name: 'Delete' }))
    await screen.findByText('Deleted “Morning plan”. Notes made from it are unchanged.')
    const head = await yours()
    await waitFor(() => expect(head).toHaveFocus())
    expect(sent('DELETE', '/api/j2/note-templates/t1')).toHaveLength(1)        // what is sent is unchanged
  })

  it("(final M2) Rename's Save and Cancel, and \"Keep it\", put focus back on that row's \"…\"", async () => {
    render(tree())
    await shownBy('Weekly wrap')
    pressOption('Weekly wrap', 'Rename')
    fireEvent.click(within(item('Weekly wrap')).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(optionsOf('Weekly wrap')).toHaveFocus())
    pressOption('Weekly wrap', 'Delete')
    fireEvent.click(within(item('Weekly wrap')).getByRole('button', { name: 'Keep it' }))
    await waitFor(() => expect(optionsOf('Weekly wrap')).toHaveFocus())
    expect(sent('DELETE', '/api/j2/note-templates/t2')).toHaveLength(0)
    pressOption('Morning plan', 'Rename')
    fireEvent.change(screen.getByRole('textbox', { name: 'New name for Morning plan' }), { target: { value: 'Opening plan' } })
    fireEvent.click(within(item('Morning plan')).getByRole('button', { name: 'Save' }))
    await screen.findByText('Renamed to “Opening plan”.')
    await waitFor(() => expect(within(item('Morning plan')).getByRole('button', { name: /^Options for / })).toHaveFocus())
  })

  it('(2g) closing after the opener went away (a link in the New note sheet) puts focus on "+ New", not the page', async () => {
    const page = document.createElement('div')
    page.innerHTML = '<button type="button" data-start-note="">+ New</button><button type="button" id="opener">Manage</button>'
    document.body.appendChild(page)
    const opener = document.getElementById('opener')
    opener.focus()
    const { rerender } = render(tree({ open: true }))
    await group()
    opener.remove()                                                            // the sheet that held it closed
    rerender(tree({ open: false }))
    await waitFor(() => expect(document.activeElement).toBe(page.querySelector('[data-start-note]')))
    page.remove()
  })

  // Final fix I1: jsdom draws no CSS, so these hold the ORDER of the fallbacks; that "+ New" is `display: none` on a
  // phone (and the "…" is not) is the controller's browser look.
  const closeAfterOpenerLeft = async (html) => {
    document.querySelectorAll('[data-i1-page]').forEach((el) => el.remove())   // a failed case never leaks into the next
    const page = document.createElement('div')
    page.setAttribute('data-i1-page', '')
    page.innerHTML = `${html}<button type="button" id="opener">Manage</button>`
    document.body.appendChild(page)
    const opener = document.getElementById('opener')
    opener.focus()
    const { rerender } = render(tree({ open: true }))
    await group()
    opener.remove()
    rerender(tree({ open: false }))
    return page
  }
  it('(final I1) with the "…" and "+ New" both on the page, closing puts focus on the "…" (drawn at every width)', async () => {
    const page = await closeAfterOpenerLeft('<button type="button" data-start-note="">+ New</button>'
      + '<button type="button" data-tour="styles-button" aria-label="Options for the Notebook">…</button>')
    await waitFor(() => expect(document.activeElement).toBe(page.querySelector('[data-tour="styles-button"]')))
    page.remove()
  })

  it('(final I1) with neither (the Daily brief, an open note), closing puts focus on the page heading, else on <main>', async () => {
    const page = await closeAfterOpenerLeft('<h2 tabindex="-1" data-focus-fallback="">Daily brief</h2>')
    await waitFor(() => expect(document.activeElement).toBe(page.querySelector('[data-focus-fallback]')))
    page.remove()
    cleanup()
    const main = document.createElement('main')
    main.tabIndex = -1
    document.body.appendChild(main)
    const page2 = await closeAfterOpenerLeft('<p>A note</p>')
    await waitFor(() => expect(document.activeElement).toBe(main))
    page2.remove()
    main.remove()
  })

  it('(2g) CONTROL: with the opener still on the page, closing returns focus to it', async () => {
    const page = document.createElement('div')
    page.innerHTML = '<button type="button" data-start-note="">+ New</button><button type="button" id="opener">Manage</button>'
    document.body.appendChild(page)
    const opener = document.getElementById('opener')
    opener.focus()
    const { rerender } = render(tree({ open: true }))
    await group()
    rerender(tree({ open: false }))
    await waitFor(() => expect(document.activeElement).toBe(opener))
    page.remove()
  })
})
