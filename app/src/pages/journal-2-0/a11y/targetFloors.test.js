// app/src/pages/journal-2-0/a11y/targetFloors.test.js
//
// Wave 10 follow-up F5: the Notebook's small targets, held to WCAG 2.5.8's 24 px.
//
//   * proof walk 10E-1 9b (axe `target-size`, all three themes): the Search filters
//     toggle was 22x22 -- and it sat ON TOP of the "Clear search" x, both at
//     `right: 6px`, so with a query typed a click on the x opened the filters;
//   * design review D-6: at 1200 px the editor's formatting row rendered 22 px tall
//     (B, I, H1, ...), a folder row's actions 20-23 px wide, the tag rename pencil
//     20x12;
//   * keyboard review A2R-10: the row checkboxes were 16x16 at 820 (their 44 px label
//     takes the tap; the control a keyboard or switch user lands on did not).
//
// ⛔ A STRUCTURAL RAIL, NOT THE VERDICT. jsdom lays nothing out; the measured boxes are
// the proof walk's before/after (docs/notebook/proof/f5-*/geometry.json). What this
// holds is the declarations that produce them -- including WHERE each floor lives: a
// selector stronger than the touch tier's bare `.toolBtn` would pull a phone's 44 down.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripComments } from './cssAudit'
import { MQ } from '../../../styles/breakpoints'

const J2 = join(process.cwd(), 'src', 'pages', 'journal-2-0')
const NB = join(J2, 'components', 'notebook')
const read = (p) => readFileSync(p, 'utf8')

/**
 * Every innermost rule with the @media it sits in (null = none), in source order:
 * `{ media, selector, decls: Map(prop -> value) }`. Nested at-rules are flattened to
 * their innermost @media, which is all these files use.
 */
function rulesWithMedia(css) {
  const text = stripComments(css)
  const out = []
  const walk = (s, media) => {
    let i = 0
    while (i < s.length) {
      const open = s.indexOf('{', i)
      if (open < 0) return
      const head = s.slice(i, open).trim()
      let depth = 1
      let j = open + 1
      while (j < s.length && depth) {
        if (s[j] === '{') depth += 1
        else if (s[j] === '}') depth -= 1
        j += 1
      }
      const body = s.slice(open + 1, j - 1)
      if (head.startsWith('@media')) walk(body, head.replace(/^@media\s*/, '').trim())
      else if (!head.startsWith('@')) {
        const decls = new Map()
        for (const m of body.matchAll(/([-a-zA-Z]+)\s*:\s*([^;]+?)\s*(?:;|$)/g)) decls.set(m[1].toLowerCase(), m[2].trim())
        for (const sel of head.split(',').map((x) => x.trim()).filter(Boolean)) out.push({ media, selector: sel, decls })
      }
      i = j
    }
  }
  walk(text, null)
  return out
}

/** Does this rule stand in a block for `media` (null = in none)? One block can be for several: `(max-width: 1024px), (hover: none)`. */
const isFor = (r, media) => r.media === media || (r.media !== null && r.media.split(',').some((q) => q.trim() === media))
/** The last value `prop` resolves to for `selector` under `media` (null = base rules). */
function lastDecl(rules, selector, prop, media = null) {
  let v
  for (const r of rules) if (r.selector === selector && isFor(r, media) && r.decls.has(prop)) v = r.decls.get(prop)
  return v
}
const px = (v) => {
  const m = /^(-?\d+(?:\.\d+)?)px$/.exec(String(v || '').trim())
  if (!m) throw new Error(`not a px length: ${v}`)
  return Number(m[1])
}
const TOUCH = '(max-width: 1024px)'

describe('non-vacuity: the parser sees rules, and the @media each sits in', () => {
  it('reads a base rule and a touch-tier rule of the same selector apart', () => {
    const rules = rulesWithMedia(read(join(NB, 'FolderSidebar.module.css')))
    expect(rules.length).toBeGreaterThan(50)
    expect(lastDecl(rules, '.rowOptions', 'min-width', TOUCH)).toBe('var(--tap-min, 44px)')
    expect(lastDecl(rules, '.rowOptions', 'min-width')).toBe('24px')
  })
})

describe('the Search filters toggle and the Clear search x (FolderSidebar.module.css)', () => {
  const rules = rulesWithMedia(read(join(NB, 'FolderSidebar.module.css')))
  const box = (sel) => ({
    right: px(lastDecl(rules, sel, 'right')),
    w: px(lastDecl(rules, sel, 'width')),
    h: px(lastDecl(rules, sel, 'height')),
  })

  it('both are at least 24x24 (axe target-size, WCAG 2.5.8)', () => {
    for (const sel of ['.searchFilterToggle', '.searchClear']) {
      const b = box(sel)
      expect(b.w, `${sel} width`).toBeGreaterThanOrEqual(24)
      expect(b.h, `${sel} height`).toBeGreaterThanOrEqual(24)
    }
  })

  it('they no longer share a spot: the x sits wholly to the left of the toggle', () => {
    const t = box('.searchFilterToggle')
    const c = box('.searchClear')
    expect(c.right, 'the x starts where the toggle ends (or further left)').toBeGreaterThanOrEqual(t.right + t.w)
  })

  it('the input keeps its text clear of both', () => {
    const c = box('.searchClear')
    expect(px(lastDecl(rules, '.searchInput', 'padding-right'))).toBeGreaterThanOrEqual(c.right + c.w)
  })

  it('control: the old declarations (both at right 6px, 22 and 20 px) fail these checks', () => {
    const old = rulesWithMedia(`.searchFilterToggle { position:absolute; right:6px; width:22px; height:22px }
      .searchClear { position:absolute; right:6px; width:20px; height:20px }`)
    expect(px(lastDecl(old, '.searchFilterToggle', 'width'))).toBeLessThan(24)
    expect(px(lastDecl(old, '.searchClear', 'right')))
      .toBeLessThan(px(lastDecl(old, '.searchFilterToggle', 'right')) + px(lastDecl(old, '.searchFilterToggle', 'width')))
  })
})

