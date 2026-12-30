// app/src/styles/tapFloor.test.js
//
// APP-WIDE: no stylesheet may declare a finger target on the PHONE only.
//
// `--tap-min` is 44px and this repo's breakpoints.css calls EVERYTHING at or
// below 1024px touch — phone AND tablet. Dozens of stylesheets restored the
// floor inside a `max-width: 640px` block and nowhere else, so on a tablet
// those controls rendered at 22-29px. Measured with `tools/mobile_audit.py`
// across 28 routes before the sweep: 360 sub-44px targets at 820px, against
// 15 at 390px. Tablet was not a smaller phone; it was uncovered.
//
// ⛔ THE RULE IS A RELATIONSHIP, NOT A ROSTER. Whatever a file declares a
// finger target at 390px it must also declare at 820px. A hand-maintained
// list of "files to check" is the artifact this repo keeps watching go stale;
// this walks every stylesheet each run, so a file added tomorrow is covered.
//
// ⛔ WHAT THIS CANNOT DO: it reads declarations, not rendered boxes. jsdom
// computes no layout, so a class can satisfy this and still render small (a
// `min-height` on an inline <a> is inert). It is the cheap standing check;
// `tools/mobile_audit.py` + a naming probe remain the ground truth. Passing
// here is necessary, not sufficient.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(process.cwd(), 'src')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '')

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (p.endsWith('.css')) out.push(p)
  }
  return out
}

/** Bodies of every `@media` block that ACTUALLY APPLIES at `width`.
 *  ⛔ Not "max-width <= bound": a `<=1024px` query also matches 390, which
 *  makes the phone set a trivial subset of the touch set and the whole check
 *  a tautology. That bug shipped once here and its own control caught it. */
