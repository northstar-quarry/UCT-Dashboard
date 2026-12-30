// Task 11.16: the Template library's rows in the New note window, and the facts of an item's preview.
//
// A fake server answers the routes Task 11.12 will mount, in the plan's shapes (`GET /library` -> `{templates: [row]}`,
// each row the gallery `_summary` plus `group`, `contains`, `inYourTemplates`), and records every request, so a test
// that asks the wrong route, or asks for a preview with the member's data from a LIST, cannot pass on rendering alone.
// ⛔ Feedback is asserted by RENDERED TEXT.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, within, cleanup, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import TemplateLibrarySection, { IN_YOURS, SECTION_TITLE } from './TemplateLibrarySection'
import LibraryCardFacts, { FILLS_SENTENCE, cardLine, containsWords, updatedWords, usedByWords } from './LibraryCardFacts'
import { FAMILY_GROUPS, FAMILY_TEMPLATES, LIBRARY_GROUPS, familyKeeps } from '../../../lib/templateLibrary'
import { contractBody } from '../../../__fixtures__/contract'
import { FAMILIES } from '../../../lib/notebookTemplates'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * W11-R68: spec §10's "Categories follow a trader's routine" table, parsed from the spec itself (never retyped here):
 * `[{label, items}]`, one entry per `  - <Category>: <item> · <item>` line, each item as written (a description in
 * parentheses may follow its title).
 */
function specCategories() {
  const src = readFileSync(join(process.cwd(), '..', 'docs', 'superpowers', 'specs',
    '2026-10-24-notebook-widgets-phase2-design.md'), 'utf8').replace(/\r\n/g, '\n')
  const at = src.indexOf("Categories follow a trader's routine:")
  if (at < 0) return []
  const out = []
  for (const line of src.slice(at).split('\n').slice(1)) {
    const m = /^ {2}- ([^:]+): (.+)$/.exec(line)
    if (!m) break
    out.push({ label: m[1].trim(), items: m[2].split(' · ').map((x) => x.trim()) })
  }
  return out
}

/** The seed row a spec item names: the longest seed title the item is, or starts with followed by " (". */
function seedRowFor(item, seed) {
  const hits = seed.filter((r) => item === r.title || item.startsWith(`${r.title} (`))
  return hits.sort((a, b) => b.title.length - a.title.length)[0] || null
}

/** Merge step M4: the server's library groups, parsed from template_library.py's GROUPS tuple (never retyped). */
function serverGroups() {
  const src = readFileSync(join(process.cwd(), '..', 'api', 'services', 'journal_two', 'template_library.py'), 'utf8')
  const m = /^GROUPS\s*=\s*\((.*)\)\s*$/m.exec(src)
  return m ? [...m[1].matchAll(/\("([a-z_]+)",\s*"([^"]+)"\)/g)].map((x) => ({ key: x[1], label: x[2] })) : []
}

/** Merge step M3: the shipped official seed's live rows (Task 11.10), read from the JSON file (never retyped). */
function seedRows() {
  const src = readFileSync(join(process.cwd(), '..', 'api', 'services', 'journal_two', 'template_library_seed.json'), 'utf8')
  const seed = JSON.parse(src)
  const gone = new Set(Array.isArray(seed.retired) ? seed.retired : [])
  return seed.templates.filter((r) => !gone.has(r.seedKey))
}

vi.mock('../../../../../hooks/useBreakpoint', () => ({
  useIsPhone: () => false, useIsTouch: () => false, useIsTablet: () => false, useIsDesktop: () => true,
  useHasCoarsePointer: () => false, useHasNoHover: () => false,
}))

const row = (o) => ({
  title: 'Untitled', description: '', category: 'journal', author: 'UCT', firm: false, featured: true,
  itemType: 'style', usedBy: 0, helpfulCount: 0, updatedAt: '2026-10-03T14:00:00', contains: [],
  inYourTemplates: false, ...o,
})
// Deliberately NOT in group order: the section draws the groups in LIBRARY_GROUPS order, never the answer's.
const LIB = [
  row({ id: 'g-recap', title: 'Daily recap', group: 'after_close', description: 'closing the trading day',
    contains: ['P&L by setup', 'Win rate', 'Daily review', 'Mood', 'Focus', 'Rules kept'], usedBy: 12, helpfulCount: 3 }),
  row({ id: 'g-night', title: 'Night-before prep', group: 'night_before', description: 'planning tomorrow',
    contains: ['Watchlist routine'], usedBy: 1, inYourTemplates: true }),
  row({ id: 'g-open', title: 'Pre-market prep', group: 'before_open', description: 'the hour before the bell',
    contains: ['Gap scan', 'Levels'], category: 'trade_plan' }),
  row({ id: 'g-mind', title: 'Calm under fire', group: 'mindset', description: 'a reset after a loss' }),
]

let calls
const json = (status, body) => ({ ok: status < 400, status, json: async () => body })
function installServer({ library = LIB, status = 200 } = {}) {
  calls = []
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const u = new URL(String(url), 'http://x')
    const method = init.method || 'GET'
    calls.push({ path: u.pathname, method })
    if (u.pathname === '/api/j2/template-gallery/library' && method === 'GET') {
      return status === 200 ? json(200, { templates: library }) : json(status, {})
    }
    if (u.pathname.endsWith('/preview-mine')) return json(200, { slots: [], cards: [], tools: [], questions: [] })
    const m = u.pathname.match(/^\/api\/j2\/template-gallery\/([^/]+)$/)
    if (m && method === 'GET') return json(200, { template: { id: m[1], bodyJson: { type: 'doc', content: [] } } })
    return json(404, {})
  })
}

