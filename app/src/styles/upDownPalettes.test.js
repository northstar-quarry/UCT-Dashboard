// app/src/styles/upDownPalettes.test.js
//
// The colour-blind up/down option (lib/displayPrefs.js) is only an accessibility feature if its TEXT is readable:
// every palette's text inks clear WCAG AA (4.5:1) on every card surface of every theme, measured from the token hex
// values the same way styles/touchQuoteInk.test.js measures the default inks.
//
//   1. every palette in UPDOWN_PALETTES other than the default has a token block in tokens.css (and only those);
//   2. its inks (--success-ink / --danger-ink, and the touch inks --m-up-ink / --m-down-ink that read them) clear
//      4.5:1 on --bg, --bg-surface, --bg-elevated, --bg-hover in every theme, plus the Signature card in the dark ones;
//   3. the text drawn ON an up/down fill (--on-gain / --on-loss) clears 4.5:1 on that fill;
//   4. control: the candle hue used as text fails somewhere, so this rail can go red;
//   5. errors stay red under EVERY palette (the default included) in every theme: --color-danger and --error-ink are
//      a red hue and --error-ink clears 4.5:1 on every card surface. Control: had --color-danger kept reading
//      var(--loss), "Red up / green down" would paint it green, and this rail says so.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { allThemes, parseColor, resolveVars, SURFACES } from '../pages/terminal/a11y/__tests__/terminalContrast'
import { composite, contrast, relLum } from './__tests__/contrastMath'
import { UPDOWN_PALETTES, UPDOWN_DEFAULT } from '../lib/displayPrefs'

const SRC = join(process.cwd(), 'src')
const read = (p) => readFileSync(join(SRC, p), 'utf8')
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '')
const TOKENS = strip(read('styles/tokens.css'))

function props(header) {
  const at = TOKENS.indexOf(header)
  if (at < 0) return null
  const body = TOKENS.slice(TOKENS.indexOf('{', at) + 1, TOKENS.indexOf('}', at))
  return new Map([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]))
}
const rootProps = (css) => new Map([...(/:root\s*\{([\s\S]*?)\n\}/.exec(strip(css))?.[1] || '')
  .matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]))
const MOBILE = rootProps(read('styles/mobileTokens.css'))

const isDark = (vars) => relLum(parseColor(resolveVars('var(--bg)', vars)).rgb) < 0.2

/** Every theme with the palette applied the way the cascade applies it: the palette block, then (light family) its
 *  light block, which is more specific. */
function themesWith(id) {
  const base = props(`:root[data-updown="${id}"] {`) || new Map()
  const light = props(`:root[data-updown="${id}"][data-theme="light"] {`) || new Map()
  return Object.entries(allThemes()).map(([name, vars]) => {
    const dark = isDark(vars)
    const v = new Map([...vars, ...MOBILE, ...base, ...(dark ? [] : light)])
    return [name, v, dark]
  })
}
// A translucent surface (light's --bg-hover is rgba(0,0,0,0.05)) is what it looks like over the page: composited on --bg.
function color(expr, vars) {
  const c = parseColor(resolveVars(expr, vars))
  if (c.alpha >= 1) return c.rgb
  return composite(c.rgb, c.alpha, parseColor(resolveVars('var(--bg)', vars)).rgb)
}
const ratio = (fg, bg, vars) => contrast(color(fg, vars), color(bg, vars))

const PICKABLE = UPDOWN_PALETTES.filter((p) => p.id !== UPDOWN_DEFAULT)