function mediaBodies(css, width) {
  const out = []
  const re = /@media([^{]+)\{/g
  let m
  while ((m = re.exec(css))) {
    const cond = m[1]
    const max = /max-width:\s*(\d+)px/.exec(cond)
    const min = /min-width:\s*(\d+)px/.exec(cond)
    const applies = (!max || width <= Number(max[1])) && (!min || width >= Number(min[1]))
    let depth = 1
    let i = re.lastIndex
    while (i < css.length && depth) {
      if (css[i] === '{') depth += 1
      else if (css[i] === '}') depth -= 1
      i += 1
    }
    if (applies) out.push(css.slice(re.lastIndex, i - 1))
  }
  return out.join('\n')
}

const withoutMedia = (css) => css.replace(/@media[^{]+\{(?:[^{}]|\{[^{}]*\})*\}/g, '')

/** Classes pinned to `var(--tap-min)`. The TARGET is the LAST class in each
 *  comma-separated part — `.bar .input` styles the INPUT, and naming `.bar`
 *  sends the next reader to fix a container that was never broken. */
function tapTargetClasses(blockText) {
  const found = new Set()
  const rule = /([^{}]+)\{([^{}]*)\}/g
  let m
  while ((m = rule.exec(blockText))) {
    const [, sel, body] = m
    if (!/min-(?:width|height):\s*var\(--tap-min/.test(body)) continue
    for (const part of sel.split(',')) {
      const classes = part.match(/\.[A-Za-z][A-Za-z0-9_-]*/g)
      if (classes) found.add(classes[classes.length - 1])
    }
  }
  return found
}

function phoneOnlyTargets(css) {
  const clean = stripComments(css)
  const phone = tapTargetClasses(mediaBodies(clean, 390))
  const tablet = tapTargetClasses(mediaBodies(clean, 820))
  const base = tapTargetClasses(withoutMedia(clean))
  return [...phone].filter((c) => !tablet.has(c) && !base.has(c)).sort()
}

const FILES = walk(SRC).filter((f) => !f.endsWith('.test.js'))

describe('the 44px touch floor covers TABLET, not just phone', () => {
  it('some stylesheet declares finger targets at all (non-vacuity)', () => {
    // Without this, a walk that found nothing would satisfy every assertion.
    const declaring = FILES.filter((f) => readFileSync(f, 'utf8').includes('--tap-min'))
    expect(declaring.length).toBeGreaterThan(10)
  })

  it('no stylesheet declares a finger target on the PHONE only', () => {
    const offenders = []
    for (const f of FILES) {
      const css = readFileSync(f, 'utf8')
      if (!css.includes('--tap-min')) continue
      const gap = phoneOnlyTargets(css)
      if (gap.length) {
        offenders.push(`${f.slice(SRC.length + 1).replace(/\\/g, '/')}: ${gap.join(', ')}`)
      }
    }
    expect(
      offenders,
      `declared a finger target at <=640px but not at <=1024px — tablet is touch too:\n${offenders.join('\n')}`,
    ).toEqual([])
  })

  it('CONTROL: the derivation SEES a phone-only class', () => {
    const bad = [
      '@media (max-width: 640px) { .a { min-height: var(--tap-min); } .b { min-height: var(--tap-min); } }',
      '@media (max-width: 1024px) { .a { min-height: var(--tap-min); } }',
    ].join('\n')
    expect(phoneOnlyTargets(bad)).toEqual(['.b'])
  })

  it('CONTROL: a base-rule floor counts as covered at every width', () => {
    const base = '.c { min-height: var(--tap-min); }\n@media (max-width: 640px) { .c { min-height: var(--tap-min); } }'
    expect(phoneOnlyTargets(base)).toEqual([])
  })

  it('CONTROL: an ancestor in a descendant selector is not reported', () => {
    // `.bar .input` styles the input; `.bar` is a container.
    const desc = '@media (max-width: 640px) { .bar .input { min-height: var(--tap-min); } }'
    expect(phoneOnlyTargets(desc)).toEqual(['.input'])
  })
})

// The Notebook's windows: My tools, Manage templates, the Template library, the widget builder and its examples, the
// routine and tracker editors, the import, the first run. They are made of ONE set of controls
// (library/parts.module.css) and some have a few of their own. With a mouse they are quiet; spec 5.11 requires every
// one of them -- view choices and remove buttons included -- to be a 44px target at EVERY touch tier. The rule above
// only catches a phone-only floor; it says nothing about a control with NO floor. This derives the controls from the
// stylesheets (every class whose rule sets `cursor: pointer`), so a control added tomorrow is covered the day it
// lands, and asks that each is floored at 390 AND 820.
const NOTEBOOK = join(SRC, 'pages', 'journal-2-0', 'components', 'notebook')
const WINDOWS = [
  ['the controls they share', 'library/parts.module.css', ['.btn', '.link', '.tab', '.rowMain', '.itemMain', '.tick']],
  ['My tools', 'myTools/myTools.module.css', ['.noteLink', '.option']],
  ['Manage templates', 'styles/StylesManager.module.css', ['.iconChoice']],
  ['sharing and using a template', 'library/library.module.css', ['.btn', '.btnPrimary', '.switch', '.check', '.choice']],
  ['the widget builder', 'widgetBuilder/WidgetBuilderSheet.module.css', ['.summaryBar']],
  ['"Start from an example"', 'widgetBuilder/ExamplesGallery.module.css', ['.card']],
  ['"Your own fields"', 'widgetBuilder/sections/FormulaSection.module.css', ['.option']],
  ['the import', 'import/ImportWizard.module.css', ['.pick']],
  ['the first run', 'FirstRunSheet.module.css', ['.option']],
]

/** Classes whose rule declares `cursor: pointer` (the last class of each comma-separated part, as above). */
function clickableClasses(css) {
  const found = new Set()
  const rule = /([^{}]+)\{([^{}]*)\}/g
  let m
  while ((m = rule.exec(withoutMedia(css)))) {
    if (!/cursor:\s*pointer/.test(m[2])) continue
    for (const part of m[1].split(',')) {
      const classes = part.match(/\.[A-Za-z][A-Za-z0-9_-]*/g)
      if (classes) found.add(classes[classes.length - 1])
    }
  }
  return found
}

/** Classes whose finger area is LAID OVER the line they stand in (`.x::after { position: absolute; inset: -14px -6px; }`).
 *  A word in a sentence is as high as its line, about 19px: 47 with 14 above and below, and the sentence keeps its height
 *  (a 44px box in it pushed the whole line down, away from its label). */
function laidOver(css, width) {
  const found = new Set()
  for (const { sel, body } of rulesInOrder(stripComments(css), width)) {
    const out = /inset:\s*-(\d+)px/.exec(body)
    if (!out || Number(out[1]) < 14 || !/position:\s*absolute/.test(body)) continue
    for (const part of sel.split(',')) {
      const m = /^(\.[\w-]+)::after$/.exec(part.trim())
      if (m) found.add(m[1])
    }
  }
  return found
}

function unflooredAt(css, width) {
  const clean = stripComments(css)
  const floored = new Set([...tapTargetClasses(mediaBodies(clean, width)), ...tapTargetClasses(withoutMedia(clean)), ...laidOver(css, width)])
  return [...clickableClasses(clean)].filter((c) => !floored.has(c)).sort()
}

/** Classes whose HEIGHT is pinned to `var(--tap-min)` at `width` (a floor on the width alone is not a finger target). */
function tallAt(css, width) {
  const clean = stripComments(css)
  const only = (block) => tapTargetClasses(block.replace(/min-width:\s*var\(--tap-min[^;]*;/g, ''))
  return new Set([...only(mediaBodies(clean, width)), ...only(withoutMedia(clean)), ...laidOver(css, width)])
}

/** Whether a `@media` condition applies at `width` (the same reading `mediaBodies` makes). */
function mediaApplies(cond, width) {
  const max = /max-width:\s*(\d+)px/.exec(cond)
  const min = /min-width:\s*(\d+)px/.exec(cond)
  return (!max || width <= Number(max[1])) && (!min || width >= Number(min[1]))
}

/** Every rule that applies at `width`, in SOURCE ORDER: base rules and the rules of each applying `@media` block,
 *  interleaved as they are written (a later rule of the same selector wins the cascade). */
function rulesInOrder(css, width) {
  const out = []
  let i = 0
  while (i < css.length) {
    const open = css.indexOf('{', i)
    if (open < 0) break
    const sel = css.slice(i, open).trim()
    let depth = 1
    let j = open + 1
    while (j < css.length && depth) {
      if (css[j] === '{') depth += 1
      else if (css[j] === '}') depth -= 1
      j += 1
    }
    const body = css.slice(open + 1, j - 1)
    if (sel.startsWith('@media')) { if (mediaApplies(sel, width)) out.push(...rulesInOrder(body, width)) } else if (!sel.startsWith('@')) out.push({ sel, body })
    i = j
  }
  return out
}

/** The `min-height` in px that WINS for `cls` at `width`: the last applying declaration of it in source order (the
 *  cascade for one selector), never the largest. 0 when nothing declares one. */
function minHeightAt(css, cls, width) {
  let won = 0
  for (const { sel, body } of rulesInOrder(stripComments(css), width)) {
    if (!sel.split(',').map((p) => p.trim()).includes(cls)) continue
    const mh = /min-height:\s*(\d+)px/.exec(body)
    if (mh) won = Number(mh[1])
  }
  return won
}

describe('the Notebook windows floor every control at 44px on touch', () => {
  it.each(WINDOWS)('%s: it has clickable controls at all (non-vacuity)', (_name, file, some) => {
    const classes = clickableClasses(stripComments(readFileSync(join(NOTEBOOK, file), 'utf8')))
    for (const c of some) expect(classes).toContain(c)
  })

  it.each(WINDOWS)('%s: every clickable class is 44px tall at phone AND tablet width', (_name, file) => {
    const css = readFileSync(join(NOTEBOOK, file), 'utf8')
    for (const w of [390, 820]) {
      expect(unflooredAt(css, w), `no 44px floor at ${w}px`).toEqual([])
      const tall = tallAt(css, w)
      expect([...clickableClasses(stripComments(css))].filter((c) => !tall.has(c)), `a width floor only at ${w}px`).toEqual([])
    }
  })

  it('a button is 44px WIDE too (an icon, "All", "OK")', () => {
    const css = stripComments(readFileSync(join(NOTEBOOK, 'library/parts.module.css'), 'utf8'))
    for (const w of [390, 820]) {
      expect(tapTargetClasses(mediaBodies(css, w).replace(/min-height:\s*var\(--tap-min[^;]*;/g, '')), `at ${w}px`).toContain('.btn')
    }
  })

  it('CONTROL: a clickable class with no floor, or floored on the phone or on its width only, is SEEN', () => {
    const bad = '.a { cursor: pointer; } .b { cursor: pointer; }\n@media (max-width: 1024px) { .a { min-height: var(--tap-min); } }'
    expect(unflooredAt(bad, 390)).toEqual(['.b'])
    expect(unflooredAt(bad, 820)).toEqual(['.b'])
    const phoneOnly = '.a { cursor: pointer; }\n@media (max-width: 640px) { .a { min-height: var(--tap-min); } }'
    expect(unflooredAt(phoneOnly, 820)).toEqual(['.a'])
    expect([...tallAt('@media (max-width: 1024px) { .a { min-width: var(--tap-min); } }', 390)]).toEqual([])
    expect([...tallAt('@media (max-width: 1024px) { .a { min-height: var(--tap-min); } }', 390)]).toEqual(['.a'])
  })

  it('CONTROL: a finger area laid over the line counts, one too small or on the phone only does not', () => {
    const word = (inset, at = 1024) => `.a { cursor: pointer; }\n@media (max-width: ${at}px) { .a::after { content: ''; position: absolute; inset: ${inset}; } }`
    expect(unflooredAt(word('-14px -6px'), 820)).toEqual([])
    expect([...tallAt(word('-14px -6px'), 820)]).toEqual(['.a'])
    expect(unflooredAt(word('-6px'), 820)).toEqual(['.a'])
    expect(unflooredAt(word('-14px -6px', 640), 820)).toEqual(['.a'])
  })
})

// A text field in those windows: 44px tall on touch, and its words at 16px or larger there, so a phone does not zoom
// into it. The size is the one rule of tokens.css for every field of the app.
describe('the Notebook windows: a field is 44px tall and 16px in type on touch', () => {
  it.each([
    ['library/parts.module.css', ['.input']],
    ['library/library.module.css', ['.input', '.textarea']],
  ])('%s: the fields are floored at phone AND tablet width', (file, fields) => {
    const css = readFileSync(join(NOTEBOOK, file), 'utf8')
    for (const w of [390, 820]) for (const c of fields) expect(tallAt(css, w), `${c} at ${w}px`).toContain(c)
  })

  const fieldSize = (css, width) => /input, select, textarea\s*\{\s*font-size:\s*(\d+)px\s*!important/
    .exec(mediaBodies(stripComments(css), width))?.[1]
  it('every field of the app is 16px in type at 390 and 820, whatever its own rule says', () => {
    const css = readFileSync(join(SRC, 'styles', 'tokens.css'), 'utf8')
    for (const w of [390, 820]) expect(Number(fieldSize(css, w)), `at ${w}px`).toBeGreaterThanOrEqual(16)
    expect(fieldSize(css, 1200)).toBeUndefined()
  })

  it('CONTROL: a phone-only size is not a tablet one', () => {
    const phone = '@media (max-width: 640px) { input, select, textarea { font-size: 16px !important; } }'
    expect(fieldSize(phone, 390)).toBe('16')
    expect(fieldSize(phone, 820)).toBeUndefined()
  })
})

// My tools and Manage templates: a member's own thing is ONE row (library/ItemRow.jsx), and the row itself opens it.
describe('My tools: a row is one finger target, from the shared parts', () => {
  const rowSrc = readFileSync(join(NOTEBOOK, 'library', 'ItemRow.jsx'), 'utf8')

  it.each(['WidgetsTab.jsx', 'ToolsTab.jsx', 'TemplateList.jsx'])('%s draws its rows with ItemRow', (file) => {
    const src = readFileSync(join(NOTEBOOK, 'myTools', file), 'utf8')
    expect(src).toMatch(/import ItemRow from '\.\.\/library\/ItemRow'/)
    expect(src).toMatch(/<ItemRow\b/)
    expect(src).not.toMatch(/style=\{\{/)                                   // no inline geometry beside the floors
  })

  it('the row is its parts’ `.item` and `.itemMain`: 36px with a mouse, 44px under a finger', () => {
    expect(rowSrc).toMatch(/import p from '\.\/parts\.module\.css'/)
    expect(rowSrc).toMatch(/p\.itemMain/)
    expect(rowSrc).not.toMatch(/style=\{\{/)
    const css = readFileSync(join(NOTEBOOK, 'library/parts.module.css'), 'utf8')
    expect(minHeightAt(css, '.itemMain', 1200)).toBeGreaterThanOrEqual(36)
    for (const w of [390, 820]) expect(tallAt(css, w), `at ${w}px`).toContain('.itemMain')
  })

  it('CONTROL: the WINNING rule is read, so a lower override is SEEN', () => {
    const lowered = '.row { min-height: 56px; }\n@media (max-width: 640px) { .row { min-height: 40px; } }'
    expect(minHeightAt(lowered, '.row', 390)).toBe(40)
    expect(minHeightAt(lowered, '.row', 820)).toBe(56)                // the phone block does not apply there
    // Source order decides: a base rule written AFTER the media block wins at every width.
    expect(minHeightAt('@media (max-width: 640px) { .row { min-height: 40px; } }\n.row { min-height: 56px; }', '.row', 390)).toBe(56)
  })
})

// The cards of a note. Everything a card can do is in its one "…" (CardMenu.module.css); what it asks while it is being
// set up, and its answers, are the frame's (widgets/SnapshotFrame.module.css). The ready-made cards have nothing of their
// own to press: their bars and cells are pictures. Derived from the stylesheets, so a control added tomorrow is covered
// the day it lands.
const CARDS = join(NOTEBOOK, 'widgets')

describe('the cards of a note floor every control at 44px on touch', () => {
  it('a ready-made card has no control of its own, and its bars are thin pictures', () => {
    const css = stripComments(readFileSync(join(CARDS, 'DedicatedEmbeds.module.css'), 'utf8'))
    expect(clickableClasses(css)).toEqual(new Set())
    expect(/\.bar\s*\{[^}]*height:\s*10px/.test(withoutMedia(css))).toBe(true)
  })

  it('every clickable class of the frame they share is floored at phone AND tablet width', () => {
    const css = readFileSync(join(CARDS, 'SnapshotFrame.module.css'), 'utf8')
    for (const c of ['.btn', '.main']) expect(clickableClasses(stripComments(css))).toContain(c)
    expect(unflooredAt(css, 390), 'no 44px floor at 390px').toEqual([])
    expect(unflooredAt(css, 820), 'no 44px floor at 820px').toEqual([])
  })

  it('the "…" is a finger\'s square on phone AND tablet', () => {
    const css = stripComments(readFileSync(join(NOTEBOOK, 'CardMenu.module.css'), 'utf8'))
    for (const w of [390, 820]) {
      expect(mediaBodies(css, w)).toMatch(/\.btn\s*\{[^}]*(?<![-\w])width:\s*var\(--tap-min\)[^}]*(?<![-\w])height:\s*var\(--tap-min\)/)
    }
  })
})

// Wave 11 campaign dry run, D-W11-004: the feedback "?" button (components/FeedbackWidget.jsx, app chrome
// on every page) measured 40x40 at 820 and 390 px. Its touch-tier size was a fixed `width`/`height` with
// `!important`, so the relationship rule above, which reads `min-*: var(--tap-min)`, never saw it.
// Release 2 of Help (2026-12-23): that button is deleted. What a finger presses for help now is a row of the Help
// menu (components/help/HelpMenu.module.css `.item`), so the same reader holds each row to the floor instead.
const HELP_MENU_CSS = join(SRC, 'components', 'help', 'HelpMenu.module.css')

/** The last `prop` value for `selector` (alone or as a context selector's target) among the @media bodies that apply at `width`. */
function lastAt(css, width, selector, prop) {
  let v
  const rule = /([^{}]+)\{([^{}]*)\}/g
  const text = mediaBodies(stripComments(css), width)
  let m
  while ((m = rule.exec(text))) {
    // the selector itself, or `.fab` as the target of a context selector (`:global(html[...]) .fab`, review m-1)
    if (!m[1].split(',').map((x) => x.trim()).some((x) => x === selector || x.endsWith(` ${selector}`))) continue
    for (const d of m[2].matchAll(/([-a-zA-Z]+)\s*:\s*([^;]+?)\s*(?:;|$)/g)) if (d[1] === prop) v = d[2].trim()
  }
  return v
}
const isFloor = (v) => /^var\(--tap-min(?:,\s*44px)?\)(?:\s*!important)?$/.test(String(v || ''))

describe('D-W11-004: a row of the Help menu is a 44 px finger target on the touch tier', () => {
  it.each([390, 820])('at %i px its min-height is the --tap-min floor', (w) => {
    const css = readFileSync(HELP_MENU_CSS, 'utf8')
    expect(isFloor(lastAt(css, w, '.item', 'min-height')), `min-height at ${w}`).toBe(true)
  })

  it('CONTROL: the measured 40 px declaration fails the check', () => {
    const old = '@media (max-width: 1024px) { .fab { width: 40px !important; height: 40px !important; } }'
    expect(isFloor(lastAt(old, 820, '.fab', 'width'))).toBe(false)
    expect(lastAt(old, 820, '.fab', 'height')).toBe('40px !important')
  })

  it('CONTROL (review m-1): a size set on `.fab` in a context selector (the chart shell) is seen', () => {
    const ctx = [
      '@media (max-width: 1024px) { .fab { width: var(--tap-min, 44px) !important; } }',
      '@media (max-width: 1024px) { :global(html[data-mobile-chart-shell]) .fab { width: 40px !important; } }',
    ].join(' ')
    expect(lastAt(ctx, 820, '.fab', 'width')).toBe('40px !important')
    expect(lastAt('@media (max-width: 1024px) { .fabric { width: 40px; } }', 820, '.fab', 'width')).toBeUndefined()
  })
})
