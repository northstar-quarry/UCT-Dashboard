// 11.20 rehearsal R5 (axe serious, color-contrast): the library's ACTIVE chip read 1.61:1 -- #f0efea on #dcbb5e --
// because `.chip:hover` (two classes' worth of specificity) out-ranked `.chipActive` (one) and painted the hovered
// active chip in `--text` on gold. The chips are gone (one Filter menu); what can go wrong is the same for every button
// the library draws, so each of them is held here.
//
// A computed rail, not a source match: every rule of the stylesheet that applies to an element carrying the button's
// classes in a state (at rest, hovered, keyboard-focused) is collected, the cascade picks the winning `color` and
// `background` by specificity then order, the theme's tokens resolve them, and the WCAG ratio is computed (contrastMath,
// the same math tokens.test.js uses) for every theme tokens.css defines.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { contrast } from '../../../../styles/__tests__/contrastMath'
import { opaque, parseColor, resolveVars, themeVars } from '../../a11y/cssAudit'

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
// The parts every window of the library is made of, and the review queue's own buttons (TemplateGalleryReviewPanel.jsx).
const PARTS = read('./library/parts.module.css')
const QUEUE = read('./TemplateGallery.module.css')

/** Top-level and @media-nested rules, in source order: [{selectors: [...], body}]. */
function rules(css) {
  const out = []
  const walk = (src, media = null) => {
    let i = 0
    while (i < src.length) {
      const open = src.indexOf('{', i)
      if (open < 0) break
      const head = src.slice(i, open).trim()
      let depth = 0
      let j = open
      for (; j < src.length; j++) {
        if (src[j] === '{') depth++
        else if (src[j] === '}' && --depth === 0) break
      }
      const body = src.slice(open + 1, j)
      if (head.startsWith('@media')) walk(body, head)
      else if (!head.startsWith('@')) out.push({ selectors: head.split(/,(?![^(]*\))/).map((s) => s.trim()), body, media })
      i = j + 1
    }
  }
  walk(css)
  return out
}

const decl = (body, prop) => {
  const m = new RegExp(`(?:^|[;{\\s])${prop.replace(/-/g, '\\-')}\\s*:\\s*([^;]+);`).exec(body)
  return m ? m[1].trim() : null
}

/** A compound selector of classes and pseudo-classes only (no combinator): does it match `classes` in `state`?
 *  `:not(:disabled, ...)` always holds for a button that can be pressed; it counts as one class. */
function matches(raw, classes, state) {
  const sel = raw.replace(/:not\([^)]*\)/g, '')
  if (/[\s>+~[]/.test(sel)) return null                       // not a single-element selector: not ours
  const parts = sel.match(/[.:][\w-]+/g) || []
  if (parts.join('') !== sel || !parts.length) return null
  let spec = raw === sel ? 0 : 1
  for (const p of parts) {
    if (p[0] === '.') { if (!classes.includes(p.slice(1))) return null }
    else if (p.slice(1) !== state) return null
    spec += 1
  }
  return spec
}

/** The winning value of `prop` for an element with `classes` in `state` (cascade: specificity, then order). */
function winner(prop, classes, state, css) {
  let best = null
  rules(css).filter((r) => !r.media).forEach((r, order) => {
    const v = decl(r.body, prop)
    if (v == null) return
    for (const s of r.selectors) {
      const spec = matches(s, classes, state)
      if (spec != null && (!best || spec > best.spec || (spec === best.spec && order >= best.order))) best = { v, spec, order }
    }
  })
  return best?.v ?? null
}

// A button is a see-through soft square, or no square at all (docs/uct-signature-style.md 2b), so its colour is worked
// out over both grounds it stands on, a window's and a card's, and the worse one counts.
const VARS = themeVars()
const GROUNDS = ['--set-panel', '--set-card']
const paint = (value, vars, under) => (value === 'none' ? under : opaque(parseColor(resolveVars(value, vars)), under))

const BUTTONS = [
  ['a quiet button', PARTS, ['btn']], ['the main button', PARTS, ['btn', 'main']], ['a ghost button', PARTS, ['btn', 'ghost']],
  ['an icon button', PARTS, ['btn', 'icon']], ['a dangerous button', PARTS, ['btn', 'danger']], ['a quiet choice', PARTS, ['quietChoice']],
  ['a tab', PARTS, ['tab']], ['a queue button', QUEUE, ['btn']], ['the queue\'s main button', QUEUE, ['btn', 'primary']],
  ['the queue\'s dangerous button', QUEUE, ['btn', 'danger']],
]
for (const [what, css, classes] of BUTTONS) describe(`${what} of the library keeps its words readable (R5)`, () => {
  for (const [theme, vars] of Object.entries(VARS)) {
    for (const state of ['rest', 'hover', 'focus-visible']) {
      it(`${theme}, ${state}: at least 4.5:1`, () => {
        const worst = Math.min(...GROUNDS.map((ground) => {
          const bg = paint(winner('background', classes, state, css), vars, paint(`var(${ground})`, vars))
          return contrast(paint(winner('color', classes, state, css), vars, bg), bg)
        }))
        expect(worst).toBeGreaterThanOrEqual(4.5)
      })
    }
  }
})

describe('what the readable-words rail can see', () => {
  it('CONTROL: the first bug, light words on solid gold, is under the bar', () => {
    const gold = paint('var(--ut-gold)', VARS.dark)
    expect(contrast(paint('var(--text)', VARS.dark, gold), gold)).toBeLessThan(4.5)
  })
  it('CONTROL: the matcher sees the hover rules, and the more specific one wins', () => {
    expect(winner('color', ['btn'], 'rest', PARTS)).toBe('var(--set-text)')
    expect(winner('color', ['btn'], 'hover', PARTS)).toBe('var(--set-bright)')
    expect(winner('background', ['btn', 'ghost'], 'rest', PARTS)).toBe('none')
    expect(winner('background', ['btn', 'ghost'], 'hover', PARTS)).toBe('var(--set-soft)')
    expect(winner('color', ['btn', 'danger'], 'hover', PARTS)).toBe('var(--set-bad)')
  })
})

// 11.20 walk D4 (and R6, the filter chips that were here): a card's "Use <name>" measured 41x44 at 820 and 390. The
// touch tier is <=1024px (styles/breakpoints.css); there every button of the library is at least --tap-min in BOTH
// directions, its label centred; 1200 is unchanged.
for (const [what, css] of [['a card', PARTS], ['the review queue', QUEUE]]) describe(`every button of ${what} is a whole finger target on the touch tier (walk D4)`, () => {
  const touch = rules(css).filter((r) => r.media && /max-width:\s*1024px/.test(r.media) && r.selectors.includes('.btn'))
  it('min-width and min-height are var(--tap-min) inside the <=1024px query, the label centred', () => {
    expect(touch.length).toBeGreaterThan(0)
    expect(touch.map((r) => decl(r.body, 'min-height')).filter(Boolean)).toContain('var(--tap-min)')
    expect(touch.map((r) => decl(r.body, 'min-width')).filter(Boolean)).toContain('var(--tap-min)')
    expect(winner('justify-content', ['btn'], 'rest', css)).toBe('center')
    expect(winner('display', ['btn'], 'rest', css)).toBe('inline-flex')
  })
  it('CONTROL: at rest (no media) a button declares no width floor (the desktop card is unchanged)', () => {
    const rest = rules(css).filter((r) => !r.media && r.selectors.includes('.btn'))
    expect(rest.length).toBeGreaterThan(0)
    expect(rest.map((r) => decl(r.body, 'min-width')).filter(Boolean)).toEqual([])
  })
})