describe('up/down palettes', () => {
  it('every palette but the default has its two token blocks, and tokens.css has no block for an unknown id', () => {
    expect(PICKABLE.length).toBeGreaterThan(0)
    for (const p of PICKABLE) {
      expect(props(`:root[data-updown="${p.id}"] {`), p.id).toBeTruthy()
      expect(props(`:root[data-updown="${p.id}"][data-theme="light"] {`), `${p.id} light`).toBeTruthy()
    }
    const declared = [...TOKENS.matchAll(/data-updown="([\w-]+)"/g)].map((m) => m[1])
    expect([...new Set(declared)].sort()).toEqual(PICKABLE.map((p) => p.id).sort())
  })

  it('the theme list is real (dark and light both present)', () => {
    const t = themesWith(PICKABLE[0].id)
    expect(t.filter(([, , d]) => d).length).toBeGreaterThan(10)
    expect(t.filter(([, , d]) => !d).length).toBeGreaterThan(3)
  })

  for (const p of PICKABLE) {
    describe(p.id, () => {
      for (const ink of ['var(--success-ink)', 'var(--danger-ink)', 'var(--m-up-ink)', 'var(--m-down-ink)']) {
        it(`${ink} reads >= 4.5:1 on every card surface of every theme`, () => {
          const low = []
          for (const [name, vars, dark] of themesWith(p.id)) {
            const surfaces = [...SURFACES.map((s) => `var(${s})`), ...(dark ? ['var(--signature-card, #1a1b1f)'] : [])]
            for (const bg of surfaces) {
              const r = ratio(ink, bg, vars)
              if (r < 4.5) low.push(`${name} on ${bg} ${r.toFixed(2)}:1`)
            }
          }
          expect(low).toEqual([])
        })
      }
      it('text on an up/down fill reads >= 4.5:1', () => {
        const low = []
        for (const [name, vars] of themesWith(p.id)) {
          for (const [fg, bg] of [['var(--on-gain)', 'var(--gain)'], ['var(--on-loss)', 'var(--loss)']]) {
            const r = ratio(fg, bg, vars)
            if (r < 4.5) low.push(`${name} ${fg} on ${bg} ${r.toFixed(2)}:1`)
          }
        }
        expect(low).toEqual([])
      })
      it('the up and down inks are not the same colour (the whole point)', () => {
        for (const [name, vars] of themesWith(p.id)) {
          expect(resolveVars('var(--m-up-ink)', vars), name).not.toBe(resolveVars('var(--m-down-ink)', vars))
        }
      })
      it('control: without its light block the dark down hue fails on a light page, so this rail can go red', () => {
        const base = props(`:root[data-updown="${p.id}"] {`)
        const lightThemes = Object.values(allThemes()).filter((v) => !isDark(v))
        const worst = Math.min(...lightThemes.map((vars) => ratio(base.get('--loss'), 'var(--bg)', new Map([...vars, ...base]))))
        expect(worst).toBeLessThan(4.5)
      })
    })
  }
})

/** Hue in degrees (0-360) of an [r,g,b] colour. */
function hue([r, g, b]) {
  const [R, G, B] = [r / 255, g / 255, b / 255]
  const max = Math.max(R, G, B), min = Math.min(R, G, B), d = max - min
  if (!d) return null
  const h = max === R ? ((G - B) / d) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4
  return (h * 60 + 360) % 360
}
const isRed = (rgb) => { const h = hue(rgb); return h != null && (h <= 15 || h >= 345) }

describe('errors stay red whatever the up/down pick', () => {
  it('"Red up / green down" is offered (the reason the error colour was split)', () => {
    expect(PICKABLE.map((p) => p.id)).toContain('red-green')
  })
  for (const p of UPDOWN_PALETTES) {
    it(`${p.id}: --color-danger and --error-ink are red, and --error-ink reads >= 4.5:1, in every theme`, () => {
      const bad = []
      for (const [name, vars, dark] of themesWith(p.id)) {
        for (const tok of ['var(--color-danger)', 'var(--error)', 'var(--error-ink)']) {
          if (!isRed(color(tok, vars))) bad.push(`${name} ${tok} is not red (${resolveVars(tok, vars)})`)
        }
        const surfaces = [...SURFACES.map((s) => `var(${s})`), ...(dark ? ['var(--signature-card, #1a1b1f)'] : [])]
        for (const bg of surfaces) {
          const r = ratio('var(--error-ink)', bg, vars)
          if (r < 4.5) bad.push(`${name} --error-ink on ${bg} ${r.toFixed(2)}:1`)
        }
      }
      expect(bad).toEqual([])
    })
  }
  it('control: an error colour that reads var(--loss) turns green under "Red up / green down"', () => {
    const [, vars] = themesWith('red-green')[0]
    const mutated = new Map([...vars, ['--color-danger', 'var(--loss)']])
    expect(isRed(color('var(--color-danger)', mutated))).toBe(false)
    expect(isRed(color('var(--color-danger)', vars))).toBe(true)
  })
  it('the up and down tokens really swap under "Red up / green down" (up is red, down is not)', () => {
    for (const [name, vars] of themesWith('red-green')) {
      expect(isRed(color('var(--gain)', vars)), name).toBe(true)
      expect(isRed(color('var(--loss)', vars)), name).toBe(false)
    }
  })
})
