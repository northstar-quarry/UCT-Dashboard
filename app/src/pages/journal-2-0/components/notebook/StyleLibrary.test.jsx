// S7 fix round 1 (audit 2026-11-05, review finding 3): one word, one outcome. A style card's "Use" makes a note (wave 11);
// what it did before (the add-a-copy confirm, or the adoption sheet in copy mode) is "Customize first" there, and
// "Add to my templates" where no note can be made (wave 11 off). These rails follow the new names.
// S7 (audit 2026-11-05, one vocabulary): the copy these rails pin was renamed (styles -> templates, Adopt -> Use,
// Community styles/gallery -> Template library, Active setups -> Setups); the rails follow the new words.
// P3a Task 9 — the community STYLE library inside the lazy gallery, end to end in the client:
// the switch, the types and trading styles of its Filter menu, a style card's "…" (keep a copy, with or without
// its updates; Helpful; its author's page, with Follow and the way back), the authors you follow, and Preview
// through the journal styles preview door.
// ⛔ Feedback is asserted by RENDERED TEXT, never by a state transition.
//
// CONTRACT: everything the fake server answers is the REAL server's (`__fixtures__/contract`, written by
// tools/notebook_contract_fixtures.py and held current by tests/test_notebook_contract_fixtures.py): the
// outline list, the Styles + Swing list, the style item in full (its `payload`), the composed preview of
// that payload, adopt and its 409, Helpful, the author's page, follow, and the feed (full and empty).
// The fake keeps state (whom the member follows, which answer adopt gives) and routes; it types no
// shape of its own.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, within, waitFor, act, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SWRConfig, mutate as swrMutate } from 'swr'
import { MemoryRouter } from 'react-router-dom'
import TemplatePicker from './TemplatePicker'
import TemplateGallery from './TemplateGallery'
import StyleLibraryCard from './StyleLibraryCard'
import { latchNotebookFlags, __resetNotebookFlags } from '../../lib/offline/notebookFlags'
import { GALLERY_SORTS } from '../../lib/templateGallery'
import { EXAMPLE_NOTE_TYPE, ITEM_TYPES, LIBRARY_SORTS, LISTED_ITEM_TYPES, TOOL_ITEM_TYPES, TRADING_STYLES } from '../../lib/styleLibrary'
import { contract, contractBody } from '../../__fixtures__/contract'
import { cardLine, helpfulWords, usedByWords } from './library/LibraryCardFacts'
import { openAdoptSheet } from './library/openAdoptSheet'
import {
  choicesOf, libraryFilter, libraryFiltered, libraryFilterOffers, openOptions, optionsOf, optionsOffered, pressOption,
} from '../../tabs/__tests__/menuDoors'
import { holdsFamilySlot, addedWords, notAddedWords } from './StyleLibraryCard'

// Task 11.16 fix round 1 (ruling W11-R25): a style holding a family slot opens the adoption sheet; stood in for here.
vi.mock('./library/openAdoptSheet', () => ({ openAdoptSheet: vi.fn(() => () => {}) }))

// P5 Task 3: the list fixtures now also carry UCT's fifteen firm styles (the starter packs' rows),
// and one of the swing three shares this member item's title ("Weekend prep"). These tests are
// about community outlines and a MEMBER's listed style, so they serve exactly those, the sets
// the fixtures held before P5. The firm rows are pinned server-side (tests/test_firm_style_seed.py).
// P4b (final review C8): the outline set is the outline rows ONLY, so a layout or an example row a later fixture
// carries cannot slip into what these tests serve as "community outlines".
const OUTLINES = contractBody('template-gallery.list').templates.filter((t) => t.itemType === 'outline')
const STYLES_SWING = contract('template-gallery.list.styles')
const MEMBER_SWING = STYLES_SWING.body.templates.filter((t) => !t.firm)
const STYLE = MEMBER_SWING[0]
const STYLE_ITEM = contractBody('template-gallery.styles.item').template
const PREVIEW = contract('template-gallery.styles.preview')
const AUTHOR_PAGE = contractBody('template-gallery.authors.page')
const FEED = contractBody('template-gallery.feed').templates
const ADOPTED = contractBody('template-gallery.adopt')
const answer = (name) => { const c = typeof name === 'string' ? contract(name) : name; return { ok: c._contract.status < 400, status: c._contract.status, json: async () => c.body } }
// A 409 adopt refusal. Its recorded fixture (the journal styles switch off) was retired with that switch
// (2026-11-04); the client's handling of a 409 and its fixed sentence is what these tests hold.
const ADOPT_REFUSED = {
  _contract: { status: 409 },
  body: { detail: "Journal styles are not on for you yet, so a style can't be adopted." },
}
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })
/** The paragraph text the server composed, read from the fixture (never typed here). */
const composedText = (doc) => (doc?.content || []).filter((n) => n.type === 'paragraph' || n.type === 'heading')
  .map((n) => (n.content || []).map((t) => t.text || '').join('')).find(Boolean)

