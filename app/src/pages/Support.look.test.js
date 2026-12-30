// Fix round 2 (2026-12-23): what "Your reports" looks like, held from the stylesheet and the token files (jsdom lays
// nothing out, so these are read as text and worked out, and the real screens are in the pictures).
//   1. "Search your reports" is a full touch target at 1024 and narrower (it was 36 px: its own two-class rule
//      outranked the bare one in the touch block).
//   2. A long title stops after two lines with the browser's ellipsis; the thread heading wraps and is never cut.
//   3. Light theme: the row's note and time, and the "Fixed" chip, reach 4.5:1 on a card, a hovered row and the chip.
//   4. Light theme: the filter button above the list (and Topic on the form) can be read. It was #ededed on a card.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (p) => readFileSync(join(globalThis.process.cwd(), p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const PAGE = read('src/pages/Support.module.css')
const TOKENS = read('src/styles/tokens.css')
const SIGNATURE = read('src/styles/signature.css')

/** Every rule of `css`, in order: { media, selectors, body, at }. One level of @media is followed. */
function rules(css) {
  const out = []
  const walk = (text, media, base) => {
    let i = 0
    while (i < text.length) {
      const open = text.indexOf('{', i)
      if (open === -1) break
      let depth = 1
      let j = open + 1
      for (; j < text.length && depth > 0; j++) depth += text[j] === '{' ? 1 : text[j] === '}' ? -1 : 0
      const head = text.slice(i, open).trim()
      const body = text.slice(open + 1, j - 1)
      if (head.startsWith('@media')) walk(body, head.replace(/\s+/g, ' '), base + open + 1)
      else if (!head.startsWith('@')) {
        out.push({ media, selectors: head.split(',').map((s) => s.replace(/\s+/g, ' ').trim()), body: body.replace(/\s+/g, ' ').trim(), at: base + i })
      }
      i = j
    }
  }
  walk(css, '', 0)
  return out
}
const PAGE_RULES = rules(PAGE)
const decl = (body, prop) => new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`).exec(body)?.[1].trim()
const ruleFor = (selector, media = '') => PAGE_RULES.filter((r) => r.media === media && r.selectors.includes(selector))

// ── colour ──
const hex = (c) => { const m = /^#([0-9a-f]{6})$/i.exec(c); return m ? [0, 2, 4].map((k) => parseInt(m[1].slice(k, k + 2), 16)) : null }
const rgba = (c) => { const m = /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)$/.exec(c); return m ? { rgb: [+m[1], +m[2], +m[3]], a: +m[4] } : null }
const over = (top, under) => top.rgb.map((v, k) => v * top.a + under[k] * (1 - top.a))
const lum = (rgb) => {
  const [r, g, b] = rgb.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05) }

/** The custom properties a block declares, for the first rule whose selector list has `selector`. */
function props(css, selector) {
  const r = rules(css).find((x) => x.media === '' && x.selectors.includes(selector))
  const out = {}
  for (const m of (r?.body || '').matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)) out[m[1]] = m[2].trim()
  return out
}
// The light theme as a Signature page reads it: its own light block, then its base block, then the app's light tokens.
const LIGHT = [props(SIGNATURE, "[data-theme='light'] .uct-sig"), props(SIGNATURE, '.uct-sig'), props(TOKENS, '[data-theme="light"]')]
function resolve(value, depth = 0) {
  const v = String(value).trim()
  const ref = /^var\((--[\w-]+)\)$/.exec(v)
  if (!ref) return v
  if (depth > 8) throw new Error(`a loop at ${v}`)
  const layer = LIGHT.find((l) => ref[1] in l)
  if (!layer) throw new Error(`${ref[1]} is not a light token`)
  return resolve(layer[ref[1]], depth + 1)
}
const ink = (value) => hex(resolve(value))

describe('the token reader (so a wrong read cannot pass for a pass)', () => {
  it('reads the light theme\'s own values', () => {
    expect(resolve('var(--set-card)')).toBe('#f4f5f6')
    expect(resolve('var(--set-faint)')).toBe('#57606a')     // was #6b7280 until 2026-12-27: styles/signatureSurfaces.test.js
    expect(resolve('var(--set-dim)')).toBe('#57606a')
    expect(resolve('var(--set-good)')).toBe('#1a703f')
    expect(resolve('var(--success-ink)')).toBe('#1a703f')
    expect(rgba(resolve('var(--set-soft)'))).toEqual({ rgb: [0, 0, 0], a: 0.045 })
  })
  it('works a known ratio out: black on white is 21, and the grey that was there is 4.43', () => {
    expect(ratio([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5)
    expect(ratio(hex('#6b7280'), hex('#f4f5f6'))).toBeCloseTo(4.43, 2)
  })
})

describe('light theme: the row\'s quiet text and the "Fixed" chip reach 4.5:1', () => {
  const card = ink('var(--set-card)')
  const soft = rgba(resolve('var(--set-soft)'))
  const hovered = over(soft, card)                 // a row under the pointer
  const chip = over(soft, card)                    // the status chip's fill, on a card
  const chipHovered = over(soft, hovered)          // and on a hovered row
  const lightColor = (cls) => {
    const r = ruleFor(`:global([data-theme='light']) ${cls}`)
    expect(r, `a light rule for ${cls}`).toHaveLength(1)
    return decl(r[0].body, 'color')
  }

  it.each(['.reportNote', '.ticketMeta'])('%s on a card and on a hovered row', (cls) => {
    const c = ink(lightColor(cls))
    expect(ratio(c, card)).toBeGreaterThanOrEqual(4.5)
    expect(ratio(c, hovered)).toBeGreaterThanOrEqual(4.5)
  })

  it('the "Fixed" chip on its own fill, on a card and on a hovered row', () => {
    const c = ink(lightColor('.badgeDone'))
    expect(ratio(c, chip)).toBeGreaterThanOrEqual(4.5)
    expect(ratio(c, chipHovered)).toBeGreaterThanOrEqual(4.5)
  })

  it('and in the other up and down palettes, whose light themes carry their own ink for it', () => {
    const inks = rules(TOKENS)
      .filter((r) => r.selectors.some((s) => /\[data-theme="light"\]/.test(s)))
      .map((r) => decl(r.body, '--success-ink')).filter(Boolean).map((v) => v.split(' ')[0])
    expect(inks.length).toBeGreaterThanOrEqual(3)                 // the classic light theme and two palettes
    for (const v of inks) expect(ratio(hex(v), chipHovered), v).toBeGreaterThanOrEqual(4.5)
  })

  it('CONTROL: the inks that were there miss it on the same grounds (4.43 and 4.45), which is why they changed', () => {
    expect(ratio(hex('#6b7280'), card)).toBeLessThan(4.5)
    expect(ratio(hex('#1c7a45'), chip)).toBeLessThan(4.5)
  })

  it('dark keeps its own inks: the change is the light theme\'s alone', () => {
    for (const cls of ['.reportNote', '.ticketMeta']) expect(decl(ruleFor(cls)[0].body, 'color')).toBe('var(--set-faint)')
    expect(decl(ruleFor('.badgeDone')[0].body, 'color')).toBe('var(--set-good)')
  })
})

describe('light theme: the filter and Topic buttons (the house dropdown, drawn for dark boards)', () => {
  const card = ink('var(--set-card)')
  const LIGHT_BTN = ":global([data-theme='light']) .choiceBtn"
  const wash = (value) => over(rgba(resolve(value)), card)

  it('take the page\'s own ink on its own wash: 4.5:1 for the words, 3:1 for the little arrow', () => {
    const r = ruleFor(LIGHT_BTN)
    expect(r).toHaveLength(1)
    const fill = wash(decl(r[0].body, 'background'))
    expect(ratio(ink(decl(r[0].body, 'color')), fill)).toBeGreaterThanOrEqual(4.5)
    expect(ratio(ink(decl(r[0].body, '--menu-text-dim')), fill)).toBeGreaterThanOrEqual(3)
  })

  it('under the pointer and while its menu is open: a deeper wash, the words still 4.5:1', () => {
    const r = ruleFor(`${LIGHT_BTN}:hover`)
    expect(r).toHaveLength(1)
    expect(r[0].selectors).toContain(`${LIGHT_BTN}[aria-expanded='true']`)
    const fill = wash(decl(r[0].body, 'background'))
    expect(fill).not.toEqual(wash(decl(ruleFor(LIGHT_BTN)[0].body, 'background')))
    expect(ratio(ink(decl(ruleFor(LIGHT_BTN)[0].body, 'color')), fill)).toBeGreaterThanOrEqual(4.5)
  })

  it('its focus ring is the light theme\'s ring (the house one is a white line)', () => {
    const r = ruleFor(`${LIGHT_BTN}:focus-visible`)
    expect(r).toHaveLength(1)
    const ring = rgba(resolve(decl(r[0].body, 'outline-color')))
    expect(ratio(over(ring, card), card)).toBeGreaterThanOrEqual(3)
  })

  it('CONTROL: the house button as drawn cannot be read on a light card, which is why the page steps in', () => {
    const house = rules(read('src/components/chart/ChoiceMenu.module.css'))
    const btn = house.find((x) => x.media === '' && x.selectors.includes('.btn'))
    expect(decl(btn.body, 'color')).toBe('var(--menu-text, #ededed)')
    expect(props(TOKENS, ':root')['--menu-text']).toBe('#ededed')            // one value, whatever the theme
    // Support does not ask for its pop-ups in the page's theme (components/chart/menusOf.js), so it gets the dark value
    const dark = /^var\(--pick-fill, (.+)\)$/.exec(decl(btn.body, 'background'))[1]
    const fill = over(rgba(dark.replace(/0\.(\d+)\)$/, '.$1)')), card)
    expect(ratio(hex('#ededed'), fill)).toBeLessThan(1.5)
    const focus = house.find((x) => x.media === '' && x.selectors.includes('.btn:focus-visible'))
    expect(decl(focus.body, 'outline')).toMatch(/rgba\(248, 247, 243/)
  })

  it('dark is left to the house button: the page sets no colour on it there', () => {
    const plain = PAGE_RULES.filter((x) => x.selectors.includes('.choiceBtn'))
    expect(plain.length).toBeGreaterThan(0)                                  // the touch block's height rule
    for (const x of plain) {
      expect(decl(x.body, 'color')).toBeUndefined()
      expect(decl(x.body, 'background')).toBeUndefined()
    }
  })
})

describe('"Search your reports" is a full touch target at 1024 and narrower', () => {
  const TOUCH = '@media (max-width: 1024px)'
  it('the touch rule names the small search by its own two classes, after the rule that makes it 36 px', () => {
    const small = ruleFor('.searchSmall .searchInput')
    expect(small).toHaveLength(1)
    expect(decl(small[0].body, 'height')).toBe('36px')
    const touch = ruleFor('.searchSmall .searchInput', TOUCH)
    expect(touch).toHaveLength(1)
    expect(decl(touch[0].body, 'height')).toBe('var(--tap-min, 44px)')
    expect(touch[0].at).toBeGreaterThan(small[0].at)              // same weight, so the later one wins
    expect(decl(touch[0].body, 'font-size')).toBe('16px')         // under 16 px an iPhone zooms the page on focus
    expect(props(TOKENS, ':root')['--tap-min']).toBe('44px')
  })
  it('no narrower block makes it small again', () => {
    const later = PAGE_RULES.filter((r) => r.media && r.media !== TOUCH && r.selectors.some((s) => /searchInput/.test(s)))
    expect(later.map((r) => decl(r.body, 'height')).filter(Boolean)).toEqual([])
  })
})

describe('a long title', () => {
  it('in a row: two lines, then the browser\'s ellipsis', () => {
    const [r] = ruleFor('.ticketSubject')
    expect(decl(r.body, 'display')).toBe('-webkit-box')
    expect(decl(r.body, '-webkit-line-clamp')).toBe('2')
    expect(decl(r.body, '-webkit-box-orient')).toBe('vertical')
    expect(decl(r.body, 'overflow')).toBe('hidden')
    expect(decl(r.body, 'overflow-wrap')).toBe('anywhere')        // one long word cannot push the row wide
    expect(decl(r.body, 'white-space')).toBeUndefined()
    // and no touch block undoes it
    expect(PAGE_RULES.filter((x) => x.media && x.selectors.includes('.ticketSubject'))).toEqual([])
  })
  it('in the thread heading: it wraps, and is never clamped', () => {
    const [r] = ruleFor('.threadSubject')
    expect(decl(r.body, 'overflow-wrap')).toBe('anywhere')
    expect(decl(r.body, '-webkit-line-clamp')).toBeUndefined()
    expect(decl(r.body, 'white-space')).toBeUndefined()
    expect(decl(r.body, 'text-overflow')).toBeUndefined()
  })
})
