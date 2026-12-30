// Wave 10 lane D2 (design finding D-4): the New note window lists every ready-made template.
//
// Every expectation here is DERIVED from the catalog (lib/notebookTemplates.js:
// TEMPLATES / FAMILIES / getTemplate), never typed: a template added tomorrow is
// covered the day it lands, and a row the window drops fails by name. The preview
// is checked against the template's own body by an INDEPENDENT walk (every text node
// of `build({})`), so a preview taken from the wrong template cannot pass.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, within, cleanup, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import TemplatePicker from './TemplatePicker'

// Task 11.16 fix round 1 (m-5): counts how many times the Template library section's module is LOADED, so the
// wave-11-off rail asserts the chunk is never asked for (with `vi.dynamicImportSettled`), not that a wait was long.
const sectionLoads = vi.hoisted(() => ({ n: 0 }))
vi.mock('./library/TemplateLibrarySection', async (importOriginal) => {
  sectionLoads.n += 1
  return importOriginal()
})
import { loadTemplates } from '../../lib/templatesLoader'

// Wave 7 Task 7.4: the picker reads the catalog through the loader (no static import). Loaded once up front, the
// picker renders synchronously, as it does on the page once the catalog has arrived.
beforeAll(() => loadTemplates())
import { FAMILIES, TEMPLATES, getTemplate, STRUCTURE_PROBE_CONTEXT } from '../../lib/notebookTemplates'
import { emptyTemplateContext } from '../../lib/templateContext'
import { latchNotebookFlags, __resetNotebookFlags } from '../../lib/offline/notebookFlags'

function renderGallery(props = {}) {
  const onPick = vi.fn()
  render(
    <MemoryRouter>
      <TemplatePicker onPick={onPick} {...props} />
    </MemoryRouter>,
  )
  return { onPick }
}

const card = (tpl) => screen.getByRole('button', { name: tpl.label })

const norm = (t) => t.replace(/\s+/g, ' ').trim()

/** Every piece of text in the template's own body, in order (independent walk). */
const bodyTexts = (tpl) => {
  const out = []
  const walk = (n) => { if (n.type === 'text') out.push(norm(n.text || '')); (n.content || []).forEach(walk) }
  walk(tpl.build({}))
  return out.filter(Boolean)
}

describe('D-4 -- the window lists every template the source has', () => {
  it('⛔ NON-VACUITY -- the catalog is not empty and every template names a family that exists', () => {
    expect(TEMPLATES.length).toBeGreaterThan(0)
    const famKeys = new Set(FAMILIES.map((f) => f.key))
    for (const tpl of TEMPLATES) expect(famKeys.has(tpl.family), tpl.key).toBe(true)
  })

  it('one card per catalog template -- no more, no fewer, no duplicates', () => {
    renderGallery()
    const keys = [...document.querySelectorAll('[data-template-key]')].map((el) => el.getAttribute('data-template-key'))
    expect(keys.length).toBe(TEMPLATES.length)
    expect(new Set(keys)).toEqual(new Set(TEMPLATES.map((t) => t.key)))
  })

  it("each card sits in its family's group, named by the family label", () => {
    renderGallery()
    for (const fam of FAMILIES) {
      const members = TEMPLATES.filter((t) => t.family === fam.key)
      if (members.length === 0) continue
      const group = screen.getByRole('group', { name: fam.label })
      for (const tpl of members) {
        expect(within(group).getByRole('button', { name: tpl.label })).toBeInTheDocument()
      }
    }
  })

  it('a row is its name and one line, and a screen reader hears exactly those', () => {
    renderGallery()
    for (const tpl of TEMPLATES) {
      const c = card(tpl)
      expect(c.textContent, tpl.key).toBe(`${tpl.label}${tpl.description}`)       // no sample lines, so no "no data" ones
      expect(c.getAttribute('aria-label'), tpl.key).toBe(tpl.label)
      expect(document.getElementById(c.getAttribute('aria-describedby')), tpl.key).toHaveTextContent(tpl.description)
    }
  })

  it("⛔ the Preview beside a row shows THAT template's own body, whole and in order, and when it is for", () => {
    renderGallery()
    for (const tpl of TEMPLATES) {
      fireEvent.click(screen.getByRole('button', { name: `Preview ${tpl.label}` }))
      const words = norm(screen.getByRole('dialog', { name: tpl.label }).textContent)
      expect(words, tpl.key).toContain(tpl.when)
      const texts = bodyTexts(tpl)
      expect(texts.length, tpl.key).toBeGreaterThan(0)
      let from = words.indexOf(tpl.when) + tpl.when.length
      for (const t of texts) {
        const at = words.indexOf(t, from)
        expect(at, `${tpl.key}: "${t}" is not in its preview, in its place`).toBeGreaterThanOrEqual(0)
        from = at + t.length
      }
    }
  })

  it('M-2 -- the probe context has the real context shape and covers every field a template reads', () => {
    expect(Object.keys(STRUCTURE_PROBE_CONTEXT).sort()).toEqual(Object.keys(emptyTemplateContext()).sort())
    const read = new Set()
    const nested = new Set()
    for (const tpl of TEMPLATES) {
      tpl.build(new Proxy({}, { get: (_, k) => { read.add(k); return undefined } }))
      const gp = new Proxy({}, { get: (_, k) => { nested.add(k); return undefined } })
      tpl.build(new Proxy({}, { get: (_, k) => (k === 'gamePlanNote' ? gp : undefined) }))
    }
    expect(read.size).toBeGreaterThan(0)
    for (const k of read) if (typeof k === 'string') expect(STRUCTURE_PROBE_CONTEXT, `ctx.${k}`).toHaveProperty(k)
    for (const k of nested) if (typeof k === 'string') expect(STRUCTURE_PROBE_CONTEXT.gamePlanNote, `gamePlanNote.${k}`).toHaveProperty(k)
  })

})

