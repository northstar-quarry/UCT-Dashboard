// P2 Tier 3 final fix T10-C2 and ruling R-T3-FIN-2 -- everything a member can press on the Report page's paper is read at
// >= 4.5:1, and the ring that says which one the keyboard is on at >= 3:1 (WCAG 1.4.3, 1.4.11).
//
// The Report page draws on `.wrap` (ReportPage.module.css), which is #fff in every theme. Its controls (the year link and its
// list, "Print or save as PDF", "Close") are the Journal's shared ones (analytics/parts.module.css), whose inks are names; the
// paper gives each of those names its ink. So this reads the names from the shared rules and the inks from `.wrap`, both by
// parsing the stylesheets (cssAudit.parseRules strips comments first): a name the paper forgets would be the app's own ink
// for the theme's ground, white on white in a dark one, and fails here. The contrast is the one formula
// (styles/__tests__/contrastMath.js).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { contrast } from '../../../styles/__tests__/contrastMath'
import { parseRules, declarations, parseColor, colorsIn } from '../a11y/cssAudit'

const DIR = join(process.cwd(), 'src', 'pages', 'journal-2-0', 'components')
const css = (file) => readFileSync(join(DIR, file), 'utf8')
const TEXT = 4.5
const EDGE = 3

const opaqueRgb = (value) => {
  const c = parseColor(value)
  if (!c || c.alpha !== 1) throw new Error(`${value} is not an opaque colour`)
  return c.rgb
}
/** The names `.wrap` gives an ink of its own, and the paper itself. */
const wrap = Object.fromEntries(declarations({ ...parseRules(css('ReportPage.module.css')).find((r) => r.selector === '.wrap') }).map((d) => [d.prop, d.value]))
const PAPER = opaqueRgb(wrap.background)
const inkOf = (name) => { if (!wrap[name]) throw new Error(`the paper has no ink for ${name}`); return opaqueRgb(wrap[name]) }

/** Every colour name that a rule about one of `classes` puts on words or in a ring: [{selector, prop, name}]. */
function inks(sheet, classes) {
  const about = new RegExp(`\\.(?:${classes.join('|')})(?![\\w-])`)
  return parseRules(sheet).filter((r) => about.test(r.selector)).flatMap((r) => declarations(r)
    .filter((d) => d.prop === 'color' || d.prop === 'outline')
    .flatMap((d) => [...d.value.matchAll(/var\((--[\w-]+)/g)].map((m) => ({ selector: r.selector, prop: d.prop, name: m[1] }))))
}
const failing = (found, ground) => found
  .map((f) => ({ ...f, ratio: Number(contrast(inkOf(f.name), ground).toFixed(2)) }))
  .filter((f) => f.ratio < (f.prop === 'color' ? TEXT : EDGE))

describe('what can be pressed on the report’s paper', () => {
  const found = inks(css('analytics/parts.module.css'), ['quiet', 'btn', 'icon'])

  it('non-vacuity: the paper is #fff, and the parse finds the words and the ring of each control', () => {
    expect(PAPER).toEqual([255, 255, 255])
    for (const control of ['.quiet', '.btn', '.icon']) {
      expect(found.filter((f) => f.selector.includes(control)).map((f) => f.prop)).toEqual(expect.arrayContaining(['color', 'outline']))
    }
  })

  it('its words read at >= 4.5:1 and its ring at >= 3:1 on the paper', () => { expect(failing(found, PAPER)).toEqual([]) })

  it('its words read on its own fills too: at rest, pointed at, and the main one', () => {
    for (const fill of ['--set-soft', '--set-soft-hi', '--set-soft-top', '--set-soft-top-hi']) {
      expect(failing(found.filter((f) => f.prop === 'color' && !/:disabled/.test(f.selector)), inkOf(fill)), fill).toEqual([])
    }
  })

  it('the list of years, which hangs on <body>, wears the paper\'s inks and not the theme\'s', () => {
    const list = Object.fromEntries(declarations(parseRules(css('ReportPage.module.css')).find((r) => r.selector.includes('wrapped-years'))).map((d) => [d.prop, d.value]))
    const menu = inks(css('../board/Board.module.css'), ['wMenuItem']).filter((f) => !/:disabled|data-danger/.test(f.selector))
    expect(new Set(menu.map((f) => f.name))).toEqual(new Set(['--set-text', '--set-bright', '--set-dim', '--set-ring', '--ut-gold']))
    for (const ground of ['--set-raised', '--set-selected']) {
      for (const f of menu) expect(contrast(opaqueRgb(list[f.name]), opaqueRgb(list[ground])), `${f.selector} ${f.name} on ${ground}`).toBeGreaterThanOrEqual(f.prop === 'color' ? TEXT : EDGE)
    }
  })

  it('the door adds no colour of its own', () => {
    expect(parseRules(css('WrappedDoor.module.css')).flatMap((r) => declarations(r).flatMap((d) => colorsIn(d.value)))).toEqual([])
  })

  it('control: a pale ink and a pale ring are seen, and a name the paper forgot is an error', () => {
    const was = { ...wrap }
    Object.assign(wrap, { '--set-rest': '#aaaaaa', '--set-ring': '#dcdcdc' })
    expect(new Set(failing(found, PAPER).map((f) => f.name))).toEqual(new Set(['--set-rest', '--set-ring']))
    delete wrap['--set-rest']
    expect(() => failing(found, PAPER)).toThrow('the paper has no ink for --set-rest')
    Object.assign(wrap, was)
  })

  it('control: a colour only in a comment is not read', () => {
    expect(inks('.quiet { color: var(--set-rest); /* color: var(--set-line); */ }', ['quiet']).map((f) => f.name)).toEqual(['--set-rest'])
  })
})
