/* global process */
// Wave 8 (Task 8.17 fix round 1): My tools' stylesheets against its own markup: myTools.module.css, and the parts every
// Notebook window is made of (library/parts.module.css, drawn by library/Window.jsx). jsdom applies no CSS, so these read
// the source, and every set is DERIVED from the JSX and the stylesheets, never a hand list.
//
// 1. Only the window itself has a fixed height (`steady`). A push-in panel (notes, versions, rename, archive, delete, the
//    restore question) flows in the window's scrolling body; one that set a height clipped or doubled the scroll.
// 2. (Ruling R-37) A class that sets `display` beats the `hidden` attribute, so any class rendered with `hidden={...}`
//    that sets display must carry its own `.x[hidden] { display: none }` (the list behind a panel stayed visible).
// 3. (fix 2, I-1) Every outline is VALID in every theme: `<width> <style> <one colour>`. `--focus-ring` is a
//    box-shadow value, so `outline: 2px solid var(--focus-ring, …)` is invalid at computed time: no ring at all, and
//    the global ring is gone too. And every control (a clickable class, the field) has a focus-visible ring.
// 4. (fix 2, M-6) The window keeps its height from tab to tab, and never a height its own form does not have: on a tablet
//    the bottom sheet's own most, on a phone the whole screen.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseRules, declarations, themeVars, resolveVars, parseColor, THEMES } from '../../../a11y/cssAudit'

const DIR = join(process.cwd(), 'src', 'pages', 'journal-2-0', 'components', 'notebook', 'myTools')
const read = (...at) => readFileSync(join(process.cwd(), 'src', ...at), 'utf8').replace(/\r\n/g, '\n')
const CSS = readFileSync(join(DIR, 'myTools.module.css'), 'utf8')
const PARTS = read('pages', 'journal-2-0', 'components', 'notebook', 'library', 'parts.module.css')
const SOURCES = readdirSync(DIR).filter((n) => /\.jsx$/.test(n) && !/\.test\./.test(n))
  .map((n) => [n, readFileSync(join(DIR, n), 'utf8')])

/** Every JSX opening tag's text, scanning braces so `() =>` inside an attribute never ends a tag. */
function openingTags(src) {
  const out = []
  const re = /<([A-Za-z][\w.]*)\b/g
  let m
  while ((m = re.exec(src))) {
    let i = re.lastIndex
    let depth = 0
    let quote = null
    for (; i < src.length; i += 1) {
      const c = src[i]
      if (quote) { if (c === quote) quote = null; continue }
      if (depth === 0 && (c === '"' || c === "'")) { quote = c; continue }
      if (c === '{') depth += 1
      else if (c === '}') depth -= 1
      else if (c === '>' && depth === 0) break
    }
    out.push({ tag: m[1], text: src.slice(m.index, i + 1) })
  }
  return out
}
const classesOf = (text) => [...text.matchAll(/styles\.([A-Za-z]\w*)/g)].map((x) => x[1])

/** The classes the window itself is given (`<Window steady`, `<Window className={styles.X}`), and the push-in panels'
 *  root classes (the tags carrying a `data-testid="my-tools-…"` panel id). */
function panelClasses(sources) {
  const sheet = new Set()
  const pushIn = new Set()
  for (const [, src] of sources) {
    for (const t of openingTags(src)) {
      if (t.tag === 'Window') {
        if (/\ssteady\b/.test(t.text)) sheet.add('steady')
        const m = /\sclassName=\{styles\.(\w+)\}/.exec(t.text)
        if (m) sheet.add(m[1])
      }
      if (/data-testid="my-tools-(rename|archive|used-in|history|history-question|delete)"/.test(t.text)) {
        classesOf(t.text).forEach((c) => pushIn.add(c))
      }
    }
  }
  return { sheet, pushIn }
}

