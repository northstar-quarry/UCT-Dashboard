// app/src/styles/signatureSurfaces.test.js
//
// The --set-* names (styles/signature.css) are what every Signature page is drawn with: the Journal, Settings, Support,
// Admin. A page that reads only these is readable in a theme if these are, so they are measured once, here: every ink on
// every surface, in every theme a member can pick (tokens.css, styles/appThemes.js) and every up/down pair
// (lib/displayPrefs.js).
//
//   4.5:1  every ink on every surface a word rests on: the page, a card, a raised box, a well, a soft fill;
//   4.5:1  the reading inks on a row that is chosen or under the pointer (the strongest ground there is) as well,
//   4.2:1  the coloured ones there, and
//   3.9:1  the faintest one, which is why a chosen row's second line is --set-dim, never --set-faint.
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { parseColor, resolveVars, signatureThemes } from '../pages/terminal/a11y/__tests__/terminalContrast'
import { composite, contrast } from './__tests__/contrastMath'
import { UPDOWN_DEFAULT, UPDOWN_PALETTES } from '../lib/displayPrefs'
import { CARD_CELLS } from '../pages/charts/widgets/breadthWidgetSettings'

const SRC = join(globalThis.process.cwd(), 'src')
const read = f => readFileSync(join(SRC, 'styles', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const TOKENS = read('tokens.css')
const SIGNATURE = read('signature.css')
/** The names a block sets, by the exact text of its selector. */
function block(css, selector) {
  const at = css.indexOf(`${selector} {`)
  if (at < 0) return null
  return new Map([...css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at)).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(m => [m[1], m[2].trim()]))
}
const isLight = vars => resolveVars('var(--text)', vars) === '#1f2328'
/** Every theme with one up/down pair on, as the cascade lays it: the pair's tokens, its light ones, then --set-up/-down. */
function themesWith(pair) {
  return Object.entries(signatureThemes()).map(([name, vars]) => {
    if (pair === UPDOWN_DEFAULT) return [name, vars]
    const light = isLight(vars) ? block(TOKENS, `:root[data-updown="${pair}"][data-theme="light"]`) : new Map()
    return [name, new Map([...vars, ...block(TOKENS, `:root[data-updown="${pair}"]`), ...light, ...block(SIGNATURE, ':root[data-updown] .uct-sig')])]
  })
}
const colour = (vars, name, under) => {
  const c = parseColor(resolveVars(`var(${name})`, vars))
  return c.alpha == null || c.alpha >= 1 ? c.rgb : composite(c.rgb, c.alpha, under)
}
const READING = ['--set-text', '--set-bright', '--set-rest', '--set-dim']
const COLOURED = ['--set-faint', '--set-good', '--set-bad', '--set-warn', '--set-blue', '--set-violet', '--set-teal', '--set-orange', '--set-up', '--set-down', '--success-ink', '--danger-ink', '--error-ink', '--ut-gold']
function worst(pair, inks, grounds, change = {}) {
  let low = { ratio: 99 }
  for (const [name, base] of themesWith(pair)) {
    const vars = new Map([...base, ...Object.entries(change)])
    const page = colour(vars, '--bg')
    const card = colour(vars, '--set-card', page)
    for (const g of grounds) {
      const under = colour(vars, g, g.startsWith('--set-soft') ? card : page)
      for (const ink of inks) {
        const ratio = contrast(colour(vars, ink, under), under)
        if (ratio < low.ratio) low = { ratio: +ratio.toFixed(2), name, ink, ground: g }
      }
    }
  }
  return low
}
const REST = ['--set-panel', '--set-card', '--set-raised', '--set-well', '--set-soft']
const CHOSEN = ['--set-selected', '--set-soft-hi']

describe('the Signature names read in every theme', () => {
  it('covers every theme, dark and light', () => {
    const all = Object.values(signatureThemes())
    expect(all.length).toBeGreaterThan(50)
    expect(all.filter(isLight).length).toBeGreaterThan(5)
    expect(all.filter(v => !isLight(v)).length).toBeGreaterThan(20)
  })
  for (const { id: pair } of UPDOWN_PALETTES) {
    it(`${pair}: every ink reads 4.5:1 on every surface it rests on`, () => {
      const low = worst(pair, [...READING, ...COLOURED], REST)
      expect(low.ratio, JSON.stringify(low)).toBeGreaterThanOrEqual(4.5)
    })
    it(`${pair}: and still reads on a row that is chosen or under the pointer`, () => {
      const reading = worst(pair, READING, CHOSEN); const coloured = worst(pair, COLOURED.filter(i => i !== '--set-faint'), CHOSEN); const faint = worst(pair, ['--set-faint'], CHOSEN)
      expect(reading.ratio, JSON.stringify(reading)).toBeGreaterThanOrEqual(4.5)
      expect(coloured.ratio, JSON.stringify(coloured)).toBeGreaterThanOrEqual(4.2)
      expect(faint.ratio, JSON.stringify(faint)).toBeGreaterThanOrEqual(3.9)
    })
  }
  // The Breadth card's tiles (pages/charts/widgets/BreadthWidget.jsx `card`): a colour mixed into the card, with words on it.
  const tiles = (pair, cells) => {
    let low = { ratio: 99 }
    for (const [name, vars] of themesWith(pair)) {
      const card = colour(vars, '--set-card', colour(vars, '--bg'))
      for (const [tier, cell] of Object.entries(cells)) {
        const mixed = /^color-mix\(in srgb, var\((--[\w-]+)\) (\d+)%, transparent\)$/.exec(cell)
        const ground = mixed ? composite(colour(vars, mixed[1], card), Number(mixed[2]) / 100, card) : colour(vars, '--set-soft', card)
        for (const ink of ['--set-text', '--set-bright']) {
          const ratio = contrast(colour(vars, ink, ground), ground)
          if (ratio < low.ratio) low = { ratio: +ratio.toFixed(2), name, tier, ink }
        }
      }
    }
    return low
  }
  it.each(UPDOWN_PALETTES.map(p => p.id))('%s: the words on every tile of the Breadth card read', (pair) => {
    const low = tiles(pair, CARD_CELLS)
    expect(low.ratio, JSON.stringify(low)).toBeGreaterThanOrEqual(4.5)
  })
  it('control: a tile in the full colour would not', () => {
    expect(tiles(UPDOWN_DEFAULT, { g: 'color-mix(in srgb, var(--gain) 100%, transparent)', r: 'color-mix(in srgb, var(--loss) 100%, transparent)' }).ratio).toBeLessThan(4.5)
  })
  it('control: the colours the Journal used to fix for a dark card fail in a light theme, and so does the old red', () => {
    expect(worst(UPDOWN_DEFAULT, ['--set-text'], ['--set-card'], { '--set-text': '#ededed' }).ratio).toBeLessThan(1.5)
    expect(worst(UPDOWN_DEFAULT, ['--set-warn'], ['--set-card'], { '--set-warn': '#e0a84e' }).ratio).toBeLessThan(2.5)
    expect(worst(UPDOWN_DEFAULT, ['--set-bad'], ['--set-soft'], { '--set-bad': '#e8665a' }).ratio).toBeLessThan(4.5)
  })
  it('the names are on the page itself, so a window hung on <body> has them too', () => {
    expect(SIGNATURE).toMatch(/:root,\s*\.uct-sig \{/)
    expect(SIGNATURE).toMatch(/\[data-theme='light'\],\s*\[data-theme='light'\] \.uct-sig \{/)
  })
  it('a pop-up opened from a page that follows the theme gets every name the dark ones use, from the set', () => {
    const mine = block(SIGNATURE, "\n[data-menus='theme']")
    const dark = [...block(TOKENS, '\n:root').keys()].filter(n => /^--menu-/.test(n))
    expect(dark.length).toBeGreaterThan(8)
    expect(dark.filter(n => !mine.has(n)), 'a --menu-* name the Journal\'s pop-ups would still draw dark').toEqual([])
    const asked = new Set()
    const sheets = ['components/chart', 'components/chart/pane', 'components/mobile', 'pages/charts/density', 'pages/charts/widgets', 'pages/charts', 'alerts2']
      .flatMap(dir => readdirSync(join(SRC, dir)).filter(f => f.endsWith('.css')).map(f => join(dir, f)))
    for (const f of sheets) for (const m of readFileSync(join(SRC, f), 'utf8').matchAll(/var\((--pick-[a-z-]+)/g)) asked.add(m[1])
    expect(asked.size).toBeGreaterThan(8)
    expect([...asked].filter(n => !mine.has(n)), 'a --pick-* name that is read but never given').toEqual([])
    expect([...mine.keys()].filter(n => /^--pick-/.test(n) && !asked.has(n)), 'a --pick-* name nothing reads').toEqual([])
  })
})