let server
let calls
beforeEach(() => {
  server = { library: true, following: false, feedEmpty: false, adoptAnswer: 'template-gallery.adopt', styleMine: false, admin: false, styleFeatured: null }
  calls = []
  global.fetch = vi.fn(async (url, init = {}) => {
    const u = new URL(String(url), 'http://x')
    const method = init.method || 'GET'
    const body = init.body ? JSON.parse(init.body) : null
    calls.push({ path: u.pathname, search: u.search, method, body })
    const styles = MEMBER_SWING.map((t) => ({ ...t, mine: server.styleMine, ...(server.styleFeatured === null ? {} : { featured: server.styleFeatured }) }))
    if (u.pathname === '/api/j2/note-templates') return json({ templates: [{ id: 't1', name: 'Swing plan', title: 'Swing plan', createdAt: '1' }] })
    if (u.pathname === '/api/j2/template-gallery' && method === 'GET') {
      const type = u.searchParams.get('type') || ''
      const ts = u.searchParams.get('trading_style') || ''
      const section = u.searchParams.get('section') || 'all'
      let list = !server.library ? OUTLINES
        : type === 'style' ? styles : type === 'outline' ? OUTLINES : [...OUTLINES, ...styles]
      if (ts) list = list.filter((t) => t.tradingStyle === ts)
      if (section === 'picks') list = list.filter((t) => t.featured)
      return json({ templates: list, viewer: { admin: server.admin } })
    }
    if (u.pathname === '/api/j2/journal-styles/preview' && method === 'POST') return answer('template-gallery.styles.preview')
    if (u.pathname === '/api/j2/template-gallery/feed') return answer(server.feedEmpty ? 'template-gallery.feed.empty' : 'template-gallery.feed')
    let m = u.pathname.match(/^\/api\/j2\/template-gallery\/authors\/([\w-]+)\/follow$/)
    if (m) {
      server.following = method === 'POST'
      return answer(method === 'POST' ? 'template-gallery.authors.follow' : 'template-gallery.authors.unfollow')
    }
    m = u.pathname.match(/^\/api\/j2\/template-gallery\/authors\/([\w-]+)$/)
    if (m) {
      if (m[1] !== AUTHOR_PAGE.author.handle) return answer('template-gallery.authors.not-found')
      const page = contractBody('template-gallery.authors.page')
      return json({ ...page, author: { ...page.author, following: server.following } })
    }
    m = u.pathname.match(/^\/api\/j2\/template-gallery\/admin\/items\/([\w-]+)$/)
    if (m && method === 'PATCH') return answer('template-gallery.admin.hide')
    m = u.pathname.match(/^\/api\/j2\/template-gallery\/([\w-]+)\/adopt$/)
    if (m) return answer(server.adoptAnswer)
    // S9 fix round 1: a style card's one-press Use (wave 11).
    if (/\/preview-mine$/.test(u.pathname)) return json({ slots: [], cards: [], tools: [], questions: [] })
    if (/\/use-template$/.test(u.pathname) && method === 'POST') return json({ note: { id: 'n-style', title: body?.title || '' } })
    m = u.pathname.match(/^\/api\/j2\/template-gallery\/([\w-]+)\/helpful$/)
    if (m && server.helpfulRefusal) return json(server.helpfulRefusal.body, server.helpfulRefusal.status)
    if (m) return answer(method === 'POST' ? 'template-gallery.helpful' : 'template-gallery.unhelpful')
    m = u.pathname.match(/^\/api\/j2\/template-gallery\/([\w-]+)$/)
    if (m && method === 'GET') return m[1] === STYLE.id ? answer('template-gallery.styles.item') : answer('template-gallery.item.not-found')
    return answer('template-gallery.item.not-found')
  })
})

afterEach(() => { __resetNotebookFlags() })

const flags = ({ library = true } = {}) => {
  server.library = library
  latchNotebookFlags({ notebook_template_gallery_enabled: true, notebook_style_library_enabled: library })
}
const sentTo = (path, method) => calls.filter((c) => c.path === path && c.method === method)
const listCalls = () => calls.filter((c) => c.path === '/api/j2/template-gallery' && c.method === 'GET')

function wrap(node) {
  return (
    <MemoryRouter>
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{node}</SWRConfig>
    </MemoryRouter>
  )
}

const inLibrary = async () => within(await screen.findByRole('dialog', { name: 'Template library' }))

async function openGallery() {
  const user = userEvent.setup()
  render(wrap(<TemplatePicker onPick={vi.fn()} onPickMember={vi.fn()} />))
  await user.click(await screen.findByRole('button', { name: /Browse the Template library/ }))
  await (await inLibrary()).findByRole('region', { name: 'From members' })
  return user
}

async function openStyles() {
  const user = await openGallery()
  libraryFilter('Type', 'Templates')
  await screen.findByRole('heading', { name: STYLE.title })
  return user
}

const styleCard = () => screen.getByRole('heading', { name: STYLE.title }).closest('[data-library-style]')
const helpfulRow = () => within(openOptions(STYLE.title)).queryByRole('menuitemcheckbox', { name: 'Helpful' })
/** What there is to know about the item is in its preview, not on its card. */
async function facts(user) {
  await user.click(within(styleCard()).getByRole('button', { name: `Preview ${STYLE.title}` }))
  const sheet = await screen.findByRole('dialog', { name: STYLE.title })
  const words = sheet.querySelector('[data-library-facts]').textContent
  await user.click(within(sheet).getByRole('button', { name: 'Close' }))
  return words
}

describe('the recorded library holds what these rails read (non-vacuity)', () => {
  it('a listed swing style with a handle, its payload, a composed preview, an adopt credit and a 409', () => {
    expect(STYLES_SWING._contract.path).toContain('type=style&trading_style=swing')
    expect(STYLE).toMatchObject({ itemType: 'style', tradingStyle: 'swing', mine: false })
    expect(typeof STYLE.authorHandle).toBe('string')
    expect(STYLE_ITEM.id).toBe(STYLE.id)
    expect(Object.keys(STYLE_ITEM.payload).sort()).toEqual(['blocks', 'kindId', 'outlineBodyJson', 'properties'])
    expect(composedText(PREVIEW.body.bodyJson)).toBeTruthy()
    expect(ADOPTED.credit).toMatch(/^Based on /)
    expect(FEED.map((t) => t.id)).toContain(STYLE.id)
    expect(contractBody('template-gallery.feed.empty').templates).toEqual([])
    expect(AUTHOR_PAGE.author.handle).toBe(STYLE.authorHandle)
  })
})