describe('D-4 -- choosing a template creates the same note as before', () => {
  it("every card hands onPick the catalog's OWN template object (createFromTemplate is unchanged)", () => {
    const { onPick } = renderGallery()
    for (const tpl of TEMPLATES) {
      onPick.mockClear()
      fireEvent.click(card(tpl))
      expect(onPick).toHaveBeenCalledTimes(1)
      expect(onPick.mock.calls[0][0]).toBe(getTemplate(tpl.key))
    }
  })

  it('Blank note still picks null', () => {
    const { onPick } = renderGallery()
    fireEvent.click(screen.getByRole('button', { name: /Blank note/ }))
    expect(onPick).toHaveBeenCalledWith(null)
  })
})

describe('D-4 -- keyboard selection', () => {
  const cards = () => [...document.querySelectorAll('[data-template-card]')]

  it('every card is in the Tab order (no roving tabindex hides one)', () => {
    renderGallery()
    for (const c of cards()) expect(c.getAttribute('tabindex')).not.toBe('-1')
  })

  it('arrow keys move between cards; Home and End go to the ends', () => {
    renderGallery()
    const all = cards()
    expect(all.length).toBe(TEMPLATES.length + 2) // Blank + the catalog + "Document a setup"
    all[0].focus()
    fireEvent.keyDown(all[0], { key: 'ArrowRight' })
    expect(document.activeElement).toBe(all[1])
    fireEvent.keyDown(all[1], { key: 'ArrowDown' })
    expect(document.activeElement).toBe(all[2])
    fireEvent.keyDown(all[2], { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(all[1])
    fireEvent.keyDown(all[1], { key: 'End' })
    expect(document.activeElement).toBe(all[all.length - 1])
    fireEvent.keyDown(all[all.length - 1], { key: 'Home' })
    expect(document.activeElement).toBe(all[0])
    // the ends hold rather than wrap
    fireEvent.keyDown(all[0], { key: 'ArrowUp' })
    expect(document.activeElement).toBe(all[0])
  })

  it('Enter on a focused card picks that template', async () => {
    const user = userEvent.setup()
    const { onPick } = renderGallery()
    const tpl = TEMPLATES[TEMPLATES.length - 1]
    card(tpl).focus()
    await user.keyboard('{Enter}')
    expect(onPick).toHaveBeenCalledWith(getTemplate(tpl.key))
  })

  it('arrows then Space picks the card focus landed on', async () => {
    const user = userEvent.setup()
    const { onPick } = renderGallery()
    const all = cards()
    all[0].focus()
    await user.keyboard('{ArrowRight}{ArrowRight} ')
    const key = all[2].getAttribute('data-template-key')
    expect(onPick).toHaveBeenCalledWith(getTemplate(key))
  })

  it('⛔ M-4 -- the arrows SKIP a disabled card to the next enabled one (and End skips a disabled last)', () => {
    renderGallery()
    const all = cards()
    // A MIX of enabled and disabled cards. jsdom will not focus a disabled button, so
    // arrows that computed a disabled card as the target would leave focus where it
    // started -- and these assertions go red.
    all[1].disabled = true
    all[all.length - 1].disabled = true
    all[0].focus()
    fireEvent.keyDown(all[0], { key: 'ArrowRight' })
    expect(document.activeElement).toBe(all[2])
    fireEvent.keyDown(all[2], { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(all[0])
    fireEvent.keyDown(all[0], { key: 'End' })
    expect(document.activeElement).toBe(all[all.length - 2])
  })
})

// Notebook widgets wave 11 (Task 11.16): UCT's official templates are listed here while wave 11 is on and the Template
// library's own window cannot open (while it can, a search brings them). With wave 11 off their chunk is never asked for
// and nothing renders. They are rows like the others: the arrow keys and the search field's Enter reach them.
describe('Task 11.16 -- the official templates in the window (wave 11)', () => {
  const LIB_ID = 'g-lib-1'
  const LIB_ONLY = 'Qzx gap phrase'          // in the library row's `contains` only, never in a built-in
  let fetched
  beforeEach(() => {
    fetched = []
    const row = { id: LIB_ID, title: `${TEMPLATES[0].label} from the library`, description: 'From the library',
      group: 'before_open', category: 'journal', itemType: 'style', usedBy: 0, contains: [LIB_ONLY], inYourTemplates: false }
    globalThis.fetch = vi.fn(async (url) => {
      fetched.push(String(url))
      if (String(url).endsWith('/template-gallery/library')) return { ok: true, status: 200, json: async () => ({ templates: [row] }) }
      return { ok: false, status: 404, json: async () => ({}) }
    })
  })
  afterEach(() => { __resetNotebookFlags() })

  const cards = () => [...document.querySelectorAll('[data-template-card]')]
  const libraryCard = () => document.querySelector(`[data-library-row="${LIB_ID}"]`)
  const LIB_NAME = `${TEMPLATES[0].label} from the library, from the Template library`

  /** The DOM as markup, with the per-render ids (useId) blanked, so two renders of one picker compare equal. */
  const markup = (root) => root.innerHTML
    .replace(/(id|for|aria-labelledby|aria-describedby|aria-controls|aria-activedescendant)="[^"]*"/g, '$1="X"')

  it('picker_unchanged_when_w11_off', async () => {
    renderGallery()
    // Every dynamic import the render started has settled: an ungated section would have been loaded by now.
    await act(async () => { await vi.dynamicImportSettled() })
    expect(sectionLoads.n).toBe(0)
    expect(document.querySelector('[data-template-library]')).toBeNull()
    expect(screen.queryByText('Template library')).toBeNull()
    expect(fetched).toEqual([])
    const off = markup(document.body)
    cleanup()

    // CONTROL: wave 11 on DOES load and draw the section; the rest of the picker's DOM is identical to the off render.
    latchNotebookFlags({ notebook_widgets_w11_enabled: true })
    renderGallery()
    await waitForLibrary()
    expect(sectionLoads.n).toBe(1)
    expect(fetched.filter((u) => u.endsWith('/template-gallery/library'))).toHaveLength(1)
    const on = document.body.cloneNode(true)
    on.querySelector('[data-template-library]').remove()
    expect(markup(on)).toBe(off)
    expect(markup(document.body)).not.toBe(off)
  })

  it('a search matching only an official template (through contains) finds it, and Enter makes the note from it', async () => {
    latchNotebookFlags({ notebook_widgets_w11_enabled: true })
    const user = userEvent.setup()
    const { onPick } = renderGallery()
    await waitForLibrary()
    const box = screen.getByRole('searchbox', { name: 'Search templates' })
    const live = () => document.querySelector('[data-template-search-status]').textContent
    await user.type(box, LIB_ONLY.toLowerCase())
    await vi.waitFor(() => expect(live()).toBe(`Enter opens ${LIB_NAME}.`))
    expect(cards().filter((c) => !c.hasAttribute('data-template-anchor'))).toEqual([libraryCard()])
    expect(screen.queryByText(/No templates match/)).toBeNull()
    await user.keyboard('{Enter}')
    await vi.waitFor(() => expect(fetched.filter((u) => u.includes(`/${LIB_ID}/`))).toHaveLength(1))   // its one-press Use
    expect(onPick).not.toHaveBeenCalled()                                  // not a ready-made one
    // CONTROL: a search that matches nothing anywhere says so, in both places.
    await user.clear(box)
    await user.type(box, 'zzzz no such template')
    await vi.waitFor(() => expect(live()).toBe('No template matches. Enter does nothing.'))
    expect(screen.getByText(/No templates match/)).toBeInTheDocument()
  })

  async function waitForLibrary() {
    await screen.findByRole('heading', { name: 'Template library' })
    await vi.waitFor(() => expect(libraryCard()).not.toBeNull())
  }

  it('the arrows walk its rows with the others, and Enter in the field presses the first row that matches', async () => {
    latchNotebookFlags({ notebook_widgets_w11_enabled: true })
    const user = userEvent.setup()
    const { onPick } = renderGallery()
    await waitForLibrary()
    const all = cards()
    expect(all.length).toBe(TEMPLATES.length + 3)
    expect(all.indexOf(libraryCard())).toBe(1)                             // after Blank, before the ready-made ones
    for (const c of all) expect(c.getAttribute('tabindex')).not.toBe('-1')
    all[0].focus()
    fireEvent.keyDown(all[0], { key: 'ArrowRight' })
    expect(document.activeElement).toBe(libraryCard())
    fireEvent.keyDown(libraryCard(), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(all[2])
    fireEvent.keyDown(all[2], { key: 'End' })
    expect(document.activeElement).toBe(all[all.length - 1])
    fireEvent.keyDown(all[all.length - 1], { key: 'Home' })
    expect(document.activeElement).toBe(all[0])
    // A key on a Preview button moves nothing.
    const libPreview = screen.getByRole('button', { name: `Preview ${LIB_NAME}` })
    libPreview.focus()
    fireEvent.keyDown(libPreview, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(libPreview)
    // What Enter presses is the first row on screen that matches: here a ready-made one, which the library has no word of.
    const box = screen.getByRole('searchbox', { name: 'Search templates' })
    const tpl = TEMPLATES.at(-1)
    await user.type(box, tpl.label)
    expect(libraryCard()).toBeNull()
    await user.keyboard('{Enter}')
    expect(onPick).toHaveBeenCalledTimes(1)
    expect(onPick.mock.calls[0][0]?.key).toBe(tpl.key)
  })

  it('while the library has a window of its own, its templates come only with a search', async () => {
    latchNotebookFlags({ notebook_widgets_w11_enabled: true, notebook_template_gallery_enabled: true })
    renderGallery()
    await act(async () => { await vi.dynamicImportSettled() })
    expect(document.querySelector('[data-template-library]')).toBeNull()
    expect(screen.getByRole('button', { name: 'Browse the Template library' })).toBeInTheDocument()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search templates' }), { target: { value: LIB_ONLY.toLowerCase() } })
    await vi.waitFor(() => expect(libraryCard()).not.toBeNull())
  })
})

describe('one way into the Template library per window', () => {
  const Section = ({ query, recent }) => <p>{`section told: "${query}", ${recent.join(' ')}`}</p>
  afterEach(() => __resetNotebookFlags())
  it.each([
    ['the gallery', { notebook_template_gallery_enabled: true }, 1],
    ['the style library', { notebook_style_library_enabled: true }, 1],
    ['neither', {}, 0],
  ])('with %s on, the window has its one row for it, and the note types only get the search and the recent ones', (_, flags, doors) => {
    latchNotebookFlags(flags)
    renderGallery({ kindSection: <Section />, recentKinds: ['trade_plan', 'thesis'] })
    expect(screen.getByText('section told: "", trade_plan thesis')).toBeInTheDocument()
    expect(screen.queryAllByRole('button', { name: /Template library/ })).toHaveLength(doors)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search templates' }), { target: { value: ' Gap ' } })
    expect(screen.getByText('section told: "gap", trade_plan thesis')).toBeInTheDocument()
    expect(screen.queryAllByRole('button', { name: /Browse the Template library/ })).toHaveLength(0)   // not an answer to it
  })
})