describe('the editor formatting row (NoteEditorPage.module.css, D-6)', () => {
  const rules = rulesWithMedia(read(join(NB, 'NoteEditorPage.module.css')))

  it('a tool is at least 24 px on both axes at every width', () => {
    expect(px(lastDecl(rules, '.toolBtn', 'min-width'))).toBeGreaterThanOrEqual(24)
    expect(px(lastDecl(rules, '.toolBtn', 'height'))).toBeGreaterThanOrEqual(24)
  })

  it("the touch tier's 44 px floor wins on both: the same selector, LATER in the file", () => {
    expect(lastDecl(rules, '.toolBtn', 'min-height', TOUCH)).toBe('var(--tap-min, 44px)')
    expect(lastDecl(rules, '.toolBtn', 'min-width', TOUCH)).toBe('var(--tap-min, 44px)')
    const at = (media) => rules.findIndex((r) => r.selector === '.toolBtn' && r.media === media && r.decls.has('min-width'))
    expect(at(null)).toBeGreaterThanOrEqual(0)
    expect(at(TOUCH)).toBeGreaterThan(at(null))
  })

  it('no stronger selector and no other query gives a tool a size of its own (it would outrank the 44)', () => {
    const sized = (r) => ['height', 'width', 'min-height', 'min-width', 'max-height', 'max-width'].some((d) => r.decls.has(d))
    const leaks = (list) => list.filter((r) => /\.toolBtn\b/.test(r.selector) && sized(r) && (r.selector !== '.toolBtn' || ![null, TOUCH].includes(r.media)))
    expect(leaks(rules).map((r) => `${r.media || 'base'} ${r.selector}`)).toEqual([])
    // control: the old desktop floor, written without its query
    expect(leaks(rulesWithMedia('.toolbarRow .toolBtn { min-height: 24px; }'))).toHaveLength(1)
  })
})

// Wave 10 lane D3P (D-3 PHONE), then the notebook phone pass (2026-10-10). At 390 px the formatting row wrapped to ~8 rows
// and the note's title fell below the first screen (lane L3, measured); a phone then folded most tools away behind a toggle.
// Now the format bar is ONE line at every width: where it does not fit it slides sideways, nothing on it is folded away, and
// Insert stays at its end. The rendered half (which controls stand on it and in what order) is
// components/notebook/NoteEditorPage.phoneFormat.test.jsx.
// The canonical phone query, imported rather than restated (review M-4b).
const PHONE = MQ.phone
const BAR = /\.(toolbarRow|toolGroup|toolBtn|farTools|insertBtn)(?![\w-])(?!.*::)/   // the scroll bar (`::`) is no tool
describe('the format bar is one sliding line at every width (NoteEditorPage.module.css)', () => {
  const rules = rulesWithMedia(read(join(NB, 'NoteEditorPage.module.css')))
  /** What would fold a tool away or break the line in two. The touch tier's own tools are the one exception: a desktop has
   *  no camera to point at a page, and its Undo is on the keyboard. */
  const breaks = (list) => list.filter((r) => BAR.test(r.selector) && (
    (r.decls.get('display') === 'none' && !(r.media === null && /\.touchTools$/.test(r.selector)))
    || /^wrap/.test(r.decls.get('flex-wrap') || '')
    || (r.selector === '.toolbarRow' && r.decls.has('overflow-x') && r.decls.get('overflow-x') !== 'auto')))

  it('it slides inside itself, and no tool on it shrinks or breaks its words', () => {
    expect(lastDecl(rules, '.toolbarRow', 'display')).toBe('flex')
    expect(lastDecl(rules, '.toolbarRow', 'overflow-x')).toBe('auto')
    expect(lastDecl(rules, '.toolbarRow', 'max-width')).toBe('100%')
    expect(lastDecl(rules, '.toolbarRow > *', 'flex-shrink')).toBe('0')
    expect(lastDecl(rules, '.toolBtn', 'flex')).toBe('none')
    expect(lastDecl(rules, '.toolBtn', 'white-space')).toBe('nowrap')
  })

  it('nothing folds a tool away or wraps the line, at any width', () => {
    expect(breaks(rules).map((r) => `${r.media || 'base'} ${r.selector}`)).toEqual([])
    expect(lastDecl(rules, '.toolGroup.touchTools', 'display', TOUCH)).toBe('inline-flex')
    expect(lastDecl(rules, '.toolBtn.touchTools', 'display', TOUCH)).toBe('inline-flex')
  })

  it('Insert stays at the end of the line, on a ground of its own that hides what slides under it', () => {
    expect(lastDecl(rules, '.insertBtn', 'position')).toBe('sticky')
    expect(lastDecl(rules, '.insertBtn', 'right')).toBe('0')
    const grounds = rules.filter((r) => /\.insertBtn/.test(r.selector) && r.decls.has('background')).map((r) => r.decls.get('background'))
    expect(grounds.length).toBeGreaterThan(2)
    for (const g of grounds) expect(g).toMatch(/var\(--nb-ground, var\(--bg\)\)$/)   // the page's, or its card's: a wash alone would let the tools show through
  })

  it('on a phone it stays at the top while the note scrolls under it', () => {
    expect(lastDecl(rules, '.toolbarRow', 'position', PHONE)).toBe('sticky')
    expect(lastDecl(rules, '.toolbarRow', 'top', PHONE)).toBe('0')
  })

  it('CONTROL: the old fold, a wrapping row and a hidden tool are each caught', () => {
    const bad = rulesWithMedia(`@media (max-width: 640px) { .toolbarRow:not([data-format-open]) .farTools { display: none; } }
      .toolbarRow { flex-wrap: wrap; } @media (max-width: 640px) { .toolBtn { display: none; } } .toolGroup.touchTools { display: none; }`)
    expect(breaks(bad)).toHaveLength(3)
  })
})