describe('the switch', () => {
  it('off: Filter offers no types, no trading styles and no authors you follow', async () => {
    flags({ library: false })
    await openGallery()
    await screen.findByRole('region', { name: 'UCT picks' })
    expect(libraryFilterOffers()).toEqual(['Everything', 'Shared by you', 'Category'])
    expect(choicesOf('Sort')).toEqual(GALLERY_SORTS.map((s) => s.label))
    expect(listCalls().length).toBeGreaterThan(0)
    expect(listCalls().every((c) => !c.search.includes('type=') && !c.search.includes('trading_style='))).toBe(true)
    expect(calls.some((c) => c.path.endsWith('/feed'))).toBe(false)
  })

  it('on: the types, the trading styles, the library sorts and the authors you follow are offered', async () => {
    flags()
    await openGallery()
    await screen.findByRole('region', { name: 'UCT picks' })
    expect(libraryFilterOffers()).toEqual(
      ['Everything', 'From authors you follow', 'Shared by you', 'Type', 'Trading style', 'Category'])
    // P3b (R-P3b-2): an example note is never a type of its own. P4b (X21): the types are the ones this answer
    // offers. This fake's list answer carries no `capabilities`, so layout sharing reads as off and Page layouts
    // is not offered (LayoutLibrary.test.jsx holds the "on" half). Wave 11 (W11-R17): these flags leave wave 11
    // off, so neither are Widgets, Routines and Trackers (the "on" half is the test below).
    const types = libraryFilterOffers('Type')
    expect(types).toEqual(['All types',
      ...LISTED_ITEM_TYPES.filter((t) => t.key !== 'page_layout' && !TOOL_ITEM_TYPES.includes(t.key)).map((t) => t.label)])
    for (const name of ['Widgets', 'Routines', 'Trackers', 'Example notes', 'Page layouts']) expect(types).not.toContain(name)
    expect(ITEM_TYPES.some((t) => t.key === EXAMPLE_NOTE_TYPE)).toBe(true)
    expect(LISTED_ITEM_TYPES.map((t) => t.key)).toEqual(ITEM_TYPES.map((t) => t.key).filter((k) => k !== EXAMPLE_NOTE_TYPE))
    expect(TOOL_ITEM_TYPES.every((k) => LISTED_ITEM_TYPES.some((t) => t.key === k))).toBe(true)   // non-vacuity
    expect(libraryFilterOffers('Trading style')).toEqual(['All trading styles', ...TRADING_STYLES.map((t) => t.label)])
    expect(choicesOf('Sort')).toEqual(LIBRARY_SORTS.map((s) => s.label))
  })
})

describe('the tool types follow wave 11 (W11-R17)', () => {
  it('wave 11 on: Widgets, Routines and Trackers are offered too', async () => {
    server.library = true
    latchNotebookFlags({ notebook_template_gallery_enabled: true, notebook_style_library_enabled: true,
      notebook_widgets_w11_enabled: true })
    await openGallery()
    const types = libraryFilterOffers('Type')
    expect(types).toEqual(['All types', ...LISTED_ITEM_TYPES.filter((t) => t.key !== 'page_layout').map((t) => t.label)])
    for (const name of ['Widgets', 'Routines', 'Trackers']) expect(types).toContain(name)
  })

  it('wave 11 off: a door asking for a tool type opens on every type, never on one the menu does not offer', async () => {
    flags()
    render(wrap(<TemplateGallery initialType="routine" />))
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(0))
    expect(screen.getByRole('button', { name: 'Filter' })).toBeInTheDocument()       // nothing on: no count in its name
    expect(libraryFiltered('Type')).toBe('Type')
    expect(libraryFilterOffers('Type')).not.toContain('Routines')
    expect(listCalls().some((c) => c.search.includes('type=routine'))).toBe(false)
  })
})

describe('one type and one trading style', () => {
  it('the card is its name, one line and its buttons; a trading style filters the request', async () => {
    flags()
    const user = await openStyles()
    expect(listCalls().some((c) => c.search.includes('type=style'))).toBe(true)
    expect(within(styleCard()).getByText(cardLine(STYLE))).toBeInTheDocument()
    expect(cardLine(STYLE)).toBe(STYLE.description)                                // the recorded row has one
    const swing = TRADING_STYLES.find((t) => t.key === STYLE.tradingStyle).label
    const said = await facts(user)
    for (const words of [`by ${STYLE.author}`, swing, usedByWords(STYLE.usedBy)]) {
      expect(said).toContain(words)
      expect(styleCard()).not.toHaveTextContent(words)                             // said once, in the preview
    }
    libraryFilter('Trading style', 'Swing')
    await waitFor(() => expect(listCalls().some((c) => c.search.includes('type=style&trading_style=swing'))).toBe(true))
    expect(screen.getByRole('button', { name: 'Filter, 2 on' })).toBeInTheDocument()
    // An outline has no trading style: with Outlines on, it is neither offered nor asked for.
    libraryFilter('Type', 'Outlines')
    expect(libraryFilterOffers().some((t) => t.startsWith('Trading style'))).toBe(false)
    await waitFor(() => expect(listCalls().at(-1).search).not.toContain('trading_style='))
  })

  it('initialType opens the library on Templates', async () => {
    flags()
    render(wrap(<TemplateGallery initialType="style" />))
    await screen.findByRole('heading', { name: STYLE.title })
    expect(libraryFiltered('Type')).toBe('Templates')
    expect(listCalls()[0].search).toContain('type=style')
  })
})

