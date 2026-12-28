// S7 fix round 2 (audit 2026-11-05, re-review R1-1): the copy these rails pin was renamed (style -> template).
// S7 fix round 1 (audit 2026-11-05, review finding 3): one word, one outcome. A style card's "Use" makes a note (wave 11);
// what it did before (the add-a-copy confirm, or the adoption sheet in copy mode) is "Customize first" there, and
// "Add to my templates" where no note can be made (wave 11 off). These rails follow the new names.
// S7 (audit 2026-11-05, one vocabulary): the copy these rails pin was renamed (styles -> templates, Adopt -> Use,
// Community styles/gallery -> Template library, Active setups -> Setups); the rails follow the new words.
// app/src/pages/journal-2-0/a11y/styleLibrary.a11y.test.jsx
//
// P3a Task 9: the community STYLE library through 8A's axe harness (the ONE way a Notebook rail asks
// axe-core). The gallery recipes in templateGallery.a11y.test.jsx run with the library switch OFF, so
// they never render these components -- hence recipes of their own rather than a `coveredBy` entry
// that would be untrue. Each recipe proves the state it is about rendered before axe runs:
//   * style-library-card   -- the library at Templates: a style card with its "…" open;
//   * style-library-author -- an author's page with its Follow toggle and their items.
//   * style-library-card-admin -- P5 fix round 1: a style card's "…" as an admin sees it, with the UCT pick and Hide.
// Task 11 adds the library's member-facing surfaces under components/notebook/styles/ (outside the derived
// population, so they are OUTSIDE_POPULATION_SURFACES in notebookSurfaces.js), each with the switch on:
//   * style-library-share-form   -- "Share to the Template library" for one of the member's styles, filled in;
//   * style-library-update-sheet -- an author's update to an adopted copy: "Adds blocks", the outline box, Update;
//   * style-library-door         -- the door from New note / Styles, open on the library at Styles.
// The fake server answers with the recorded contract fixtures (`__fixtures__/contract`).
import { describe, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, within, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Providers, installFetch } from './fixtures'
import { axeSurface } from './surface'
import TemplateGallery from '../components/notebook/TemplateGallery'
import ShareStyleForm, { SHARE_NOTE } from '../components/notebook/styles/ShareStyleForm'
import LibraryUpdateSheet, { TAKE_OUTLINE_LABEL, addsBlocksLine } from '../components/notebook/styles/LibraryUpdateSheet'
import LibraryDoor from '../components/notebook/styles/LibraryDoor'
import { GALLERY_CATEGORIES } from '../lib/templateGallery'
import { latchNotebookFlags, __resetNotebookFlags } from '../lib/offline/notebookFlags'
import { contractBody } from '../__fixtures__/contract'
import { choose, libraryFiltered, openOptions, pressOption } from '../tabs/__tests__/menuDoors'

const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const json = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) })
// P5 Task 3: the list fixtures now also carry UCT's fifteen firm styles (the starter packs' rows),
// and one of the swing three shares this member item's title ("Weekend prep"). These tests are
// about community outlines and a MEMBER's listed style, so they serve exactly those, the sets
// the fixtures held before P5. The firm rows are pinned server-side (tests/test_firm_style_seed.py).
const STYLES = contractBody('template-gallery.list.styles').templates.filter((t) => !t.firm)
const STYLE = STYLES[0]
const PAGE = contractBody('template-gallery.authors.page')
// The viewer the fake server reports; stub() resets it, one recipe turns it on.
let adminView = false

function stub() {
  adminView = false
  global.fetch = vi.fn((url) => {
    const u = new URL(String(url), 'http://x')
    if (u.pathname === '/api/j2/template-gallery') {
      const picks = u.searchParams.get('section') === 'picks'
      return json({ templates: STYLES.filter((t) => !picks || t.featured), viewer: { admin: adminView } })
    }
    if (u.pathname === `/api/j2/template-gallery/authors/${PAGE.author.handle}`) return json(PAGE)
    return json({ detail: 'Not found' }, 404)
  })
}

function renderGallery() {
  const user = userEvent.setup()
  render(
    <Providers>
      <TemplateGallery initialType="style" />
    </Providers>,
  )
  return user
}

