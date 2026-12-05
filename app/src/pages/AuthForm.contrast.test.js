// The sign-in screens in UCT Signature (owner's pick D5, 2026-12-05; docs/superpowers/specs/2026-12-05-auth-signature-design.md).
// ⚰️ This rail used to prove the GOLD submit (--accent on --bg) read 4.5:1 in every theme (W11-R81 PD-1). The owner chose a
// white primary and no gold on these screens, and the screens now define their own Signature colours on `.page` so the
// light theme cannot change them. So the rail now resolves every colour through `.page`'s own custom properties, and
// still holds the readings that W11-R81 / W11-R82 / W11-R84 cared about: the button at rest, hovered and disabled (also
// the LOADING state, whose words a member reads), and every text link, at 4.5:1 on the window.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { contrast, hexRgb } from '../styles/__tests__/contrastMath'

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')
const CSS = read('./AuthForm.module.css')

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
      else if (!head.startsWith('@')) out.push({ selectors: head.split(',').map((s) => s.trim()), body, media })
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
/** Does a compound selector (classes and one pseudo-class chain, `:not(...)` ignored) match `classes` in `state`? */
function matches(sel, classes, state) {
  const clean = sel.replace(/:not\([^)]*\)/g, '')
  if (/[\s>+~[]/.test(clean)) return null
  const parts = clean.match(/[.:][\w-]+/g) || []
  if (parts.join('') !== clean) return null
  let spec = 0
  for (const p of parts) {
    if (p[0] === '.') { if (!classes.includes(p.slice(1))) return null } else if (p.slice(1) !== state) return null
    spec += 1
  }
  return spec
}
function winner(prop, classes, state) {
  let best = null
  rules(CSS).filter((r) => !r.media).forEach((r, order) => {
    const v = decl(r.body, prop)
    if (v == null) return
    for (const s of r.selectors) {
      const spec = matches(s, classes, state)
      if (spec != null && (!best || spec > best.spec || (spec === best.spec && order >= best.order))) best = { v, spec, order }
    }
  })
  return best?.v ?? null
}
const PAGE = rules(CSS).find((r) => !r.media && r.selectors.includes('.page'))?.body || ''
const resolve = (value) => {
  let v = value
  for (let n = 0; n < 10 && /^var\(/.test(v || ''); n++) v = decl(PAGE, /^var\((--[\w-]+)/.exec(v)[1])
  return v
}
const PANEL = resolve('var(--sig-panel)')

describe('the sign-in screens keep their own Signature colours (always dark)', () => {
  it('`.page` defines the window colour itself and declares color-scheme: dark', () => {
    expect(PANEL).toBe('#111214')
    expect(decl(PAGE, 'color-scheme')).toBe('dark')
  })
  it('no gold and no old green anywhere on these screens (owner: no gold here)', () => {
    expect(CSS).not.toMatch(/--ut-gold|--accent|--ut-green|--success-ink|#dcbb5e/i)
  })
})

describe('the primary button is readable at rest, hovered and disabled (W11-R81 PD-1, W11-R82 m-2)', () => {
  // `.submitPro` composes `.submit`; both carry the same look now. Disabled is also the LOADING state.
  for (const classes of [['submit'], ['submit', 'submitPro']]) {
    for (const state of ['rest', 'hover', 'disabled']) {
      it(`.${classes.join('.')} ${state}: at least 4.5:1 and never dimmed by opacity`, () => {
        const fg = resolve(winner('color', classes, state))
        const bg = resolve(winner('background', classes, state))
        expect(fg).toMatch(/^#[0-9a-f]{6}$/i)
        expect(bg).toMatch(/^#[0-9a-f]{6}$/i)
        expect(Number(winner('opacity', classes, state) ?? 1)).toBe(1)
        expect(contrast(hexRgb(fg), hexRgb(bg))).toBeGreaterThanOrEqual(4.5)
      })
    }
  }
})

describe('every text link and label is readable on the window (W11-R84 New-2)', () => {
  for (const [cls, states] of [['switchLink', ['rest', 'hover']], ['forgotLink', ['rest', 'hover']], ['label', ['rest']], ['subtitle', ['rest']]]) {
    for (const state of states) {
      it(`.${cls}, ${state}: at least 4.5:1 on the window`, () => {
        const fg = resolve(winner('color', [cls], state))
        expect(fg).toMatch(/^#[0-9a-f]{6}$/i)
        expect(contrast(hexRgb(fg), hexRgb(PANEL))).toBeGreaterThanOrEqual(4.5)
      })
    }
  }
})

describe('the Login controls hold the 44 px floor on the touch tier (W11-R81 PD-1)', () => {
  const touch = rules(CSS).filter((r) => r.media && /max-width:\s*1024px/.test(r.media))
  it('.reveal (Show/Hide) is 44 px tall on the touch tier (review #2)', () => {
    expect(touch.filter((r) => r.selectors.includes('.reveal')).map((r) => decl(r.body, 'height'))).toContain('var(--tap-min)')
  })
  for (const cls of ['.submit', '.forgotLink']) {
    it(`${cls}: min-height var(--tap-min) inside the <=1024px query`, () => {
      const hits = touch.filter((r) => r.selectors.includes(cls))
      expect(hits.map((r) => decl(r.body, 'min-height')).filter(Boolean)).toContain('var(--tap-min)')
    })
  }
  it('CONTROL: at rest neither declares the floor (the desktop form is unchanged)', () => {
    const rest = rules(CSS).filter((r) => !r.media && (r.selectors.includes('.submit') || r.selectors.includes('.forgotLink')))
    expect(rest.length).toBeGreaterThan(0)
    expect(rest.map((r) => decl(r.body, 'min-height')).filter(Boolean)).toEqual([])
  })
})