describe('adopt', () => {
  it('"Add and get its updates" posts notify: true and says what was added, with the credit', async () => {
    flags()
    await openStyles()
    pressOption(STYLE.title, 'Add and get its updates')
    // `Added “<title>” to your templates. You'll hear when its author changes it. <credit>.`: the name and the credit
    // are the server's.
    expect(await screen.findByText(
      `${addedWords(ADOPTED.style.name)} You'll hear when its author changes it. ${ADOPTED.credit}.`)).toBeInTheDocument()
    const sent = sentTo(`/api/j2/template-gallery/${STYLE.id}/adopt`, 'POST')
    expect(sent).toHaveLength(1)
    expect(sent[0].body).toEqual({ notify: true })
    expect(Object.keys(sent[0].body)).toEqual(Object.keys(contract('template-gallery.adopt')._contract.requestBody))
  })

  it('the card’s own button posts notify: false, and promises no news', async () => {
    flags()
    const user = await openStyles()
    await user.click(within(styleCard()).getByRole('button', { name: `Add to my templates ${STYLE.title}` }))
    expect(await screen.findByText(`${addedWords(ADOPTED.style.name)} ${ADOPTED.credit}.`)).toBeInTheDocument()
    expect(sentTo(`/api/j2/template-gallery/${STYLE.id}/adopt`, 'POST')[0].body).toEqual({ notify: false })
  })

  it('a 409 refusal shows the server’s fixed sentence, and nothing says "Added"', async () => {
    flags()
    server.adoptAnswer = ADOPT_REFUSED
    const user = await openStyles()
    await user.click(within(styleCard()).getByRole('button', { name: `Add to my templates ${STYLE.title}` }))
    const sentence = ADOPT_REFUSED.body.detail
    expect(await screen.findByRole('alert')).toHaveTextContent(sentence)
    expect(screen.queryByText(/^Added/)).not.toBeInTheDocument()
  })

  it('a body-less 429 (a proxy’s own page) is our fixed sentence, never "request failed (429)" (final review M-7)', async () => {
    flags()
    server.adoptAnswer = null
    const real = global.fetch
    global.fetch = vi.fn(async (url, init) => (String(url).endsWith(`/${STYLE.id}/adopt`)
      ? { ok: false, status: 429, json: async () => { throw new SyntaxError('Unexpected token <') } }
      : real(url, init)))
    const user = await openStyles()
    await user.click(within(styleCard()).getByRole('button', { name: `Add to my templates ${STYLE.title}` }))
    expect(await screen.findByRole('alert')).toHaveTextContent(notAddedWords(STYLE.title))
    expect(screen.getByRole('alert')).not.toHaveTextContent(/request failed/)
    expect(global.fetch.mock.calls.some(([u]) => String(u).endsWith(`/${STYLE.id}/adopt`))).toBe(true)  // non-vacuity
  })

  it('a missing item is our own fixed sentence, never the server’s bare "Not found"', async () => {
    flags()
    server.adoptAnswer = 'template-gallery.adopt.not-found'
    const user = await openStyles()
    await user.click(within(styleCard()).getByRole('button', { name: `Add to my templates ${STYLE.title}` }))
    expect(await screen.findByRole('alert')).toHaveTextContent(notAddedWords(STYLE.title))
    expect(screen.getByRole('alert')).not.toHaveTextContent(contractBody('template-gallery.adopt.not-found').detail)
  })
})

