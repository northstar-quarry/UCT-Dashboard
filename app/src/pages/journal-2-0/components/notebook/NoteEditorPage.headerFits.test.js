// The open note's header row (back, the title's place, how the note is saved, AI, Share, "…") must never be wider than the
// page -- wave 10 follow-up F1.
//
// ⛔ A STRUCTURAL RAIL, NOT THE VERDICT. jsdom lays nothing out. The verdict is the real-browser walk row B9d
// (tools/notebook_wave10b_walk.py), which makes a folder named the way an import names one ("Imported from Files
// (Markdown, Text, HTML, Word) ...") and then measures the Notebook note at 390 px. Measured there once: the folder's
// list ran x 56-526, Share sat off the right edge, and the app's <main> scroller grew to 526 px.
//
// The cause: a flex row can never be narrower than its widest item (min-width: auto). Two things here have no natural
// limit: the title, which is in this row once the big one has scrolled away, and a folder's name, on the line under the
// title. Each gives way with an ellipsis; the three controls are short and never shrink. These are width GUARDS: they never
// bind when there is room, so they sit in the base rules, not a breakpoint.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const CSS = readFileSync(
  join(process.cwd(), 'src/pages/journal-2-0/components/notebook/NoteEditorPage.module.css'),
  'utf8',
  // Comments out first: a comment inside a rule (or just above one) would be read
  // as part of a selector or a declaration, and a guard that is present would read
  // as absent.
).replace(/\/\*[\s\S]*?\*\//g, '')

/** The stylesheet with every @media block cut out -- the rules for every width. */
function baseRules(css) {
  let out = ''
  let i = 0
  const re = /@media[^{]+\{/g
  let m
  while ((m = re.exec(css))) {
    out += css.slice(i, m.index)
    let depth = 1
    let j = re.lastIndex
    for (; j < css.length && depth > 0; j += 1) {
      if (css[j] === '{') depth += 1
      else if (css[j] === '}') depth -= 1
    }
    i = j
    re.lastIndex = j
  }
  return out + css.slice(i)
}

/** Does `selector`'s rule body declare `prop` with a value matching `pattern`? */
function declaresProp(text, selector, prop, pattern) {
  const rules = [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  for (const [, sels, decls] of rules) {
    if (!sels.split(',').some((s) => s.trim() === selector)) continue
    for (const part of decls.split(';')) {
      const colon = part.indexOf(':')
      if (colon < 0) continue
      if (part.slice(0, colon).trim() !== prop) continue
      if (pattern.test(part.slice(colon + 1).trim())) return true
    }
  }
  return false
}

describe('the note header row fits the page at every width (structural rail; B9d is the verdict)', () => {
  const base = baseRules(CSS)

  it('⛔ NON-VACUITY -- the base rules were found and carry the selectors', () => {
    expect(base.length).toBeGreaterThan(1000)
    for (const s of ['.header', '.headerTitle', '.headerControls', '.folderPick']) expect(base, s).toContain(`\n${s}`)
  })

  it('the title in the row gives way, with an ellipsis, however long it is', () => {
    expect(declaresProp(base, '.headerTitle', 'flex', /^1$/)).toBe(true)
    expect(declaresProp(base, '.headerTitle', 'min-width', /^0(px)?$/)).toBe(true)
    expect(declaresProp(base, '.headerTitle', 'overflow', /^hidden$/)).toBe(true)
    expect(declaresProp(base, '.headerTitle', 'text-overflow', /^ellipsis$/)).toBe(true)
  })

  it('the controls keep their size and stay on one line', () => {
    expect(declaresProp(base, '.headerControls', 'flex', /^none$/)).toBe(true)
    expect(declaresProp(base, '.headerControls', 'flex-wrap', /wrap/)).toBe(false)
    expect(declaresProp(base, '.header', 'flex-wrap', /wrap/)).toBe(false)
  })

  it('the folder is never wider than its longest folder name allows: it has a limit, and its button cuts the words', () => {
    expect(declaresProp(base, '.folderPick', 'max-width', /^\d+em$/)).toBe(true)
    const menu = readFileSync(join(process.cwd(), 'src/components/chart/ChoiceMenu.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(declaresProp(baseRules(menu), '.value', 'text-overflow', /^ellipsis$/)).toBe(true)
    expect(declaresProp(baseRules(menu), '.value', 'overflow', /^hidden$/)).toBe(true)
  })

  it('⭐ CONTROL -- a rule inside a media block is NOT a base rule', () => {
    const scoped = '@media (max-width: 640px) { .headerTitle { min-width: 0; } }'
    expect(declaresProp(baseRules(scoped), '.headerTitle', 'min-width', /^0(px)?$/)).toBe(false)
  })

  it('⭐ CONTROL -- the row without the guard does NOT satisfy this', () => {
    const without = '.headerTitle { flex: 1; overflow: hidden; }'
    expect(declaresProp(without, '.headerTitle', 'min-width', /^0(px)?$/)).toBe(false)
  })
})