// The note's top row on a phone (measured at 390x844 before: the title sat ~550 CSS px down, under a header wrapping to three
// rows). It is one row now: how the note is saved, AI, Share and "…" (NoteEditorPage.phoneHeader.test.jsx); the back button
// is the round one beside it, and Share is its icon with its name kept.
describe('the note\'s top row on a phone (NoteEditorPage.module.css)', () => {
  const rules = rulesWithMedia(read(join(NB, 'NoteEditorPage.module.css')))
  const HEADER = /\.(header|headerTitle|headerControls|savedIndicator|chromeBtn|backBtn|aiGroup|shareSlot|tourWrap|phoneIconLabel)(?![\w-])/
  const hidden = (list) => list.filter((r) => HEADER.test(r.selector) && r.decls.get('display') === 'none').map((r) => `${r.media || 'base'} ${r.selector}`)

  it('only the back button goes, and only there: its round twin does the same', () => {
    expect(hidden(rules)).toEqual([`${PHONE} .backBtn`])
  })

  it('the word Share is out of sight, not gone: a reader of the screen still hears it', () => {
    expect(lastDecl(rules, '.phoneIconLabel', 'position', PHONE)).toBe('absolute')
    expect(lastDecl(rules, '.phoneIconLabel', 'clip', PHONE)).toBe('rect(0 0 0 0)')
    expect(rules.some((r) => r.selector === '.phoneIconLabel' && r.media !== PHONE)).toBe(false)
  })

  it('every button of the row is a finger target on the touch tier, on both axes', () => {
    for (const sel of ['.chromeBtn', '.mainBtn', '.secondBtn', '.draftBannerBtn', '.lockBannerBtn', '.chip', '.inboxDrop']) {
      expect(lastDecl(rules, sel, 'min-height', TOUCH), sel).toBe('var(--tap-min, 44px)')
      expect(lastDecl(rules, sel, 'min-width', TOUCH), sel).toBe('var(--tap-min, 44px)')
    }
  })

  it('CONTROL: a header control hidden at another width, or another one hidden on a phone, is caught', () => {
    const bad = rulesWithMedia('.shareSlot { display: none; } @media (max-width: 640px) { .aiGroup { display: none; } .backBtn { display: none; } }')
    expect(hidden(bad)).toEqual(['base .shareSlot', `${PHONE} .aiGroup`, `${PHONE} .backBtn`])
  })
})