describe('Helpful', () => {
  it('is a tick in the card’s "…", and follows the answer', async () => {
    flags()
    await openStyles()
    expect(helpfulRow()).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(helpfulRow())
    const on = contractBody('template-gallery.helpful')
    await waitFor(() => expect(helpfulRow()).toHaveAttribute('aria-checked', String(on.helpful)))
    expect(on.helpful).toBe(true)                                                  // non-vacuity
    expect(sentTo(`/api/j2/template-gallery/${STYLE.id}/helpful`, 'POST')).toHaveLength(1)
    await waitFor(() => expect(helpfulRow()).toBeEnabled())
    fireEvent.click(helpfulRow())
    const off = contractBody('template-gallery.unhelpful')
    await waitFor(() => expect(helpfulRow()).toHaveAttribute('aria-checked', String(off.helpful)))
    expect(sentTo(`/api/j2/template-gallery/${STYLE.id}/helpful`, 'DELETE')).toHaveLength(1)
  })

  it('your own item has no "…" at all and no button to add it; Preview stays', async () => {
    flags()
    server.styleMine = true
    await openStyles()
    expect(within(styleCard()).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([`Preview ${STYLE.title}`])
  })
})

// ⭐ P3a Task 11: the library's two telemetry events, asserted at their doors (the parity scorecard's clause 15b
// reads these rails: tools/parity_scorecard.py TELEMETRY_RAILS). Each is read off the fake server's own log of
// what was POSTed to the J2 telemetry door, never off a spy on the helper.
const sentEvents = (event) => calls.filter((c) => c.path === '/api/j2/telemetry' && c.method === 'POST' && c.body?.event === event)
  .map((c) => c.body.props)

describe('telemetry: style_adopted', () => {
  it('fires once after an adopt the server accepted, with the member’s notify choice and nothing of the item', async () => {
    flags()
    await openStyles()
    openOptions(STYLE.title)
    expect(sentEvents('style_adopted')).toEqual([])                            // looking at the choices sends nothing
    pressOption(STYLE.title, 'Add and get its updates')
    await screen.findByText(/to your templates\./)
    expect(sentEvents('style_adopted')).toEqual([{ notify: true }])
    const sent = JSON.stringify(sentEvents('style_adopted'))
    for (const leaked of [STYLE.id, STYLE.title, STYLE.author]) expect(sent).not.toContain(leaked)
  })

  it('sends notify: false when its news was not asked for', async () => {
    flags()
    const user = await openStyles()
    await user.click(within(styleCard()).getByRole('button', { name: `Add to my templates ${STYLE.title}` }))
    await screen.findByText(/to your templates\./)
    expect(sentEvents('style_adopted')).toEqual([{ notify: false }])
  })

  it('sends nothing when the server refused the adopt', async () => {
    flags()
    server.adoptAnswer = ADOPT_REFUSED
    const user = await openStyles()
    await user.click(within(styleCard()).getByRole('button', { name: `Add to my templates ${STYLE.title}` }))
    await screen.findByRole('alert')
    expect(sentEvents('style_adopted')).toEqual([])
  })
})

describe('telemetry: library_viewed', () => {
  it('fires once per view change while the switch is on, and never for what you shared', async () => {
    flags()
    const user = await openStyles()                                            // every type, then Templates
    await waitFor(() => expect(sentEvents('library_viewed')).toEqual([
      { type: 'all', view: 'browse' }, { type: 'style', view: 'browse' }]))
    // a re-render that changes no view (typing a search) sends nothing
    await user.type(screen.getByRole('searchbox', { name: 'Search the Template library' }), 'sw')
    await screen.findByRole('heading', { name: STYLE.title })
    pressOption(STYLE.title, `More from ${STYLE.author}`)
    await screen.findByRole('heading', { name: AUTHOR_PAGE.author.label })
    await user.click(screen.getByRole('button', { name: 'All templates' }))
    await screen.findByRole('heading', { name: STYLE.title })
    libraryFilter('From authors you follow')
    await screen.findByRole('heading', { name: FEED[0].title })
    libraryFilter('Shared by you')
    await screen.findByRole('heading', { name: 'Shared by you' })
    libraryFilter('Everything')
    await screen.findByRole('heading', { name: STYLE.title })
    await waitFor(() => expect(sentEvents('library_viewed')).toEqual([
      { type: 'all', view: 'browse' }, { type: 'style', view: 'browse' },
      { type: 'all', view: 'author' }, { type: 'style', view: 'browse' },     // an author's page lists every type (M-2)
      { type: 'style', view: 'following' },
      { type: 'style', view: 'browse' },                                       // back from what you shared
    ]))
    // ⛔ never a handle, a query or an item
    const sent = JSON.stringify(sentEvents('library_viewed'))
    for (const leaked of [AUTHOR_PAGE.author.handle, STYLE.title, 'sw']) expect(sent).not.toContain(leaked)
  })

  it('sends nothing with the switch off (the gallery is today’s)', async () => {
    flags({ library: false })
    await openGallery()
    await screen.findByRole('region', { name: 'UCT picks' })
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(sentEvents('library_viewed')).toEqual([])
    // Non-vacuity: the gallery WAS read, so the empty list above is the switch, not a door that never opened. (The
    // control that the same door with the switch ON does send is the preceding test.)
    expect(calls.some((c) => c.path === '/api/j2/template-gallery')).toBe(true)
  })
})

describe('an author’s page', () => {
  it('opens from the card’s "…"; Follow flips to Following; the way back keeps the filters', async () => {
    flags()
    const user = await openStyles()
    libraryFilter('Trading style', 'Swing')
    await waitFor(() => expect(listCalls().some((c) => c.search.includes('type=style&trading_style=swing'))).toBe(true))
    await screen.findByRole('heading', { name: STYLE.title })
    pressOption(STYLE.title, `More from ${STYLE.author}`)
    const heading = await screen.findByRole('heading', { name: AUTHOR_PAGE.author.label })
    await waitFor(() => expect(heading).toHaveFocus())
    expect(screen.getByText(`${AUTHOR_PAGE.author.itemCount} published`)).toBeInTheDocument()
    const items = screen.getByRole('list', { name: `Published by ${AUTHOR_PAGE.author.label}` })
    for (const t of AUTHOR_PAGE.items) expect(within(items).getByRole('heading', { name: t.title })).toBeInTheDocument()
    // The author's own page does not offer itself again.
    expect(optionsOffered(AUTHOR_PAGE.items[0].title)).not.toContain(`More from ${STYLE.author}`)
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(sentTo(`/api/j2/template-gallery/authors/${AUTHOR_PAGE.author.handle}`, 'GET').length).toBeGreaterThan(0)
    const follow = screen.getByRole('button', { name: `Follow ${AUTHOR_PAGE.author.label}` })
    expect(follow).toHaveAttribute('aria-pressed', 'false')
    await user.click(follow)
    const now = await screen.findByRole('button', { name: `Following ${AUTHOR_PAGE.author.label}` })
    expect(now).toHaveAttribute('aria-pressed', 'true')
    expect(now).toHaveTextContent('Following')
    expect(sentTo(`/api/j2/template-gallery/authors/${AUTHOR_PAGE.author.handle}/follow`, 'POST')).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'All templates' }))
    await screen.findByRole('heading', { name: STYLE.title })
    await waitFor(() => expect(optionsOf(STYLE.title)).toHaveFocus())
    expect(libraryFiltered('Type')).toBe('Templates')
    expect(libraryFiltered('Trading style')).toBe('Swing')
    expect(listCalls().at(-1).search).toContain('type=style&trading_style=swing')
    // R-P3-2: nothing the client sent named a user id or an email
    expect(JSON.stringify(calls)).not.toMatch(/@|user_?id/i)
  })

  it('offers no Follow on your own page', async () => {
    flags()
    const own = contractBody('template-gallery.authors.page')
    global.fetch.mockImplementation(async (url) => {
      const u = new URL(String(url), 'http://x')
      calls.push({ path: u.pathname, search: u.search, method: 'GET', body: null })
      if (u.pathname.startsWith('/api/j2/template-gallery/authors/')) return json({ ...own, author: { ...own.author, mine: true } })
      if (u.pathname === '/api/j2/template-gallery') {
        const picks = u.searchParams.get('section') === 'picks'
        return json({ templates: MEMBER_SWING.filter((t) => !picks || t.featured), viewer: { admin: false } })
      }
      return answer('template-gallery.item.not-found')
    })
    render(wrap(<TemplateGallery initialType="style" />))
    await screen.findByRole('heading', { name: STYLE.title })
    pressOption(STYLE.title, `More from ${STYLE.author}`)
    await screen.findByRole('heading', { name: own.author.label })
    expect(screen.queryByRole('button', { name: `Follow ${own.author.label}` })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: `Following ${own.author.label}` })).not.toBeInTheDocument()
    expect(screen.getByText(`${own.author.itemCount} published`)).toBeInTheDocument()   // the page did render
  })
})

