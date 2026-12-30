// app/src/pages/journal-2-0/a11y/fontSelectFocus.test.js
//
// F4 / A2R-11 (consistency, WCAG 2.4.7): lane 10E-2's walk measured the editor toolbar's two selects, "Font family" and
// "Text size", showing keyboard focus only as a 1 px border colour change, while every other control wears the app's 2 px
// focus ring. Font and size are rows of the format bar's "Aa" menu now, so what this holds is the bar and that menu: every
// control of the bar draws the 2 px ring INSIDE itself (the bar slides sideways and would cut an outer one off), and no
// rule of the bar's or the menu's stylesheet takes a ring away.
//
// A STRUCTURAL rail, because jsdom computes no cascade: it names the stylesheets it guards and the line of every rule it
// reads. A control proves the check can see the defect: the old rule, fed through the same check, fails.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { J2_DIR } from './population'
import { parseRules, declarations, TOKENS_CSS } from './cssAudit'

const SHEET = 'components/notebook/NoteEditorPage.module.css'
const MENUS = ['components/notebook/NoteFormatMenu.module.css', 'components/notebook/NewNoteMenu.module.css']
const CONTROLS = /\.(toolBtn|chromeBtn|mainBtn|insertBtn|folderPick|fontSelect|fontSizeSelect)(?![\w-])/
const SUPPRESS = /^(none|0)$/
const REPLACED = new Set(['box-shadow', 'border-color', 'background', 'background-color'])
const mouseOnly = (sel) => /:focus:not\(:focus-visible\)/.test(sel)

/** Every rule of `css` that selects one of `controls` and kills its outline with nothing in its place, as `sheet:line`. */
function suppressions(css, sheet, controls = CONTROLS) {
  const found = []
  for (const r of parseRules(css)) {
    const parts = r.selector.split(',').map((p) => p.trim()).filter((p) => controls.test(p) && !mouseOnly(p))
    if (!parts.length) continue
    const decls = declarations(r)
    const kill = decls.find((d) => d.prop === 'outline' && SUPPRESS.test(d.value))
    if (kill && (controls === CONTROLS || !decls.some((d) => REPLACED.has(d.prop)))) found.push(`${sheet}:${kill.line} "${r.selector}"`)
  }
  return found
}

describe('the format bar and its "Aa" menu show keyboard focus (F4, A2R-11)', () => {
  const css = readFileSync(join(J2_DIR, SHEET), 'utf8')
  const rule = (sel) => parseRules(css).find((r) => r.selector.split(',').map((p) => p.trim()).includes(sel))

  it('non-vacuity: the sheet styles the bar\'s controls, and both menu sheets hold rules', () => {
    for (const cls of ['.toolBtn', '.insertBtn', '.folderPick']) expect(rule(cls), cls).toBeTruthy()
    for (const f of MENUS) expect(parseRules(readFileSync(join(J2_DIR, f), 'utf8')).length, f).toBeGreaterThan(0)
  })

  it('a control of the bar draws the Journal\'s 2 px ring inside itself, where the sliding bar cannot cut it off', () => {
    const ring = Object.fromEntries(declarations(rule('.toolBtn:focus-visible')).map((d) => [d.prop, d.value]))
    expect(ring).toMatchObject({ outline: '2px solid var(--set-ring)', 'outline-offset': '-2px' })
    expect(declarations(rule('.toolbarRow')).find((d) => d.prop === 'overflow-x')?.value).toBe('auto')
  })

  it(`no rule in ${SHEET} takes it away, and no row of the menu loses its focus mark without another one`, () => {
    expect(suppressions(css, SHEET)).toEqual([])
    for (const f of MENUS) expect(suppressions(readFileSync(join(J2_DIR, f), 'utf8'), f, /./)).toEqual([])
  })

  it('what any other control falls through to is the app-wide 2 px :focus-visible outline, in the Journal\'s own quiet colour', () => {
    const ring = parseRules(readFileSync(TOKENS_CSS, 'utf8')).find((r) => r.selector === ':focus-visible')
    expect(ring, 'tokens.css has no bare :focus-visible rule').toBeTruthy()
    expect(declarations(ring).find((d) => d.prop === 'outline')?.value).toBe('2px solid var(--ut-gold)')
    const here = parseRules(readFileSync(join(J2_DIR, 'components/window.module.css'), 'utf8')).find((r) => r.selector.endsWith(' :focus-visible)') && r.selector.includes(':where('))
    expect(declarations(here)).toEqual([expect.objectContaining({ prop: 'outline-color', value: 'var(--set-ring)' })])
  })

  it('⛔ CONTROL — the rule this replaced is seen by the same check', () => {
    const old = '.fontSelect:focus, .fontSizeSelect:focus { outline: none; border-color: var(--ut-gold); }'
    expect(suppressions(old, 'old')).toHaveLength(1)
    expect(suppressions('.toolBtn:focus-visible { outline: none; }', 'old')).toHaveLength(1)
    // and the mouse-only form stays allowed
    expect(suppressions('.toolBtn:focus:not(:focus-visible) { outline: none; }', 'ok')).toEqual([])
    // a menu row may show its focus as a ground instead of a ring, never as nothing
    expect(suppressions('.item:focus-visible { outline: none; background: var(--set-soft-hi); }', 'ok', /./)).toEqual([])
    expect(suppressions('.item:focus-visible { outline: none; }', 'old', /./)).toHaveLength(1)
  })
})