// Wave 10 lane D3P (design re-check N-3): at 390 px the open "Options for this note" panel hung
// ~13 rows down from its door, under the orb cluster and below the fold
// (Delete). On a phone it is pinned to the viewport ABOVE the bottom band and scrolls inside
// itself. The band is DERIVED from the things that make it, never retyped: move any of
// them up and this reds.
describe('D3P N-3: on a phone the open options panel sits above the bottom band (NoteMoreMenu.module.css)', () => {
  const rules = rulesWithMedia(read(join(NB, 'NoteMoreMenu.module.css')))
  const SRC = join(process.cwd(), 'src')
  /** A length or a calc() split into its TOP-LEVEL terms, each with the sign in front of it and
   *  the px it carries (`env(x, 0px)` carries 0; `var(--y, 48px)` carries its fallback). Signed
   *  (review M-4c): an unsigned sum reads `- 168px` and `+ 168px` as the same cap. CSS calc() puts
   *  whitespace round a binary + or -, which is what tells an operator from a negative number. */
  const signedTerms = (v) => {
    let s = String(v || '').trim()
    const inner = /^calc\((.*)\)$/s.exec(s)
    if (inner) s = inner[1]
    const terms = []
    let depth = 0; let sign = 1; let cur = ''
    for (let i = 0; i < s.length; i += 1) {
      const c = s[i]
      if (c === '(') depth += 1
      else if (c === ')') depth -= 1
      if (depth === 0 && (c === '+' || c === '-') && /\s/.test(s[i - 1] || '') && /\s/.test(s[i + 1] || '')) {
        if (cur.trim()) terms.push({ sign, text: cur.trim() })
        sign = c === '-' ? -1 : 1
        cur = ''
        continue
      }
      cur += c
    }
    if (cur.trim()) terms.push({ sign, text: cur.trim() })
    return terms.map((t) => ({ ...t, px: [...t.text.matchAll(/(\d+(?:\.\d+)?)px/g)].reduce((a, m) => a + Number(m[1]), 0) }))
  }
  const pxSum = (v) => signedTerms(v).reduce((a, t) => a + t.sign * t.px, 0)
  const hubConst = (name) => Number(new RegExp(`export const ${name} = (\\d+)`).exec(read(join(SRC, 'hub', 'constants.js')))[1])
  const orb = rulesWithMedia(read(join(SRC, 'components', 'voice', 'FloatingOrb.module.css')))
  const band = () => ({
    hubPad: hubConst('BOTTOM_OFFSET_PX') + hubConst('PAD_PX'),
    orb: pxSum(lastDecl(orb, '.orbCluster', 'bottom', TOUCH)) + px(lastDecl(orb, '.orb', 'height')),
  })

  it('non-vacuity: every part of the band was read, and each is a real height', () => {
    const b = band()
    expect(b.hubPad).toBeGreaterThan(100)
    expect(b.orb).toBeGreaterThan(40)
  })

  it('phone: pinned to the viewport, its bottom edge above the highest thing in the band', () => {
    expect(lastDecl(rules, '.panel', 'position', PHONE)).toBe('fixed')
    const bottom = pxSum(lastDecl(rules, '.panel', 'bottom', PHONE))
    const highest = Math.max(...Object.values(band()))
    expect(bottom, JSON.stringify(band())).toBeGreaterThan(highest)
  })

  it('phone: it cannot run under the top bar or off the screen -- capped, and it scrolls inside', () => {
    expect(lastDecl(rules, '.panel', 'overflow-y')).toBe('auto')
    expect(rules.some((r) => r.selector === '.panel' && r.media === PHONE && r.decls.has('overflow-y'))).toBe(false)
    const cap = lastDecl(rules, '.panel', 'max-height', PHONE)
    expect(cap).toMatch(/var\(--mobile-topbar-h/)
    // the cap takes AWAY the top bar and the panel's own bottom offset (plus a gap), so top +
    // height stays on screen. Read by sign: a term that is added back is not taken away.
    const terms = signedTerms(cap)
    const isTopbar = (t) => /--mobile-topbar-h/.test(t.text)
    expect(terms.some((t) => t.sign < 0 && isTopbar(t)), `the top bar is subtracted: ${cap}`).toBe(true)
    expect(terms.filter((t) => t.sign > 0).reduce((a, t) => a + t.px, 0), `no px is added back: ${cap}`).toBe(0)
    const takenAway = terms.filter((t) => t.sign < 0 && !isTopbar(t)).reduce((a, t) => a + t.px, 0)
    expect(takenAway).toBeGreaterThanOrEqual(pxSum(lastDecl(rules, '.panel', 'bottom', PHONE)))
  })

  it('CONTROL (M-4c): the sign is read -- a cap that ADDS its offset back, or a bottom subtracted, fails', () => {
    const flipped = signedTerms('calc(100dvh - var(--mobile-topbar-h, 48px) + 168px)')
    expect(flipped.filter((t) => t.sign > 0).reduce((a, t) => a + t.px, 0)).toBe(168)
    expect(pxSum('calc(env(safe-area-inset-bottom, 0px) - 160px)')).toBe(-160)
    expect(pxSum('calc(env(safe-area-inset-bottom, 0px) + 160px)')).toBe(160)
  })

  it('above 640 px nothing changed: the panel still hangs from its door', () => {
    expect(lastDecl(rules, '.panel', 'position')).toBe('absolute')
    const leaks = rules.filter((r) => r.selector === '.panel' && r.media !== PHONE && r.decls.get('position') === 'fixed')
    expect(leaks).toEqual([])
  })

  it('CONTROL: a panel whose bottom sits inside the band fails the check', () => {
    const low = rulesWithMedia('@media (max-width: 640px) { .panel { position: fixed; bottom: calc(env(safe-area-inset-bottom, 0px) + 120px); } }')
    expect(pxSum(lastDecl(low, '.panel', 'bottom', PHONE))).toBeLessThanOrEqual(Math.max(...Object.values(band())))
  })
})

// A folder's and a tag's actions are its one "…" (`.rowOptions`); a fold's own button, "New folder", is `.foldAction`.
describe('the "…" of a sidebar row and the button of a fold (FolderSidebar.module.css, D-6)', () => {
  const rules = rulesWithMedia(read(join(NB, 'FolderSidebar.module.css')))

  it.each(['.rowOptions', '.foldAction'])('%s has a 24 px floor on both axes', (sel) => {
    expect(px(lastDecl(rules, sel, 'min-width'))).toBeGreaterThanOrEqual(24)
    expect(px(lastDecl(rules, sel, 'min-height'))).toBeGreaterThanOrEqual(24)
  })

  it.each(['.rowOptions', '.foldAction'])('%s keeps its 44 px floor on the touch tier', (sel) => {
    expect(lastDecl(rules, sel, 'min-width', TOUCH)).toBe('var(--tap-min, 44px)')
    expect(lastDecl(rules, sel, 'min-height', TOUCH)).toBe('var(--tap-min, 44px)')
  })

  it('the "…" is always drawn on the touch tier, where nothing hovers', () => {
    expect(lastDecl(rules, '.rowOptions', 'opacity')).toBe('0')
    expect(lastDecl(rules, '.rowOptions', 'opacity', TOUCH)).toBe('1')
  })
})

describe('the row checkboxes on the touch tier (A2R-10)', () => {
  it.each([
    ['NoteCard.module.css', join(NB, 'NoteCard.module.css')],
    ['NotesTableView.module.css', join(NB, 'NotesTableView.module.css')],
  ])('%s: the checkbox itself is at least 24x24, inside its 44 px label', (_name, file) => {
    const rules = rulesWithMedia(read(file))
    expect(px(lastDecl(rules, '.selectBox input', 'width', TOUCH))).toBeGreaterThanOrEqual(24)
    expect(px(lastDecl(rules, '.selectBox input', 'height', TOUCH))).toBeGreaterThanOrEqual(24)
    expect(lastDecl(rules, '.selectBox', 'min-height', TOUCH)).toBe('var(--tap-min)')
  })
})

// Wave 10 lane K2 (keyboard walk row S6-02 at 820 px): after F5 the row checkboxes passed, and
// the one target left under 24 px was a folder row's NAME button, 20x44 -- squeezed by the
// chevron and four 44 px row actions on the same line. Those four are one "…" now, so the row
// stays on one line. Structural, like the rest of this file; the verdict is the walk's own row
// (docs/notebook/evidence/a11y-k2-keyboard-2026-09-28/).
describe('a folder row keeps its name tappable on the touch tier (S6-02)', () => {
  const rules = rulesWithMedia(read(join(NB, 'FolderSidebar.module.css')))

  it('the name button has a 44 px width floor on the touch tier (it was `min-width: 0`)', () => {
    expect(lastDecl(rules, '.rowWrap .row', 'min-width')).toBe('0')
    expect(lastDecl(rules, '.rowWrap .row', 'min-width', TOUCH)).toBe('var(--tap-min, 44px)')
  })

  it('...and its one "…" stands beside the name, in the row and not over it', () => {
    expect(lastDecl(rules, '.rowOptions', 'position')).toBe('absolute')
    expect(lastDecl(rules, '.rowOptions', 'position', TOUCH)).toBe('static')
    const row = read(join(NB, 'FolderSidebar.jsx')).split('className={`${styles.rowWrap} ${styles.folderRow}')[1]
    expect(row, 'the folder row was not found').toBeTruthy()
    const line = row.slice(0, row.indexOf('styles.childrenList'))
    expect(line.match(/<RowOptions/g)).toHaveLength(1)
    expect(line).not.toMatch(/foldAction|tagRenameActionBtn/)
  })

  it('CONTROL: a touch tier without the floor fails the check', () => {
    const old = rulesWithMedia('.rowWrap .row { flex: 1; min-width: 0; } @media (max-width: 1024px) { .row { min-height: 44px; } }')
    expect(lastDecl(old, '.rowWrap .row', 'min-width', TOUCH)).toBeUndefined()
  })
})

// Wave 10 lane L3 (clause 6c, "no layout regressions at 390/820/1200"): three targets the
// layout instrument measured under 24 px with no spacing to excuse them
// (docs/notebook/proof/l3-layout-0e72ad573/before/run.json; after/ holds the re-measure):
//   * a timeline note bar, 81x20 at 1200, stacked 3 px from the next bar;
//   * a tag's "Remove tag" x, 20x20 at 1200, within 12 px of the Subtitle field;
//   * a calendar note chip, 22.3 px tall at 820 and 1200, beside the hub's fixed
//     "Notebook actions" button at 820.
// Structural, like the rest of this file; the rendered verdict is the instrument's.
describe('L3: the timeline bar, the tag remove x and the calendar chip reach 24 px', () => {
  // Both views draw a note with the ONE chip of noteViews.module.css.
  const timeline = rulesWithMedia(read(join(NB, 'noteViews.module.css')))
  const tags = rulesWithMedia(read(join(NB, 'NoteTagsField.module.css')))

  it.each(['NoteTimelineView.jsx', 'NoteCalendarView.jsx'])('%s draws a note with that chip, and no size of its own', (file) => {
    const src = read(join(NB, file))
    expect(src).toMatch(/import v from '\.\/noteViews\.module\.css'/)
    expect(src).toMatch(/className=\{v\.chip\}/)
    const own = rulesWithMedia(read(join(NB, file.replace('.jsx', '.module.css'))))
    expect(own.filter((r) => /\.chip\b/.test(r.selector))).toEqual([])
  })

  it('a timeline bar has a 24 px height floor outside any @media', () => {
    expect(px(lastDecl(timeline, '.chip', 'min-height'))).toBeGreaterThanOrEqual(24)
  })

  it("...and the touch tier's 44 px floor still wins: same selector, LATER in the file", () => {
    const base = timeline.findIndex((r) => r.selector === '.chip' && r.media === null && r.decls.has('min-height'))
    const touch = timeline.findIndex((r) => r.selector === '.chip' && r.media === TOUCH && r.decls.has('min-height'))
    expect(lastDecl(timeline, '.chip', 'min-height', TOUCH)).toBe('var(--tap-min)')
    expect(base, 'the base floor exists').toBeGreaterThanOrEqual(0)
    expect(touch, 'the touch floor comes after it').toBeGreaterThan(base)
  })

  it('the tag remove x is at least 24x24, and keeps its 44 px floor on the touch tier', () => {
    expect(px(lastDecl(tags, '.remove', 'width'))).toBeGreaterThanOrEqual(24)
    expect(px(lastDecl(tags, '.remove', 'height'))).toBeGreaterThanOrEqual(24)
    expect(lastDecl(tags, '.remove', 'min-height', TOUCH)).toBe('var(--tap-min)')
    expect(lastDecl(tags, '.remove', 'min-width', TOUCH)).toBe('var(--tap-min)')
  })

  it('CONTROL: the measured declarations (20 px bar, 20x20 x, no chip floor) fail these checks', () => {
    const old = rulesWithMedia(`.chip { padding: 2px 8px; font-size: 12px; }
      .remove { width: 20px; height: 20px; }
      @media (max-width: 1024px) { .chip { min-height: var(--tap-min); } }`)
    expect(lastDecl(old, '.chip', 'min-height')).toBeUndefined()
    expect(px(lastDecl(old, '.remove', 'width'))).toBeLessThan(24)
  })
})

// Wave 10 lane WK (proof walk wk-7bd834b9f, clause 6c). The find bar's OWN sibling
// controls (`.navBtn`/`.closeBtn`/`.textBtn`) already floor to --tap-min at the touch
// tier; the find input itself was the one left out -- measured 248x18 at 390 and
// 195x18 at 820 (geometry sweep, `tag: INPUT`, `control: "Find in note"`, surface
// ed-find). Below the product's own 24 px WCAG floor this file otherwise holds
// everything to, not merely the stricter 44 px instrument reading.
describe('WK: the Find-in-note input gets the same touch floor as its row-mates (NoteFindBar.module.css)', () => {
  const find = rulesWithMedia(read(join(NB, 'NoteFindBar.module.css')))

  it('the input floors to --tap-min at the touch tier, same as .navBtn/.closeBtn/.textBtn', () => {
    expect(lastDecl(find, '.input', 'min-height', TOUCH)).toBe('var(--tap-min, 44px)')
    expect(lastDecl(find, '.navBtn', 'min-height', TOUCH)).toBe('var(--tap-min, 44px)')
    expect(lastDecl(find, '.closeBtn', 'min-height', TOUCH)).toBe('var(--tap-min, 44px)')
  })

  it('the floor is TOUCH-ONLY: no min-height on `.input` outside the touch query', () => {
    const leaks = find.filter((r) => r.selector === '.input' && r.media !== TOUCH && r.decls.has('min-height'))
    expect(leaks.map((r) => r.media || 'base')).toEqual([])
  })

  it('the field fills its place at every width, and its text is 16 px on touch (iOS would zoom the page)', () => {
    expect(lastDecl(find, '.input', 'width')).toBe('100%')
    expect(find.some((r) => r.selector === '.input' && r.media === PHONE)).toBe(false)
    expect(lastDecl(find, '.input', 'font-size', TOUCH)).toBe('var(--text-typed)')
    expect(read(join(J2, '..', '..', 'styles', 'tokens.css'))).toMatch(/--text-typed: max\(16px, /)
  })

  it('CONTROL: the measured declaration (font-size only, no min-height) fails the floor check', () => {
    const old = rulesWithMedia(`@media (max-width: 1024px) { .input { font-size: 16px; } }`)
    expect(lastDecl(old, '.input', 'min-height', TOUCH)).toBeUndefined()
  })
})

// The Notebook's windows and pages draw their controls with ONE set of parts (components/notebook/library/
// parts.module.css). Each of these was measured under its floor while it still had a rule of its own: the import's
// "How do I get my export file?" (195.4x23, wave 10 WK2), a template's "Preview" (76x21, D-8), the timeline's eight
// controls (20-22 px, D-8), the template picker's chips and the import's select, ticks and bulk buttons (37x44, 37 px,
// 20x20 and 38x44, KEYS3 F2), and the first run's "Skip" (25x44, go-live wave 2). So the floors are held where they
// are declared now, and each of those controls is held to wearing the part.
describe('the shared parts of the Notebook windows (library/parts.module.css): 24 px with a mouse, 44 px on touch', () => {
  const parts = rulesWithMedia(read(join(NB, 'library', 'parts.module.css')))
  const PARTS = ['.btn', '.link', '.rowMain', '.itemMain', '.tab', '.tick', '.input']

  it.each(PARTS.filter((sel) => sel !== '.link'))('%s is at least 24 px tall outside any @media, and --tap-min on the touch tier', (sel) => {
    const base = parts.filter((r) => r.selector === sel && r.media === null && r.decls.has('min-height'))
    expect(px(base.at(-1)?.decls.get('min-height'))).toBeGreaterThanOrEqual(24)
    expect(lastDecl(parts, sel, 'min-height', TOUCH)).toBe('var(--tap-min)')
  })

  // A link inside a sentence has the line's own height (WCAG 2.5.8's inline exception), on touch too: a 44 px box in the
  // line pushed the sentence away from its label. The finger's room lies over it, 14 px above and below a 19 px line.
  it('.link keeps the height of its line, and a finger gets its 44 px over it', () => {
    expect(parts.filter((r) => r.selector === '.link' && r.decls.has('min-height'))).toEqual([])
    expect(lastDecl(parts, '.link', 'position', TOUCH)).toBe('relative')
    expect(lastDecl(parts, '.link::after', 'position', TOUCH)).toBe('absolute')
    expect(lastDecl(parts, '.link::after', 'inset', TOUCH)).toBe('-14px -6px')
  })

  it('a button is as wide as a finger too, and an icon button is at least 24 px with a mouse', () => {
    expect(lastDecl(parts, '.btn', 'min-width', TOUCH)).toBe('var(--tap-min)')
    expect(px(lastDecl(parts, '.icon', 'min-width'))).toBeGreaterThanOrEqual(24)
  })

  it('no rule in the phone query lowers one of them', () => {
    const lower = parts.filter((r) => r.media === '(max-width: 640px)' && PARTS.includes(r.selector)
      && ['height', 'min-height', 'max-height', 'min-width', 'max-width'].some((d) => r.decls.has(d)))
    expect(lower.map((r) => r.selector)).toEqual([])
  })

  /** The class words of the control whose source holds `words`: the last `className=` before them. */
  const wears = (file, words) => {
    const src = read(join(NB, file))
    const at = src.indexOf(words)
    expect(at, `${file} no longer says ${words}`).toBeGreaterThan(-1)
    const from = src.lastIndexOf('className=', at)
    return src.slice(from, src.indexOf('}', src.indexOf('`', from) > 0 && src.indexOf('`', from) < at ? src.indexOf('`', from + 12) + 1 : from) + 1)
  }
  it.each([
    ['the import: "How do I get my export file?"', 'import/ImportWizard.jsx', 'How do I get my export file?', /s\.fold/],
    ['a template: Preview', 'library/ItemCard.jsx', 'aria-label={`Preview ${item.title}`}', /p\.btn/],
    ['the calendar and the timeline: the previous period', 'NoteViewParts.jsx', 'aria-label={`Previous ${unit}`}', /p\.btn.*p\.icon/],
    ['the calendar and the timeline: the next period', 'NoteViewParts.jsx', 'aria-label={`Next ${unit}`}', /p\.btn.*p\.icon/],
    ['the calendar and the timeline: Today', 'NoteViewParts.jsx', '>Today</button>', /p\.btn/],
    ['the first run: Skip', 'FirstRunSheet.jsx', '{FIRST_RUN_COPY.skipForNow}</button>', /p\.btn/],
  ])('%s wears the part', (_name, file, words, part) => {
    expect(wears(file, words)).toMatch(part)
  })

  it('a fold of a Notebook page or window (page.module.css) has the same two floors', () => {
    const page = rulesWithMedia(read(join(NB, 'page.module.css')))
    expect(px(lastDecl(page, '.fold', 'min-height'))).toBeGreaterThanOrEqual(24)
    expect(lastDecl(page, '.fold', 'min-height', TOUCH)).toBe('var(--tap-min)')
  })

  it('the timeline and the import have no native select: a list opens from the shared ChoiceMenu', () => {
    for (const f of ['NoteTimelineView.jsx', 'NoteCalendarView.jsx', 'import/ImportWizard.jsx', 'import/ExportGuide.jsx']) {
      const src = read(join(NB, f))
      expect(src, f).not.toMatch(/<select\b/)
      expect(src, f).toMatch(/<ChoiceMenu/)
    }
  })

  // A checkbox keeps its box: its hit area is the <label> it sits in.
  it('every row of the import that holds a tick is 44 px tall on the touch tier', () => {
    const wiz = rulesWithMedia(read(join(NB, 'import', 'ImportWizard.module.css')))
    expect(lastDecl(wiz, '.pick', 'min-height', TOUCH)).toBe('var(--tap-min)')
    const labels = read(join(NB, 'import', 'ImportWizard.jsx')).match(/<label\b[^>]*>/g)
    expect(labels.length).toBeGreaterThan(3)
    for (const l of labels) expect(l).toMatch(/styles\.pick|p\.tick/)
  })

  it('CONTROL: a part with a height floor only, or none at all, fails these checks', () => {
    const old = rulesWithMedia(`.btn { padding: 2px 8px; font-size: 11px; } @media (max-width: 1024px) { .btn { min-height: var(--tap-min); } }`)
    expect(lastDecl(old, '.btn', 'min-height')).toBeUndefined()
    expect(lastDecl(old, '.btn', 'min-width', TOUCH)).toBeUndefined()
  })
})

describe('WK2: the Insert panel\'s head buttons are 24 px and more (WidgetPalette.module.css)', () => {
  const pal = rulesWithMedia(read(join(NB, 'WidgetPalette.module.css')))

  it('"Close insert panel" and "Back to the list" wear the one icon button, 24 px on both axes with a mouse, 44 on touch', () => {
    const src = read(join(NB, 'WidgetPalette.jsx'))
    for (const name of ['Close insert panel', 'Back to the list']) {
      const at = src.indexOf(`aria-label="${name}"`)
      expect(at, name).toBeGreaterThan(0)
      expect(src.slice(src.lastIndexOf('<button', at), at), name).toMatch(/className=\{styles\.icon\}/)
    }
    for (const axis of ['width', 'height']) {
      expect(px(lastDecl(pal, '.icon', axis))).toBeGreaterThanOrEqual(24)
      expect(lastDecl(pal, '.icon', axis, TOUCH)).toBe('var(--tap-min)')
    }
  })

  it('CONTROL: the measured declaration (padding only, no width) fails the floor check', () => {
    const old = rulesWithMedia('.icon { padding: 4px 6px; font-size: 12px; }')
    expect(lastDecl(old, '.icon', 'width')).toBeUndefined()
  })
})

// Wave 10 lane DR-F (design re-review D-8, docs/notebook/design-review-2.md): the
// SAME target-floor class D-6 closed on the editor, unaudited on six other 1200px
// surfaces -- read against `record.json`/`detail.json`
// (docs/notebook/proof/drr-ef55d6025/): the 16x16 row-selection checkbox on
// List/Table/Templates/Search-result rows (one shared component, `NoteCard.jsx`,
// covers all four; Table's own `.selectBox input` is a second, separate copy);
// the board's 216x18 note-title link; the templates gallery's 76x21 "Preview"
// button; and Timeline's own eight toolbar controls at 20-22px (the last two are held
// with the shared parts, above). Each below is a
// genuine gap, not a WCAG 2.5.8 spacing/equivalent exception (the header comment
// names those exceptions; none of these six have a bigger same-function control
// beside them -- the checkbox's 32/28px wrapper is a bigger POINTER hit area, not
// an independently reachable equivalent target).
describe('D-8: the row-selection checkbox reaches 24px at 1200 (NoteCard.module.css, list/templates/search)', () => {
  const card = rulesWithMedia(read(join(NB, 'NoteCard.module.css')))

  it('the checkbox is at least 24x24 OUTSIDE any @media (desktop was never floored)', () => {
    expect(px(lastDecl(card, '.selectBox input', 'width'))).toBeGreaterThanOrEqual(24)
    expect(px(lastDecl(card, '.selectBox input', 'height'))).toBeGreaterThanOrEqual(24)
  })

  it('the touch tier keeps its own 24x24 (A2R-10, unmoved by this fix)', () => {
    expect(px(lastDecl(card, '.selectBox input', 'width', TOUCH))).toBeGreaterThanOrEqual(24)
    expect(px(lastDecl(card, '.selectBox input', 'height', TOUCH))).toBeGreaterThanOrEqual(24)
  })

  it('CONTROL: the measured declaration (16x16, no base floor) fails the check', () => {
    const old = rulesWithMedia(`.selectBox input { width: 16px; height: 16px; }
      @media (max-width: 1024px) { .selectBox input { width: 24px; height: 24px; } }`)
    expect(px(lastDecl(old, '.selectBox input', 'width'))).toBeLessThan(24)
  })
})

describe('D-8: the row-selection checkbox reaches 24px at 1200 (NotesTableView.module.css, table)', () => {
  const table = rulesWithMedia(read(join(NB, 'NotesTableView.module.css')))

  it('the checkbox (a row\'s own, and "Select all notes in view") is at least 24x24 outside any @media', () => {
    expect(px(lastDecl(table, '.selectBox input', 'width'))).toBeGreaterThanOrEqual(24)
    expect(px(lastDecl(table, '.selectBox input', 'height'))).toBeGreaterThanOrEqual(24)
  })

  it('CONTROL: the measured declaration (16x16, no base floor) fails the check', () => {
    const old = rulesWithMedia('.selectBox input { width: 16px; height: 16px; }')
    expect(px(lastDecl(old, '.selectBox input', 'width'))).toBeLessThan(24)
  })
})

describe('D-8: a board card\'s title link reaches 24px height (NoteBoardView.module.css)', () => {
  const board = rulesWithMedia(read(join(NB, 'NoteBoardView.module.css')))

  it('.cardTitle has a 24px height floor -- it is the ONLY way to open the note from a board card', () => {
    expect(px(lastDecl(board, '.cardTitle', 'min-height'))).toBeGreaterThanOrEqual(24)
  })

  it('CONTROL: the measured declaration (padding: 0, no min-height) fails the check', () => {
    const old = rulesWithMedia('.cardTitle { padding: 0; font-size: 13px; line-height: 1.35; }')
    expect(lastDecl(old, '.cardTitle', 'min-height')).toBeUndefined()
  })
})

// Wave 11 campaign dry run, D-W11-001 (+ duplicate D-W11-006): axe `target-size` (serious) on every
// note page at 1200 px -- the note details toggle (NoteDetailsLine.jsx, `data-note-details-toggle`)
// measured 79x22 and 57x22: 12 px text plus 4 px padding, no floor above the touch tier. Retest:
// the campaign's P01 / P14 / P46 at 1200 (pointer and keyboard), axe target-size on the note page.
describe('D-W11-001: the note details toggle reaches 24 px on the desktop (NoteDetailsLine.module.css)', () => {
  const rules = rulesWithMedia(read(join(NB, 'NoteDetailsLine.module.css')))

  it('the toggle has a 24 px height floor outside any @media', () => {
    expect(px(lastDecl(rules, '.toggle', 'min-height'))).toBeGreaterThanOrEqual(24)
  })

  it("...and the touch tier's 44 px floor still wins: same selector, LATER in the file", () => {
    const base = rules.findIndex((r) => r.selector === '.toggle' && r.media === null && r.decls.has('min-height'))
    const touch = rules.findIndex((r) => r.selector === '.toggle' && r.media === TOUCH && r.decls.has('min-height'))
    expect(lastDecl(rules, '.toggle', 'min-height', TOUCH)).toBe('var(--tap-min, 44px)')
    expect(base, 'the base floor exists').toBeGreaterThanOrEqual(0)
    expect(touch, 'the touch floor comes after it').toBeGreaterThan(base)
  })

  it('CONTROL: the measured declaration (padding only, no base floor) fails the check', () => {
    const old = rulesWithMedia('.toggle { padding: 4px 2px; font-size: 12px; } @media (max-width: 1024px) { .toggle { min-height: var(--tap-min, 44px); } }')
    expect(lastDecl(old, '.toggle', 'min-height')).toBeUndefined()
  })
})

// Wave 11 campaign dry run, D-W11-002 and D-W11-003 (tap floor on the touch tier): the note's folder menu measured 88x31 at
// 820 px, and the note title input 378x34 at 820 and 390 px. Both sat outside every touch-tier floor in
// NoteEditorPage.module.css. The folder is the first word of the line under the title now. Retest: the campaign's P01 / P04
// at 820 and at 390.
describe('D-W11-002/003: the folder under the title and the note title are finger targets on the touch tier', () => {
  const rules = rulesWithMedia(read(join(NB, 'NoteEditorPage.module.css')))

  const FLOORED = ['.folderPick', '.titleInput']

  it.each(FLOORED)('%s floors to --tap-min inside the touch query', (sel) => {
    expect(lastDecl(rules, sel, 'min-height', TOUCH)).toBe('var(--tap-min, 44px)')
  })

  it.each(FLOORED)('%s: no rule in the phone query lowers that floor', (sel) => {
    expect(lastDecl(rules, sel, 'min-height', PHONE)).toBeUndefined()
    expect(lastDecl(rules, sel, 'height', PHONE)).toBeUndefined()
    expect(lastDecl(rules, sel, 'max-height', PHONE)).toBeUndefined()
  })

  it('...and it wins: the folder\'s own desktop size (24 px and more) comes first in the file', () => {
    expect(px(lastDecl(rules, '.folderPick', 'height'))).toBeGreaterThanOrEqual(24)
    expect(lastDecl(rules, '.folderPick', 'height', TOUCH)).toBe('var(--tap-min, 44px)')
    const at = (media) => rules.findIndex((r) => r.selector === '.folderPick' && r.media === media && r.decls.has('height'))
    expect(at(TOUCH)).toBeGreaterThan(at(null))
  })

  it('the title\'s floor is touch-only: no min-height on it outside the touch query', () => {
    const leaks = rules.filter((r) => r.selector === '.titleInput' && r.media !== TOUCH && r.decls.has('min-height'))
    expect(leaks.map((r) => `${r.media || 'base'} ${r.selector}`)).toEqual([])
  })

  it('CONTROL: the measured declarations (padding and font-size only) fail the floor check', () => {
    const old = rulesWithMedia('.folderPick { padding: 5px 8px; } .titleInput { padding: 8px 0; } @media (max-width: 640px) { .titleInput { font-size: 28px; } }')
    expect(lastDecl(old, '.folderPick', 'min-height', TOUCH)).toBeUndefined()
    expect(lastDecl(old, '.titleInput', 'min-height', TOUCH)).toBeUndefined()
  })
})

// The Journal tab rail (JournalLayout.module.css): #5576 set its type to 13 px and each tab measured 84-107 x 42 at
// 820 in the mobile webkit audit (/journal and /journal/notebook tablet: tapLt44 1 -> 7).
describe('the Journal tab rail is a finger target on the touch tier', () => {
  const rules = rulesWithMedia(read(join(J2, 'JournalLayout.module.css')))

  it('.navItem floors its height to --tap-min inside the touch query, and not on the desktop', () => {
    expect(lastDecl(rules, '.navItem', 'min-height', TOUCH)).toBe('var(--tap-min)')
    expect(lastDecl(rules, '.navItem', 'min-height')).toBeUndefined()
  })
})