describe('the authors you follow', () => {
  it('lists what they shared', async () => {
    flags()
    await openGallery()
    libraryFilter('From authors you follow')
    expect(await screen.findByRole('heading', { name: 'From authors you follow' })).toBeInTheDocument()
    for (const t of FEED) expect(await screen.findByRole('heading', { name: t.title })).toBeInTheDocument()
    expect(sentTo('/api/j2/template-gallery/feed', 'GET').length).toBeGreaterThan(0)
  })

  it('says how to fill it when it is empty', async () => {
    flags()
    server.feedEmpty = true
    await openGallery()
    libraryFilter('From authors you follow')
    // It says where an author's page is: under "More from" in a card's "…".
    expect(await screen.findByText(/^Follow an author to see their new templates here\. An author's page is under More from,/)).toBeInTheDocument()
  })
})

describe('Preview', () => {
  it('composes the item’s payload through the journal styles preview door and renders it', async () => {
    flags()
    const user = await openStyles()
    await user.click(within(styleCard()).getByRole('button', { name: `Preview ${STYLE.title}` }))
    const sheet = await screen.findByRole('dialog', { name: STYLE.title })
    expect(await within(sheet).findByText(composedText(PREVIEW.body.bodyJson))).toBeInTheDocument()
    expect(within(sheet).getByText('Shown with your own data.')).toBeInTheDocument()
    expect(sentTo(`/api/j2/template-gallery/${STYLE.id}`, 'GET')).toHaveLength(1)
    const door = sentTo('/api/j2/journal-styles/preview', 'POST')
    expect(door).toHaveLength(1)
    const p = STYLE_ITEM.payload
    expect(door[0].body).toEqual({ style: { kindId: p.kindId, outlineBodyJson: p.outlineBodyJson, blocks: p.blocks, properties: p.properties } })
    expect(door[0].body).toEqual(PREVIEW._contract.requestBody)                // the recorded request, byte for byte
    // Where no note can be made (wave 11 off) a preview is for looking: its only button closes it.
    expect(within(sheet).getAllByRole('button').map((b) => b.getAttribute('aria-label') || b.textContent)).toEqual(['Close'])
  })
})

describe('accessible names', () => {
  it('every control is named, with a card’s "…" and the Filter menu open, and on an author’s page', async () => {
    flags()
    await openStyles()
    const gallery = document.querySelector('[data-template-community-gallery]')
    const named = (roles, root = gallery) => {
      for (const role of roles) {
        const found = within(root).queryAllByRole(role)
        expect([role, found.length > 0]).toEqual([role, true])
        for (const el of found) expect(el).toHaveAccessibleName()
      }
    }
    named(['button', 'searchbox', 'region', 'group'])
    named(['menuitem', 'menuitemcheckbox'], openOptions(STYLE.title))
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: /^Filter/ }))
    named(['menuitem', 'menuitemradio', 'group'], screen.getByRole('menu', { name: 'Filter' }))
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    pressOption(STYLE.title, `More from ${STYLE.author}`)
    await screen.findByRole('heading', { name: AUTHOR_PAGE.author.label })
    for (const el of within(gallery).getAllByRole('button')) expect(el).toHaveAccessibleName()
  })
})

// ── fix round 1 (task-9-review.md) ─────────────────────────────────────────────────────────────
// I-1 and M-7 are about what the library's own revalidation does. lib/styleLibrary.js revalidates with
// SWR's GLOBAL mutate, which reaches the DEFAULT cache only -- the per-test `provider` Map above is
// invisible to it, so a test there can never see the refetch. These run on the default cache, emptied
// before and after each test.
const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const clearDefaultCache = () => act(async () => { await swrMutate(() => true, undefined, { revalidate: false }) })

async function openStylesOnTheDefaultCache() {
  const user = userEvent.setup()
  render(
    <MemoryRouter>
      <SWRConfig value={{ dedupingInterval: 0 }}>
        <TemplatePicker onPick={vi.fn()} onPickMember={vi.fn()} />
      </SWRConfig>
    </MemoryRouter>,
  )
  await user.click(await screen.findByRole('button', { name: /Browse the Template library/ }))
  await (await inLibrary()).findByRole('region', { name: 'From members' })
  libraryFilter('Type', 'Templates')
  await screen.findByRole('heading', { name: STYLE.title })
  return user
}

describe('fix round 1: focus and refresh', () => {
  beforeEach(clearDefaultCache)
  afterEach(clearDefaultCache)

  it('I-1: Follow and Unfollow keep focus on the toggle, through the page’s refetch', async () => {
    flags()
    const user = await openStylesOnTheDefaultCache()
    pressOption(STYLE.title, `More from ${STYLE.author}`)
    const heading = await screen.findByRole('heading', { name: AUTHOR_PAGE.author.label })
    await waitFor(() => expect(heading).toHaveFocus())             // the page itself still takes focus on open
    const pageUrl = `/api/j2/template-gallery/authors/${AUTHOR_PAGE.author.handle}`
    for (const [from, to] of [['Follow', 'Following'], ['Following', 'Follow']]) {
      const before = sentTo(pageUrl, 'GET').length
      await user.click(screen.getByRole('button', { name: `${from} ${AUTHOR_PAGE.author.label}` }))
      // the page really is fetched again (non-vacuity: without the refetch this proves nothing)
      await waitFor(() => expect(sentTo(pageUrl, 'GET').length).toBeGreaterThan(before))
      await settle()
      const toggle = screen.getByRole('button', { name: `${to} ${AUTHOR_PAGE.author.label}` })
      expect(toggle).toHaveAttribute('aria-pressed', String(to === 'Following'))
      expect(toggle).toHaveFocus()
    }
  })

  it('M-7: an adopt refreshes each open library list once', async () => {
    flags()
    const user = await openStylesOnTheDefaultCache()
    const lists = ['?type=style', '?type=style&section=picks']
    const count = (q) => listCalls().filter((c) => c.search === q).length
    const before = lists.map(count)
    expect(before.every((n) => n >= 1)).toBe(true)                     // both lists are mounted
    await user.click(within(styleCard()).getByRole('button', { name: `Add to my templates ${STYLE.title}` }))
    await screen.findByText(/to your templates\./)
    await settle(80)
    expect(lists.map(count).map((n, i) => n - before[i])).toEqual([1, 1])
  })
})