/** Classes (the last class of each selector part) whose rules set a height of any kind, with the property. */
function heightSetters(css) {
  const out = new Map()
  for (const r of parseRules(css)) {
    for (const d of declarations(r)) {
      if (!/^(height|min-height|max-height|block-size)$/.test(d.prop)) continue
      for (const part of r.selector.split(',')) {
        const last = part.trim().match(/\.([A-Za-z][\w-]*)/g)
        if (last) out.set(last[last.length - 1].slice(1), d.prop)
      }
    }
  }
  return out
}

function hiddenDefects(sources, css) {
  const hidden = new Set()
  for (const [, src] of sources) for (const t of openingTags(src)) if (/\shidden=\{/.test(t.text)) classesOf(t.text).forEach((c) => hidden.add(c))
  const sets = new Set()
  const guarded = new Set()
  for (const r of parseRules(css)) {
    const disp = declarations(r).find((d) => d.prop === 'display')
    if (!disp) continue
    for (const part of r.selector.split(',')) {
      const p = part.trim()
      const g = /^\.([A-Za-z][\w-]*)\[hidden\]$/.exec(p)
      if (g && disp.value === 'none') { guarded.add(g[1]); continue }
      const last = p.match(/\.([A-Za-z][\w-]*)/g)
      if (last && disp.value !== 'none' && !/\[hidden\]/.test(p)) sets.add(last[last.length - 1].slice(1))
    }
  }
  return { hidden, defects: [...hidden].filter((c) => sets.has(c) && !guarded.has(c)).sort() }
}

describe('My tools: only the window has a fixed height', () => {
  const { sheet, pushIn } = panelClasses(SOURCES)

  it('the derivation sees the window class and every push-in panel (non-vacuity)', () => {
    expect([...sheet]).toEqual(['steady'])
    expect([...pushIn]).toEqual(['pushPanel'])
  })

  it('no push-in panel class sets a height', () => {
    const setters = heightSetters(CSS)
    expect([...pushIn].filter((c) => setters.has(c)).map((c) => `.${c} sets ${setters.get(c)}`)).toEqual([])
    expect(heightSetters(PARTS).get('steady')).toBe('height')
  })

  it('CONTROL: a push-in panel that sets a height is SEEN', () => {
    expect(heightSetters('.pushPanel { display: flex; }\n@media (min-width: 641px) { .pushPanel { height: 80vh; } }').get('pushPanel')).toBe('height')
    expect(heightSetters('.a, .b .pushPanel { min-height: 10px; }').get('pushPanel')).toBe('min-height')
  })
})

describe('My tools: a class rendered with `hidden` that sets display is guarded (R-37)', () => {
  it('the derivation finds the hidden list behind a panel (non-vacuity)', () => {
    expect(hiddenDefects(SOURCES, CSS).hidden.has('listWrap')).toBe(true)
  })

  it('every such class has its own [hidden] rule', () => {
    expect(hiddenDefects(SOURCES, CSS).defects).toEqual([])
  })

  it('CONTROL: an unguarded one is SEEN, and a guard clears it', () => {
    const src = [['x.jsx', '<div hidden={a} className={styles.wrap}>']]
    expect(hiddenDefects(src, '.wrap { display: flex; }').defects).toEqual(['wrap'])
    expect(hiddenDefects(src, '.wrap { display: flex; }\n.wrap[hidden] { display: none; }').defects).toEqual([])
  })
})

/** Outline declarations that are not a valid `<width> <style> <colour>` in some theme, as "selector: value (theme)". */
export function badOutlines(css, vars = themeVars()) {
  const bad = []
  for (const r of parseRules(css)) {
    for (const d of declarations(r)) {
      if (d.prop !== 'outline' || /^(none|0)$/.test(d.value)) continue
      for (const theme of THEMES) {
        let ok = false
        try {
          const parts = resolveVars(d.value, vars[theme]).trim().split(/\s+(?![^(]*\))/)
          ok = parts.length === 3 && /^\d+(\.\d+)?px$/.test(parts[0]) && /^(solid|dashed|dotted|double)$/.test(parts[1])
            && !!parseColor(parts[2])
        } catch { ok = false }
        if (!ok) { bad.push(`${r.selector}: ${d.value} (${theme})`); break }
      }
    }
  }
  return bad
}

/** Clickable classes (cursor: pointer) and fields with no focus-visible ring of their own. */
export function ringless(css) {
  const clickable = new Set()
  const ringed = new Set()
  for (const r of parseRules(css)) {
    const decls = declarations(r)
    for (const part of r.selector.split(',')) {
      const p = part.trim()
      const cls = p.match(/\.([A-Za-z][\w-]*)/g)
      if (!cls) continue
      const last = cls[cls.length - 1].slice(1)
      if (decls.some((d) => d.prop === 'cursor' && d.value === 'pointer') && !/:/.test(p)) clickable.add(last)
      if (/:focus-visible|:has\(:focus-visible\)/.test(p) && decls.some((d) => d.prop === 'outline' || d.prop === 'box-shadow')) {
        ringed.add(cls[0].slice(1))
      }
    }
  }
  return [...clickable, 'input'].filter((c) => !ringed.has(c)).sort()
}

describe('My tools: every focus ring is real (fix 2, I-1)', () => {
  it('every outline is a valid width, style and colour in every theme', () => {
    for (const css of [CSS, PARTS]) {
      expect(css).toMatch(/outline:/)                                   // non-vacuity
      expect(badOutlines(css)).toEqual([])
    }
  })
  it('every control has a focus-visible ring', () => {
    expect(ringless(`${PARTS}\n${CSS}`)).toEqual([])
  })
  it('CONTROL: the --focus-ring outline is SEEN as invalid; a plain colour passes', () => {
    expect(badOutlines('.a:focus-visible { outline: 2px solid var(--focus-ring, var(--ut-gold)); }')).toHaveLength(1)
    expect(badOutlines('.a:focus-visible { outline: 2px solid var(--ut-gold); }')).toEqual([])
    expect(ringless('.a { cursor: pointer; } .input { color: red; }')).toEqual(['a', 'input'])
    expect(ringless('.a { cursor: pointer; } .a:focus-visible, .input:focus-visible { outline: 2px solid red; }')).toEqual([])
  })
})

/** The condition of the @media block a rule stands in, or ''. */
function mediaOf(r) {
  for (const m of r.text.matchAll(/@media([^{]+)\{/g)) {
    let i = m.index + m[0].length
    const from = i
    for (let depth = 1; i < r.text.length && depth > 0; i += 1) depth += r.text[i] === '{' ? 1 : r.text[i] === '}' ? -1 : 0
    if (r.bodyStart > from && r.bodyStart < i) return m[1].trim()
  }
  return ''
}

/** Every height `.steady` is given, by where it holds: a media condition, `sheet:<variant>` for one form of the Sheet, or
 *  `base`. */
function steadyHeights(css) {
  const out = {}
  for (const r of parseRules(css)) {
    if (!/\.steady\b/.test(r.selector)) continue
    const height = declarations(r).find((d) => d.prop === 'height')
    if (!height) continue
    const form = /\[data-sheet-variant='([\w-]+)'\]/.exec(r.selector)
    out[mediaOf(r) || (form ? `sheet:${form[1]}` : 'base')] = height.value
  }
  return out
}

describe('My tools: the window keeps one height, the one its form can have (fix 2, M-6)', () => {
  it('on a desktop a height of its own; as a bottom sheet the sheet\'s own most; on a phone the whole screen', () => {
    const got = steadyHeights(PARTS)
    const tablet = Object.keys(got).filter((k) => /max-width:\s*1024px/.test(k))
    expect(Object.keys(got).sort()).toEqual([...tablet, 'base', 'sheet:fullscreen'].sort())
    expect(tablet).toHaveLength(1)
    expect(got.base).toMatch(/^min\(82vh, \d+px\)$/)
    // the bottom sheet's own max-height (components/mobile/Sheet.module.css): taller would be cut at the top
    const most = /\.panel_bottom-sheet \{[^}]*max-height: ([^;]+);/.exec(read('components', 'mobile', 'Sheet.module.css'))[1]
    expect(got[tablet[0]]).toBe(most)
    expect(got['sheet:fullscreen']).toBe('100%')
  })
  it('CONTROL: a height in a base rule, a media query and one form are each SEEN', () => {
    expect(steadyHeights('.steady { height: 80vh; } @media (max-width: 1024px) { .steady { height: 90vh; } }'))
      .toEqual({ base: '80vh', '(max-width: 1024px)': '90vh' })
    expect(steadyHeights("[data-sheet-variant='fullscreen'] > .steady { height: 100%; }")).toEqual({ 'sheet:fullscreen': '100%' })
  })
})

/** A rule's selectors: a comma inside `:not(...)` does not end one. */
const selectorsOf = (r) => r.selector.split(/,(?![^(]*\))/)

/** `:hover` rules that would light up a control while it is aria-disabled (fix 3, m3). The classes are DERIVED: any
 *  class the stylesheet styles under `[aria-disabled='true']` can be aria-disabled, so its hover must exclude it. */
export function hoverOnDisabled(css) {
  const disableable = new Set()
  const rules = parseRules(css)
  for (const r of rules) {
    for (const part of selectorsOf(r)) {
      const m = /\.([A-Za-z][\w-]*)\[aria-disabled=['"]true['"]\]/.exec(part)
      if (m) disableable.add(m[1])
    }
  }
  const bad = []
  for (const r of rules) {
    for (const part of selectorsOf(r)) {
      const m = /\.([A-Za-z][\w-]*):hover/.exec(part)
      if (m && disableable.has(m[1]) && !/:not\([^)]*\[aria-disabled=['"]true['"]\]\)/.test(part)) bad.push(part.trim())
    }
  }
  return { disableable, bad }
}

describe('My tools: an aria-disabled control does not light up on hover (fix 3, m3)', () => {
  it('the derivation finds the aria-disabled controls (non-vacuity)', () => {
    const { disableable } = hoverOnDisabled(PARTS)
    for (const c of ['btn', 'main', 'itemMain']) expect(disableable.has(c)).toBe(true)
  })
  it('every hover rule on one of them excludes aria-disabled', () => {
    for (const css of [CSS, PARTS]) expect(hoverOnDisabled(css).bad).toEqual([])
    // the looks a button wears with `.btn`: each has a hover of its own
    const looks = parseRules(PARTS).flatMap(selectorsOf)
      .map((s) => s.trim()).filter((s) => /^\.(ghost|icon|danger|main):hover/.test(s))
    expect(looks.length).toBeGreaterThanOrEqual(4)
    expect(looks.filter((s) => !/:not\([^)]*\[aria-disabled='true'\]\)/.test(s))).toEqual([])
  })
  it('CONTROL: a plain hover on an aria-disabled control is SEEN', () => {
    const css = ".b[aria-disabled='true'] { opacity: .5; } .b:hover { background: red; } .c:hover { color: red; }"
    expect(hoverOnDisabled(css).bad).toEqual(['.b:hover'])
    expect(hoverOnDisabled(".b[aria-disabled='true'] { opacity: .5; } .b:hover:not([aria-disabled='true']) { color: red; }").bad).toEqual([])
    expect(hoverOnDisabled(".b[aria-disabled='true'] { opacity: .5; } .b:hover:not(:disabled, [aria-disabled='true']) { color: red; }").bad).toEqual([])
    expect(hoverOnDisabled(".b[aria-disabled='true'] { opacity: .5; } .b:hover:not(:disabled) { color: red; }").bad).toEqual(['.b:hover:not(:disabled)'])
  })
})