beforeEach(() => installServer())
afterEach(cleanup)

const rowOf = (id) => document.querySelector(`[data-library-row="${id}"]`)
const shownIds = () => [...document.querySelectorAll('[data-library-row]')].map((r) => r.getAttribute('data-library-row'))
async function mount(props = {}) {
  render(<TemplateLibrarySection {...props} />)
  await screen.findByRole('heading', { name: SECTION_TITLE })
  await waitFor(() => expect(shownIds().length).toBeGreaterThan(0))
}
/** An item's facts, as its preview shows them. */
const facts = (item) => render(<LibraryCardFacts item={item} />).container.querySelector('[data-library-facts]')

describe('a row, and the facts of its preview', () => {
  it('row_says_name_and_one_line; the facts are in the preview, never a zero', async () => {
    await mount()
    const recap = rowOf('g-recap')
    expect(recap).toHaveAccessibleName('Daily recap, from the Template library')
    expect(recap).toHaveAccessibleDescription('closing the trading day')
    expect(rowOf('g-night')).toHaveAccessibleDescription(`${IN_YOURS} · planning tomorrow`)
    // The row is calm: no author, no count, no list of what is inside.
    const all = document.querySelector('[data-template-library]').textContent
    expect(all).not.toMatch(/Used by|Updated|Contains|helpful|UCT/)
    cleanup()

    const f = facts(LIB[0])
    expect(within(f).getByText('closing the trading day')).toBeInTheDocument()
    expect(within(f).getByText('Contains: P&L by setup, Win rate, Daily review, Mood and 2 more')).toBeInTheDocument()
    expect(f.querySelector('[data-used-by]')).toHaveTextContent(/^by UCT · .* · Used by 12 traders · Updated Oct 3 · 3 found this helpful$/)
    expect(within(f).getByText(FILLS_SENTENCE)).toBeInTheDocument()
    cleanup()
    // An unused item reads "New", and nothing shows a zero.
    const mind = facts(LIB[3])
    expect(mind.querySelector('[data-used-by]')).toHaveTextContent(/ · New · Updated Oct 3$/)
    expect(mind.textContent).not.toMatch(/\b0\b|\(0\)/)
    // A template that holds no widget, routine or tracker has nothing of the member's to fill in.
    expect(within(mind).queryByText(FILLS_SENTENCE)).toBeNull()
    cleanup()
    expect(facts(LIB[1]).querySelector('[data-used-by]')).toHaveTextContent(/Used by 1 trader · Updated Oct 3$/)
  })

  it('the words, one rule each (a 0, a negative, a NaN and junk are all "New"; four names, then "and n more")', () => {
    for (const n of [0, -2, NaN, Infinity, '3', null, undefined]) expect(usedByWords(n)).toBe('New')
    expect(usedByWords(2)).toBe('Used by 2 traders')
    expect(containsWords(['A', '', 'B', 7, 'C', 'D', 'E'])).toBe('Contains: A, B, C, D and 1 more')
    expect(containsWords(['A', 'B', 'C', 'D'])).toBe('Contains: A, B, C, D')
    expect(containsWords([])).toBe('')
    // A naive stamp is UTC (W11-R15): 03:30 UTC on Oct 4 is still Oct 3 on the Eastern clock.
    expect(updatedWords('2026-10-04T03:30:00')).toBe('Updated Oct 3')
    expect(updatedWords('2026-10-04T03:30:00Z')).toBe('Updated Oct 3')
    expect(updatedWords('2026-10-04')).toBe('Updated Oct 4')
    expect(updatedWords('not a day')).toBe('')
  })

  it('a credit is the server\'s own line, drawn as it came; a card without a description says what it is and whose', () => {
    const credit = "Based on Alice Trader's Breakout checklist"
    expect(facts(row({ id: 'a', credit })).querySelector('[data-credit]').textContent).toBe(credit)
    const line = (itemType) => cardLine(row({ id: 'x', itemType, author: 'Alice Trader' }))
    expect(['widget_definition', 'routine', 'tracker', 'style', 'page_layout'].map(line)).toEqual([
      'Widget by Alice Trader', 'Routine by Alice Trader', 'Tracker by Alice Trader', 'Template by Alice Trader',
      'Page layout by Alice Trader'])
    expect(cardLine(row({ id: 'x', firm: true }))).toBe('Template by UCT')
    expect(cardLine(row({ id: 'x', description: 'planning tomorrow' }))).toBe('planning tomorrow')
  })

  it('list_rows_never_call_preview_mine (a fetch spy over the list)', async () => {
    await mount()
    expect(calls).toEqual([{ path: '/api/j2/template-gallery/library', method: 'GET' }])
    // CONTROL: the spy does see a preview with the member's data, once a row's Preview opens the detail.
    await userEvent.setup().click(screen.getByRole('button', { name: 'Preview Daily recap, from the Template library' }))
    await waitFor(() => expect(calls.filter((c) => c.path.endsWith('/preview-mine'))).toHaveLength(1))
    expect(calls.find((c) => c.path.endsWith('/preview-mine')).path).toBe('/api/j2/template-gallery/g-recap/preview-mine')
  })
})

