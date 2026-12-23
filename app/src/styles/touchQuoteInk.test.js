// app/src/styles/touchQuoteInk.test.js
//
// The phone and tablet quote screens colour TEXT with the text inks (`--m-up-ink` / `--m-down-ink`, i.e.
// `--success-ink` / `--danger-ink`), never the candle hues (`--m-up` / `--m-down` / `--gain` / `--loss`).
//
// Top-tier audit round 2 §3, measured from the theme tokens: `--loss` #df4646 reads 4.62:1 on `--bg` but 4.31:1 on
// `--bg-surface` and 4.01:1 on `--bg-elevated`, and 4.18:1 on Today's card (`--signature-card`): under WCAG AA's
// 4.5:1 for small text. Today coloured its down % with the raw `--m-down`. The candle hues stay right for a candle,
// a bar or a dot; text reads in an ink. (`terminalReachableContrast` holds the Terminal to the same rule.)
//
//   1. no `color:` in these stylesheets names a candle hue first;
//   2. Today's up/down text, as declared, clears 4.5:1 on its card in every dark theme (the Signature card is dark-only
//      by its spec, docs/uct-signature-style.md section 6), and the old declaration is the control that must fail.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { allThemes, parseColor, resolveVars } from '../pages/terminal/a11y/__tests__/terminalContrast'
import { contrast, relLum } from './__tests__/contrastMath'

const SRC = join(process.cwd(), 'src')
const read = (p) => readFileSync(join(SRC, p), 'utf8')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '')

/** The touch screens that print a quote's change as text. */
const QUOTE_CSS = [
  'pages/today/Today.module.css',
  'components/mobile/TickerHubSheet.module.css',
  'components/mobile/StockPage.module.css',
  'pages/charts/mobile/MobileSymbolSheet.module.css',
  'pages/charts/mobile/MobileAlertSheet.module.css',
  'pages/AlertsCenter.module.css',
]

const CANDLE_TEXT = /(?:^|[;{\s])color\s*:\s*var\(\s*--(?:m-up|m-down|gain|loss)\s*[,)]/

describe('quote text on touch screens is coloured with an ink', () => {
  it('the detector sees a candle hue used as a text colour, and passes an ink (control)', () => {
    expect(CANDLE_TEXT.test('.down { color: var(--m-down, var(--loss)); }')).toBe(true)
    expect(CANDLE_TEXT.test('.x { color: var(--loss); }')).toBe(true)
    expect(CANDLE_TEXT.test('.down { color: var(--m-down-ink, var(--danger-ink)); }')).toBe(false)
    expect(CANDLE_TEXT.test('.bar { background: var(--loss); }')).toBe(false)
  })
  for (const file of QUOTE_CSS) {
    it(file, () => {
      const bad = stripComments(read(file)).split('\n').filter((l) => CANDLE_TEXT.test(l))
      expect(bad, `${file} colours text with a candle hue; use --m-up-ink / --m-down-ink`).toEqual([])
    })
  }
})

/** Every `--x: value` in the :root block of a stylesheet. */
function rootProps(css) {
  const body = /:root\s*\{([\s\S]*?)\n\}/.exec(stripComments(css))?.[1] || ''
  return [...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()])
}
const MOBILE_TOKENS = rootProps(read('styles/mobileTokens.css'))

/** The value Today.module.css gives `prop` in the rule whose whole selector is `sel`. */
function todayDecl(sel, prop = 'color') {
  const css = stripComments(read('pages/today/Today.module.css'))
  for (const [, sels, decls] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (sels.trim() !== sel) continue
    const m = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+?)\\s*(?:;|$)`).exec(decls.trim())
    if (m) return m[1]
  }
  return null
}

function darkThemes() {
  return Object.entries(allThemes())
    .map(([name, vars]) => [name, new Map([...vars, ...MOBILE_TOKENS])])
    .filter(([, vars]) => relLum(parseColor(resolveVars('var(--bg)', vars)).rgb) < 0.2)
}
const ratio = (fg, vars) => contrast(parseColor(resolveVars(fg, vars)).rgb,
  parseColor(resolveVars('var(--signature-card, #1a1b1f)', vars)).rgb)

describe("Today's change text clears WCAG AA on its card", () => {
  it('the theme list is real', () => {
    expect(darkThemes().length).toBeGreaterThan(10)
  })
  for (const sel of ['.up', '.down']) {
    it(`${sel} reads >= 4.5:1 in every dark theme`, () => {
      const value = todayDecl(sel)
      expect(value, `Today.module.css has no ${sel} colour`).toBeTruthy()
      const low = darkThemes().map(([name, vars]) => [name, ratio(value, vars)]).filter(([, r]) => r < 4.5)
      expect(low.map(([n, r]) => `${n} ${r.toFixed(2)}:1`)).toEqual([])
    })
  }
  it('control: the old raw candle red fails on the same card (so this rail can go red)', () => {
    const dark = darkThemes().find(([n]) => n === 'dark')
    expect(dark).toBeTruthy()
    expect(ratio('var(--m-down, var(--loss))', dark[1])).toBeLessThan(4.5)
  })
})