describe('fix round 1: the card', () => {
  it('M-1: after a copy is added, focus is on the card’s own button, or on its "…", never the page', async () => {
    flags()
    const user = await openStyles()
    await user.click(within(styleCard()).getByRole('button', { name: `Add to my templates ${STYLE.title}` }))
    await screen.findByText(/to your templates\./)
    expect(within(styleCard()).getByRole('button', { name: `Add to my templates ${STYLE.title}` })).toHaveFocus()
    await user.click(optionsOf(STYLE.title))
    await user.click(screen.getByRole('menuitem', { name: 'Add and get its updates' }))
    await screen.findByText(/You'll hear when its author changes it\./)
    expect(optionsOf(STYLE.title)).toHaveFocus()
  })

  it('M-6: Helpful re-seeds from the server when the item it is handed changes', () => {
    const card = (item) => <ul><StyleLibraryCard item={item} onMessage={vi.fn()} /></ul>
    const { rerender } = render(card(STYLE))
    expect(helpfulRow()).toHaveAttribute('aria-checked', String(Boolean(STYLE.helpedByMe)))
    // a refresh brings this member's own vote (the server's value, not ours)
    const newer = { ...STYLE, helpfulCount: STYLE.helpfulCount + 3, helpedByMe: !STYLE.helpedByMe }
    rerender(card(newer))
    expect(helpfulRow()).toHaveAttribute('aria-checked', String(newer.helpedByMe))
  })
})

// P5 fix round 1 (ruling P5-T9-R1): an admin can feature, unfeature and hide a STYLE card, through the same
// PATCH the outline cards use (GalleryAdminActions, the one copy). A member never sees the controls.
describe('fix round 1 (P5): admin controls on a style card', () => {
  const adminPatches = () => calls.filter((c) => c.path === `/api/j2/template-gallery/admin/items/${STYLE.id}` && c.method === 'PATCH')

  it('a member sees no admin row in a style’s "…"', async () => {
    flags()
    await openStyles()
    expect(optionsOffered(STYLE.title)).toEqual(['Add and get its updates', `More from ${STYLE.author}`, 'Report'])
  })

  it('an admin makes a style a UCT pick: the PATCH says feature, and the sentence says so', async () => {
    server.admin = true
    server.styleFeatured = false
    flags()
    await openStyles()
    expect(optionsOffered(STYLE.title).slice(-2)).toEqual(['Make it a UCT pick', 'Hide from the library'])
    const before = listCalls().length
    pressOption(STYLE.title, 'Make it a UCT pick')
    expect(await screen.findByText(`“${STYLE.title}” is now a UCT pick.`)).toBeInTheDocument()
    expect(adminPatches().map((c) => c.body)).toEqual([{ action: 'feature', note: '' }])
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(before))
  })

  it('an admin takes a pick out of UCT picks: the PATCH says unfeature', async () => {
    server.admin = true
    server.styleFeatured = true
    flags()
    await openStyles()
    pressOption(STYLE.title, 'Remove from UCT picks')
    expect(await screen.findByText(`“${STYLE.title}” is no longer a UCT pick.`)).toBeInTheDocument()
    expect(adminPatches().map((c) => c.body)).toEqual([{ action: 'unfeature', note: '' }])
  })

  it('an admin hides a style: the PATCH says hide and the sentence says it stays in the Review queue', async () => {
    server.admin = true
    server.styleFeatured = false
    flags()
    await openStyles()
    pressOption(STYLE.title, 'Hide from the library')
    expect(await screen.findByText(`Hid “${STYLE.title}”. It is still in the Review queue.`)).toBeInTheDocument()
    expect(adminPatches().map((c) => c.body)).toEqual([{ action: 'hide', note: '' }])
  })
})

// Task 11.16: what there is to know about a style is in its preview: "Used by N traders" ("New" at 0) and the Helpful
// count from 1 up (never "0 found this helpful").
describe('Task 11.16 -- the facts of a style', () => {
  it('no zeros: who, its style, its use, its last change, and Helpful only from one up', async () => {
    flags()
    const user = await openStyles()
    const said = await facts(user)
    for (const words of [usedByWords(STYLE.usedBy), 'Updated Oct 5', helpfulWords(STYLE.helpfulCount)].filter(Boolean)) {
      expect(said).toContain(words)
    }
    expect(said).not.toMatch(/\b0 found this helpful|Used by 0/)
  })
})