describe('P3a surfaces (community style library)', () => {
  beforeEach(() => {
    stub()
    __resetNotebookFlags()
    latchNotebookFlags({ notebook_template_gallery_enabled: true, notebook_style_library_enabled: true })
  })
  afterEach(() => { __resetNotebookFlags() })

  axeSurface('style-library-card', async () => {
    renderGallery()
    await screen.findByRole('heading', { name: STYLE.title })
    const menu = within(openOptions(STYLE.title))
    menu.getByRole('menuitem', { name: 'Add and get its updates' })
    menu.getByRole('menuitemcheckbox', { name: 'Helpful' })
    await settle()
  })

  axeSurface('style-library-card-admin', async () => {
    adminView = true
    renderGallery()
    await screen.findByRole('heading', { name: STYLE.title })
    const menu = within(openOptions(STYLE.title))
    menu.getByRole('menuitem', { name: 'Make it a UCT pick' })
    menu.getByRole('menuitem', { name: 'Hide from the library' })
    await settle()
  })

  axeSurface('style-library-author', async () => {
    renderGallery()
    await screen.findByRole('heading', { name: STYLE.title })
    pressOption(STYLE.title, `More from ${STYLE.author}`)
    await screen.findByRole('heading', { name: PAGE.author.label })
    screen.getByRole('button', { name: `Follow ${PAGE.author.label}` })
    await settle()
  })
})

// ── Task 11: the styles/ surfaces ───────────────────────────────────────────
const LIST = contractBody('journal-styles.list')
const MEMBER = LIST.styles.find((s) => !s.builtin)
const APPLIED = contractBody('template-gallery.updates.apply').style
const PLAN = contractBody('template-gallery.updates.plan').plan
// The adopted copy as the list shows it before the update, and a plan whose outline the author changed (so the
// outline box and its preview region are on screen): spreads of the recorded objects, never a retyped shape.
const COPY = { ...APPLIED, version: PLAN.fromVersion, sourceVersion: PLAN.fromVersion, blocks: [] }
const PLAN_OUTLINE = { ...PLAN, outlineChanged: true, newOutline: APPLIED.outlineBodyJson }

describe('P3a surfaces (the styles/ doors, Task 11)', () => {
  beforeEach(() => {
    __resetNotebookFlags()
    latchNotebookFlags({ notebook_journal_styles_enabled: true, notebook_template_gallery_enabled: true,
      notebook_style_library_enabled: true })
  })
  afterEach(() => { __resetNotebookFlags() })

  axeSurface('style-library-share-form', async () => {
    installFetch([
      [new RegExp(`^/api/j2/journal-styles/${MEMBER.id}$`), { style: { ...MEMBER, outlineBodyJson: null } }],
      [/^\/api\/j2\/note-templates$/, { templates: [] }],
    ])
    render(<Providers><ShareStyleForm style={MEMBER} onShared={() => {}} onClose={() => {}} /></Providers>)
    const form = await screen.findByRole('form', { name: `Share ${MEMBER.name} to the Template library` })
    choose('Category', GALLERY_CATEGORIES[0].label, within(form))
    within(form).getByText(SHARE_NOTE)
    if (within(form).getByRole('button', { name: 'Submit for review' }).disabled) throw new Error('the filled-in form cannot be sent')
    await settle()
  })

  axeSurface('style-library-update-sheet', async () => {
    installFetch([
      [/^\/api\/j2\/journal-styles$/, { ...LIST, styles: [...LIST.styles, COPY] }],
      [new RegExp(`^/api/j2/template-gallery/updates/${COPY.id}$`), { plan: PLAN_OUTLINE }],
    ])
    render(<Providers><LibraryUpdateSheet styleId={COPY.id} onClose={() => {}} onApplied={() => {}} /></Providers>)
    await screen.findByText(addsBlocksLine(PLAN.addBlocks))
    screen.getByRole('checkbox', { name: TAKE_OUTLINE_LABEL })
    screen.getByRole('region', { name: "The author's new outline" })
    await screen.findByRole('button', { name: 'Update my copy' })
    await settle()
  })

  axeSurface('style-library-door', async () => {
    stub()
    const user = userEvent.setup()
    render(<Providers><LibraryDoor label="Template library" /></Providers>)
    await user.click(screen.getByRole('button', { name: 'Template library' }))
    await screen.findByRole('dialog', { name: 'Template library' })
    await screen.findByRole('heading', { name: STYLE.title })
    if (libraryFiltered('Type') !== 'Templates') throw new Error(`the library opened on ${libraryFiltered('Type')}`)
    await settle()
  })
})
