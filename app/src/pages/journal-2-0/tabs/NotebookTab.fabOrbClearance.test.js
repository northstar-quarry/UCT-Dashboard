// At the end of a scroll on a phone, the last row of a Notebook list or note must not lie under what floats at the bottom:
// the Notebook's one "+" (NotebookPlusFab: 56 px at bottom 16 px; the Compass gives way to it here).
//
// `.main` carries every Notebook surface (the lists AND the open editor, via `.mainNote`), so one reservation covers them all.
// This rail reads the stylesheet (jsdom lays nothing out): the phone-tier `.main` rule must reserve at least that zone.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseRules, declarations } from '../a11y/cssAudit'

const FILE = join(globalThis.process.cwd(), 'src', 'pages', 'journal-2-0', 'tabs', 'NotebookTab.module.css')

// Where the "+" stands: 56 px, 16 px above the bottom.
const FAB_ZONE_PX = 16 + 56

/** A px length, or the px term of `calc(<n>px + env(safe-area-inset-bottom, ...))`. */
function px(value) {
  const v = (value || '').trim()
  const m = /^(-?\d+(?:\.\d+)?)px$/.exec(v) || /^calc\((-?\d+(?:\.\d+)?)px \+ env\(safe-area-inset-bottom/.exec(v)
  return m ? Number(m[1]) : null
}

/** Every `.main` rule's declarations, in file order (later ones are inside a
 *  narrower @media block -- parseRules flattens @media, so file order is how
 *  a later, phone-scoped override is told apart from the base rule). */
function mainRules(css) {
  return parseRules(css)
    .filter((r) => r.selector === '.main')
    .map((r) => Object.fromEntries(declarations(r).map((d) => [d.prop, d.value])))
}

describe('.main reserves room below the FAB/orb zone at the touch tier (NotebookTab.module.css)', () => {
  it('non-vacuity: more than one `.main` rule exists (a base rule and a touch-tier override)', () => {
    const rules = mainRules(readFileSync(FILE, 'utf8'))
    expect(rules.length).toBeGreaterThan(1)
  })

  it('the LAST `.main` rule (the phone-tier override) reserves at least the FAB\'s own zone', () => {
    const rules = mainRules(readFileSync(FILE, 'utf8'))
    const phoneRule = rules[rules.length - 1]
    const bottom = px(phoneRule['padding-bottom'])
    expect(bottom, `padding-bottom: ${phoneRule['padding-bottom']}`).not.toBeNull()
    expect(bottom).toBeGreaterThanOrEqual(FAB_ZONE_PX)
  })

  it('control: the base (desktop) rule alone does not reserve enough room', () => {
    const rules = mainRules(readFileSync(FILE, 'utf8'))
    const base = rules[0]
    const bottom = px(base['padding-bottom'])
    expect(bottom === null || bottom < FAB_ZONE_PX).toBe(true)
  })
})