// Ruling W11-R25: under wave 11, "Add to my templates" on a listed style that holds a widget, routine or tracker slot
// opens the adoption sheet (kind 'template'); a style without one is copied at once (adoptStyle). The listing's blocks
// decide (templateSlots.slotFamily), read once through GET /{id}. Wave 11 off: no read.
describe('W11-R25 -- Adopt on a style with family slots', () => {
  const W11 = { notebook_template_gallery_enabled: true, notebook_style_library_enabled: true, notebook_widgets_w11_enabled: true }
  const itemReads = () => calls.filter((c) => c.path === `/api/j2/template-gallery/${STYLE.id}` && c.method === 'GET')
  const adopts = () => calls.filter((c) => c.path === `/api/j2/template-gallery/${STYLE.id}/adopt`)
  beforeEach(() => { openAdoptSheet.mockClear() })

  it('holdsFamilySlot reads the listing blocks with the one family test', () => {
    expect(holdsFamilySlot({ payload: { blocks: [{ block: 'myRules' }] } })).toBe(false)
    expect(holdsFamilySlot({ payload: { blocks: [{ block: 'myRules' }, { block: 'routine_a' }] } })).toBe(true)
    expect(holdsFamilySlot({ payload: { blocks: [{ block: 'built_b1' }] } })).toBe(true)
    expect(holdsFamilySlot({ blocks: [{ block: 'tracker_x' }] })).toBe(true)
    for (const junk of [null, {}, { payload: {} }, { payload: { blocks: 'routine_a' } }]) expect(holdsFamilySlot(junk)).toBe(false)
  })

  // S7/S9 fix round 1 (review finding 3): ONE WORD, ONE OUTCOME. "Use" makes a note in one press, never a copy.
  it('Use makes a note in one press (one use-template, titled) and makes no copy', async () => {
    server.library = true
    latchNotebookFlags(W11)
    const user = await openStyles()
    await user.click(within(styleCard()).getByRole('button', { name: `Use ${STYLE.title}` }))
    await waitFor(() => expect(calls.filter((c) => c.path.endsWith('/use-template'))).toHaveLength(1))
    const [use] = calls.filter((c) => c.path.endsWith('/use-template'))
    expect(use.path).toBe(`/api/j2/template-gallery/${STYLE.id}/use-template`)
    expect(use.body.title.startsWith(`${STYLE.title} · `)).toBe(true)
    expect(adopts()).toEqual([])
    expect(openAdoptSheet).not.toHaveBeenCalled()
    expect(screen.queryByText(/to your styles/)).toBeNull()
  })

  // Fix round 2 (re-review R1-3): "Customize first" opens the choices in 'use' mode (a NOTE), never the copy flow.
  it('Customize first opens the choices for a note (use mode), titled, and makes no copy', async () => {
    server.library = true
    latchNotebookFlags(W11)
    await openStyles()
    pressOption(STYLE.title, 'Customize first')
    await waitFor(() => expect(openAdoptSheet).toHaveBeenCalledTimes(1))
    const args = openAdoptSheet.mock.calls[0][0]
    expect(args).toMatchObject({ galleryId: STYLE.id, kind: 'template', name: STYLE.title })
    expect(args.mode === undefined || args.mode === 'use').toBe(true)
    expect(adopts()).toEqual([])
  })

  it('the add-a-copy words say templates, never styles', () => {
    expect(addedWords('Weekend prep')).toBe('Added “Weekend prep” to your templates.')
    expect(notAddedWords('Weekend prep')).toBe("Couldn't add “Weekend prep” to your templates. Nothing was changed.")
  })

  it('a style WITHOUT family slots is copied at once (the recorded listing)', async () => {
    server.library = true
    latchNotebookFlags(W11)
    await openStyles()
    expect(holdsFamilySlot(STYLE_ITEM)).toBe(false)                            // non-vacuity: the recorded row has none
    pressOption(STYLE.title, 'Add to my templates')
    await screen.findByText(`${addedWords(ADOPTED.style.name)} ${ADOPTED.credit}.`)
    expect(adopts().map((c) => c.body)).toEqual([{ notify: false }])
    expect(itemReads()).toHaveLength(1)
    expect(openAdoptSheet).not.toHaveBeenCalled()
  })

  it('a style WITH a family slot opens the adoption sheet, and makes no copy itself', async () => {
    server.library = true
    latchNotebookFlags(W11)
    await openStyles()
    const real = globalThis.fetch
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const u = new URL(String(url), 'http://x')
      if (u.pathname === `/api/j2/template-gallery/${STYLE.id}` && (init.method || 'GET') === 'GET') {
        calls.push({ path: u.pathname, method: 'GET', body: null })
        const blocks = [...STYLE_ITEM.payload.blocks, { block: 'routine_a', enabled: true, settings: { template: 'k1', bind: 'note-day' } }]
        return json({ template: { ...STYLE_ITEM, payload: { ...STYLE_ITEM.payload, blocks } } })
      }
      return real(url, init)
    })
    pressOption(STYLE.title, 'Add to my templates')
    await waitFor(() => expect(openAdoptSheet).toHaveBeenCalledTimes(1))
    expect(openAdoptSheet.mock.calls[0][0]).toEqual({ galleryId: STYLE.id, kind: 'template', mode: 'adopt' })
    expect(adopts()).toEqual([])
  })

  it('CONTROL: wave 11 off, the card’s button copies it and reads nothing first', async () => {
    flags()
    const user = await openStyles()
    await user.click(within(styleCard()).getByRole('button', { name: `Add to my templates ${STYLE.title}` }))
    await screen.findByText(/to your templates\./)
    expect(adopts()).toHaveLength(1)
    expect(itemReads()).toEqual([])
    expect(openAdoptSheet).not.toHaveBeenCalled()
  })
})

// Task 11.18 (W11-R8): marking a style Helpful needs use on 3 different days. The server's 409 `helpful_days` is said
// on the card itself (never in the library's message line), the row stays there to press, and nothing else changes.
describe('Task 11.18 -- Helpful after three days', () => {
  const DAYS = 'You can mark this helpful after using it on 3 different days.'
  const W11 = { notebook_template_gallery_enabled: true, notebook_style_library_enabled: true, notebook_widgets_w11_enabled: true }
  it('the refusal is said on the card, and the next answer clears it', async () => {
    server.library = true
    server.helpfulRefusal = { status: 409, body: { detail: { code: 'helpful_days', message: DAYS } } }
    latchNotebookFlags(W11)
    await openStyles()
    const card = styleCard()
    const region = card.querySelector('[data-helpful-days]')
    expect(region).toHaveAttribute('role', 'status')                       // it exists BEFORE its text (M-3)
    expect(region).toHaveTextContent(/^$/)
    fireEvent.click(helpfulRow())
    expect(await within(card).findByText(DAYS)).toBe(region)
    await waitFor(() => expect(helpfulRow()).toBeEnabled())
    expect(helpfulRow()).toHaveAttribute('aria-checked', 'false')
    expect(document.querySelector('[data-gallery-message]')).toHaveTextContent(/^$/)
    expect(sentTo(`/api/j2/template-gallery/${STYLE.id}/helpful`, 'POST')).toHaveLength(1)
    // The row still answers: a later success clears the sentence.
    server.helpfulRefusal = null
    fireEvent.click(helpfulRow())
    await waitFor(() => expect(within(card).queryByText(DAYS)).toBeNull())
    await waitFor(() => expect(helpfulRow()).toHaveAttribute('aria-checked', String(contractBody('template-gallery.helpful').helpful)))
  })

  it('CONTROL: any other 409 is the library’s message, never the 3-day sentence', async () => {
    server.library = true
    server.helpfulRefusal = { status: 409, body: { detail: { code: 'conflict', message: 'Someone else changed this.' } } }
    latchNotebookFlags(W11)
    await openStyles()
    fireEvent.click(helpfulRow())
    expect(await screen.findByRole('alert')).toHaveTextContent('Someone else changed this.')
    expect(screen.queryByText(DAYS)).toBeNull()
    expect(document.querySelector('[data-helpful-days]')).toHaveTextContent(/^$/)   // the region waits, empty
  })
})
