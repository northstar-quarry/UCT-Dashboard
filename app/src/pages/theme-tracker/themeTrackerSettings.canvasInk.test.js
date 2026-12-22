// The Theme Tracker's canvas names its own bright ink (`--tt-ink-bright`), 2026-12-22.
//
// ⚰️ QA pass 4, M11: on the Light theme the tracker inside the phone chart view keeps a dark canvas (#0a0a0a), and its
// period tabs, column heads, basis switch and "Customize" read the app's `--text-bright` (near-black on Light):
// near-black on near-black. A per-theme rule would have been a second answer to "what is this canvas?"; the canvas
// already answers it for `--tt-text` / `--tt-accent`, so it answers it for the bright ink too.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { CANVAS_INK_BRIGHT, THEME_TRACKER_DEFAULTS, themeTrackerStyleVars, mergeThemeTrackerSettings } from './themeTrackerSettings'
import { parseColor, luminance } from '../../utils/dividerColor'

const SRC = path.resolve(__dirname, '..', '..')
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8')
const withCanvas = (bg) => themeTrackerStyleVars(mergeThemeTrackerSettings({ bg }))
// WCAG relative luminance and contrast (utils/dividerColor's `luminance` is a gamma-space luma: right for "is this
// canvas light?", wrong for a contrast ratio).
const wcagL = (c) => {
  const [r, g, b] = parseColor(c).map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => {
  const [hi, lo] = [wcagL(a), wcagL(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

describe('theme tracker: the canvas names its bright ink', () => {
  it('no custom canvas, no token: the labels keep the app theme\'s ink', () => {
    const vars = themeTrackerStyleVars(mergeThemeTrackerSettings({}))
    expect(vars['--tt-bg']).toBeUndefined()
    expect(vars['--tt-ink-bright']).toBeUndefined()
  })

  it('a dark canvas names the light ink, a light canvas the dark ink (whatever the app theme is)', () => {
    expect(withCanvas('#0a0a0a')['--tt-ink-bright']).toBe(CANVAS_INK_BRIGHT.onDark)   // the phone chart view's tracker
    expect(withCanvas('#10243a')['--tt-ink-bright']).toBe(CANVAS_INK_BRIGHT.onDark)
    expect(withCanvas('#ffffff')['--tt-ink-bright']).toBe(CANVAS_INK_BRIGHT.onLight)
    expect(withCanvas('#f4f1e8')['--tt-ink-bright']).toBe(CANVAS_INK_BRIGHT.onLight)
  })

  it('a gradient canvas is read at its top stop, as its other inks are', () => {
    const vars = themeTrackerStyleVars(mergeThemeTrackerSettings({ bgMode: 'gradient', bgGradient: { top: '#ffffff', bottom: '#dfe6ee' } }))
    expect(vars['--tt-ink-bright']).toBe(CANVAS_INK_BRIGHT.onLight)
  })

  it('the ink clears WCAG AA (4.5:1) on dark and on light canvases', () => {
    // Not claimed for a mid-grey canvas (about #6b6b6b to #7f7f7f): no near-black or near-white ink reaches 4.5:1 there.
    // The ink flips where the canvas's other inks flip (`luminance(rgb) > 0.5`, as chromeFor), so they never disagree.
    for (const bg of ['#000000', '#0a0a0a', '#10243a', '#2a2d33', '#4a4f56', '#9aa0a8', '#c8ccd2', '#f4f1e8', '#ffffff']) {
      const ink = withCanvas(bg)['--tt-ink-bright']
      expect(ink, bg).toBeTruthy()
      expect(contrast(ink, bg), `${ink} on ${bg}`).toBeGreaterThanOrEqual(4.5)
    }
    expect(contrast(CANVAS_INK_BRIGHT.onLight, '#0a0a0a'), 'the pair this replaced: the Light ink on the dark canvas').toBeLessThan(1.5)
  })

  it('it flips with the canvas\'s other inks, never against them', () => {
    for (const bg of ['#0a0a0a', '#7f7f7f', '#808080', '#818181', '#ffffff']) {
      const vars = withCanvas(bg)
      const light = luminance(parseColor(bg)) > 0.5
      expect(vars['--tt-ink-bright'], bg).toBe(light ? CANVAS_INK_BRIGHT.onLight : CANVAS_INK_BRIGHT.onDark)
      expect(wcagL(vars['--tt-text-strong']) < 0.5, bg).toBe(light)   // the strong text is dark exactly when the bright ink is
    }
  })

  it('the two inks ARE the app\'s --text-bright, dark family and Light (styles/tokens.css is the authority)', () => {
    const css = read('styles/tokens.css')
    const light = css.indexOf("[data-theme='light']") >= 0 ? css.indexOf("[data-theme='light']") : css.indexOf('[data-theme="light"]')
    expect(light).toBeGreaterThan(0)
    const first = /--text-bright:\s*(#[0-9a-fA-F]{6})\s*;/.exec(css)
    expect(first.index).toBeLessThan(light)   // the root (dark) declaration comes before the Light block
    const inLight = [...css.matchAll(/--text-bright:\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => m[1].toLowerCase())
    expect(inLight).toHaveLength(2)           // root and Light, nothing else declares it: a third is a new family to decide
    expect(CANVAS_INK_BRIGHT.onDark).toBe(first[1].toLowerCase())
    expect(CANVAS_INK_BRIGHT.onLight).toBe(inLight[1])
  })

  it('⛔ the labels that sit on the canvas read the canvas ink first, then the app ink', () => {
    const css = read('pages/ThemeTrackerPage.module.css').replace(/\/\*[\s\S]*?\*\//g, '')
    const body = (selector) => {
      const m = new RegExp(`(?:^|\\n)${selector.replace(/[.,]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(css)
      expect(m, `${selector} has no rule of its own`).toBeTruthy()
      return m[1]
    }
    for (const selector of ['.periodTab', '.basisBtn', '.colLabelActive', '.colLabel', '.setEditBtn, .setAddBtn']) {
      expect(body(selector), selector).toMatch(/(?:^|[\s;])color:\s*var\(--tt-ink-bright,\s*var\(--text-bright,\s*#e4e6ea\)\)\s*;/)
    }
  })

  it('the default canvas is the one the token is absent for (non-vacuity of the first test)', () => {
    expect(withCanvas(THEME_TRACKER_DEFAULTS.bg)['--tt-ink-bright']).toBeUndefined()
    expect(withCanvas(THEME_TRACKER_DEFAULTS.bg.toUpperCase())['--tt-ink-bright']).toBeUndefined()
  })
})