describe('the Template library section', () => {
  it('rows_in_the_groups_order_and_search_matches_contains', async () => {
    await mount()
    // A trader's day in order (the server's groups), whatever order the answer had; one list, no headings inside it.
    const groups = shownIds().map((id) => LIB.find((r) => r.id === id).group)
    expect(groups).toEqual(['night_before', 'before_open', 'after_close', 'mindset'])
    expect(groups).toEqual(LIBRARY_GROUPS.map((g) => g.key).filter((k) => LIB.some((r) => r.group === k)))
    expect(screen.getByRole('group', { name: SECTION_TITLE })).toContainElement(rowOf('g-night'))
    expect(screen.getAllByRole('heading')).toHaveLength(1)
    cleanup()

    // A search matches what a template CONTAINS (lower-cased, as the picker hands it), not only its title.
    await mount({ query: 'gap scan' })
    expect(shownIds()).toEqual(['g-open'])
    cleanup()
    await mount({ query: 'reset after' })
    expect(shownIds()).toEqual(['g-mind'])
  })

  it('a row of a group this bundle does not know is left out, never drawn nowhere in particular', async () => {
    installServer({ library: [...LIB, row({ id: 'g-later', title: 'From a newer server', group: 'not_yet' })] })
    await mount()
    expect(shownIds()).not.toContain('g-later')
    expect(shownIds()).toHaveLength(LIB.length)
  })

  it("FAMILY_GROUPS is one mapping: the real chips, the server's real groups, each group under exactly ONE chip", () => {
    const groupKeys = serverGroups().map((g) => g.key)
    expect(groupKeys.length).toBeGreaterThan(5)                              // non-vacuity: the tuple was read
    expect(Object.keys(FAMILY_GROUPS).sort()).toEqual(FAMILIES.map((f) => f.key).sort())
    for (const list of Object.values(FAMILY_GROUPS)) for (const g of list) expect(groupKeys, g).toContain(g)
    for (const g of groupKeys) expect(Object.values(FAMILY_GROUPS).filter((l) => l.includes(g)).length, g).toBe(1)
  })

  it("LIBRARY_GROUPS is the server's template_library.GROUPS, key for key and word for word (M4)", () => {
    const server = serverGroups()
    expect(server.length).toBeGreaterThan(5)                                 // non-vacuity: the tuple was read
    expect(LIBRARY_GROUPS.map((g) => ({ key: g.key, label: g.label }))).toEqual(server)
  })

  it('W11-R68: every template of the spec §10 table is kept by exactly ONE chip, the one its spec category names', () => {
    const spec = specCategories()
    const seed = seedRows()
    const groups = serverGroups()
    expect(spec.length).toBe(groups.length)                                  // non-vacuity: every category line read
    expect(seed.length).toBeGreaterThan(20)                                  // non-vacuity: the seed was read
    // The owner's 2026-10-27 ruling: a template pinned by seed key (FAMILY_TEMPLATES) sits under that chip alone.
    const pinnedOf = (seedKey) => Object.keys(FAMILY_TEMPLATES).filter((f) => FAMILY_TEMPLATES[f].includes(seedKey))
    const chipOf = (groupKey) => FAMILIES.filter((f) => FAMILY_GROUPS[f.key].includes(groupKey)).map((f) => f.key)
    const seen = new Set()
    for (const { label, items } of spec) {
      const group = groups.find((g) => g.label === label)
      expect(group, label).toBeTruthy()                                      // the spec's category is a server group
      for (const item of items) {
        const r = seedRowFor(item, seed)
        expect(r, item).toBeTruthy()                                         // the spec's template ships
        expect(r.group, r.title).toBe(group.key)                             // ...in the spec's category
        const keptBy = FAMILIES.filter((f) => familyKeeps(f.key, r)).map((f) => f.key)
        expect(keptBy.length, r.title).toBe(1)                               // exactly one chip...
        const pinned = pinnedOf(r.seedKey)
        expect(keptBy, r.title).toEqual(pinned.length ? pinned : chipOf(group.key))   // ...its override's, else its spec category's
        seen.add(r.seedKey)
      }
    }
    expect(seed.filter((r) => !seen.has(r.seedKey)).map((r) => r.title)).toEqual([])   // no shipped row outside the table
    // The coordinator's reading of the table (W11-R68), pinned: routine prep is a ritual, the check-in is Mindset.
    const chip = (title) => FAMILIES.filter((f) => familyKeeps(f.key, seed.find((r) => r.title === title))).map((f) => f.key)
    for (const t of ['Night-before prep', 'Pre-market prep', 'Morning routine']) expect(chip(t), t).toEqual(['rituals'])
    expect(chip('Pre-session check-in')).toEqual(['mind'])
  })

  it("the owner's chip ruling (2026-10-27): three templates sit under Around a trade by SEED KEY, the rest by group", () => {
    const seed = seedRows()
    expect(seed.length).toBeGreaterThan(20)                                  // non-vacuity: the real seed was read
    const byTitle = (title) => seed.find((r) => r.title === title)
    const chip = (r) => FAMILIES.filter((f) => familyKeeps(f.key, r)).map((f) => f.key)
    // The three pinned templates, found by their shipped TITLE (never the key the override names), land in trades.
    for (const t of ['Trade plan (one idea)', 'Options trade plan', 'Trade replay and rules check']) {
      expect(byTitle(t), t).toBeTruthy()
      expect(chip(byTitle(t)), t).toEqual(['trades'])
    }
    // during_day is a ritual group now: its other template, Mid-day and risk check, is a ritual.
    expect(byTitle('Mid-day and risk check').group).toBe('during_day')
    expect(chip(byTitle('Mid-day and risk check'))).toEqual(['rituals'])
    // A template with no override follows its group, also beside a pinned neighbour in the same group.
    expect(chip(byTitle("Tag today's trades"))).toEqual(['rituals'])        // after_close, like Trade replay and rules check
    expect(chip(byTitle('Setup study'))).toEqual(['research'])              // playbook, like Options trade plan
    // The same rows without their seed key fall back to their group: the override is by key, never by title.
    expect(chip({ ...byTitle('Trade replay and rules check'), seedKey: undefined })).toEqual(['rituals'])
    // Every override names a live seed row, under exactly one chip that is a real chip.
    const live = new Set(seed.map((r) => r.seedKey))
    const pinned = Object.entries(FAMILY_TEMPLATES).flatMap(([f, keys]) => keys.map((k) => [f, k]))
    expect(pinned.length).toBe(3)
    for (const [f, k] of pinned) {
      expect(FAMILIES.map((x) => x.key), f).toContain(f)
      expect(live.has(k), k).toBe(true)
      expect(pinned.filter(([, other]) => other === k).length, k).toBe(1)
    }
    // Every chip keeps at least one shipped template; "Around a trade" is never empty.
    for (const fam of FAMILIES) expect(seed.filter((r) => familyKeeps(fam.key, r)).length, fam.key).toBeGreaterThan(0)
    expect(seed.filter((r) => familyKeeps('trades', r)).map((r) => r.title).sort())
      .toEqual(['Options trade plan', 'Trade plan (one idea)', 'Trade replay and rules check'])
  })

  it("every template of the server's REAL /library answer has its row (contract fixture)", async () => {
    // I-2: the answer is the recorded contract fixture (`template-gallery.library`), so a server shape change reds a
    // client test here.
    const rows = contractBody('template-gallery.library').templates
    expect(rows.length).toBeGreaterThan(20)                                  // non-vacuity: the real list
    expect(rows.every((r) => typeof r.seedKey === 'string' && r.seedKey)).toBe(true)   // the server sends the key
    installServer({ library: rows })
    await mount()
    expect(shownIds().sort()).toEqual(rows.map((r) => r.id).sort())
    for (const r of rows) expect(rowOf(r.id)).toHaveAccessibleName(`${r.title}, from the Template library`)
  })

  it('onMatches reports how many templates the section shows, and whether the list has answered', async () => {
    const seen = []
    const onMatches = (n, settled) => seen.push([n, settled])
    const { rerender, unmount } = render(<TemplateLibrarySection onMatches={onMatches} query="gap scan" />)
    expect(seen.at(-1)).toEqual([0, false])                                  // "not yet", not "none"
    await waitFor(() => expect(seen.at(-1)).toEqual([1, true]))
    rerender(<TemplateLibrarySection onMatches={onMatches} query="" />)
    await waitFor(() => expect(seen.at(-1)).toEqual([LIB.length, true]))
    rerender(<TemplateLibrarySection onMatches={onMatches} query="zzzz no such thing" />)
    await waitFor(() => expect(seen.at(-1)).toEqual([0, true]))
    rerender(<TemplateLibrarySection onMatches={onMatches} query="" />)
    await waitFor(() => expect(seen.at(-1)[0]).toBe(LIB.length))
    unmount()
    expect(seen.at(-1)[0]).toBe(0)                                           // gone: it shows nothing
  })

  it('a search that matches nothing shows no section (the picker says "no match"); a dark route shows none', async () => {
    render(<TemplateLibrarySection query="zzzz no such thing" />)
    await waitFor(() => expect(calls.length).toBe(1))
    expect(screen.queryByRole('heading', { name: SECTION_TITLE })).toBeNull()
    cleanup()
    installServer({ status: 404 })
    render(<TemplateLibrarySection />)
    await waitFor(() => expect(calls.length).toBe(1))
    await new Promise((r) => setTimeout(r, 0))
    expect(document.querySelector('[data-template-library]')).toBeNull()
  })

  it('another refusal is a sentence on screen, never silence', async () => {
    installServer({ status: 500 })
    render(<TemplateLibrarySection />)
    expect(await screen.findByText("That didn't go through. Try again.")).toBeInTheDocument()
  })
})
