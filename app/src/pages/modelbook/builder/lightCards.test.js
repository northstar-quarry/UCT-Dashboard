// The Model Book's cards and the playbook builder on a light page. Until 2026-12-31 a card there kept its dark panel under the light theme's dark
// ink (the hub's own band and every card under the pointer), the builder's six section colours read 1.3 to 2.8:1, and "Create" was white on gold.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { allThemes, declarations, parseColor, parseRules, resolveVars } from '../../terminal/a11y/__tests__/terminalContrast'
import { composite, contrast } from '../../../styles/__tests__/contrastMath'

const sheet = (file) => parseRules(readFileSync(join(process.cwd(), 'src/pages', file), 'utf8'))
const BUILDER = sheet('modelbook/builder/BuilderView.module.css')
const HUB = sheet('ModelBook.module.css')
const LIGHT = ":global([data-theme='light'])"
const lights = Object.entries(allThemes()).filter(([, vars]) => /^#[c-f]/i.test(resolveVars('var(--bg)', vars)))

/** What the last rule for exactly this selector says; on a light page its light rule comes first. */
const says = (rules, selector, prop) => [`${LIGHT} ${selector}`, selector]
  .map((want) => rules.filter((r) => r.selector.split(',').some((s) => s.trim() === want)).map((r) => declarations(r.body).get(prop)).filter(Boolean).at(-1))
  .find(Boolean)
const paint = (value, vars, under) => { const c = parseColor(resolveVars(value, vars)); return c.alpha >= 1 ? c.rgb.map(Math.round) : composite(c.rgb, c.alpha, under) }
/** The theme's own variables with an accent's three on top, as its class sets them. */
const accented = (vars, name) => {
  const own = new Map(vars)
  for (const prop of ['--acc', '--accbg']) own.set(prop === '--accbg' ? '--accBg' : prop, says(BUILDER, name, prop))
  return own
}

describe('the builder\'s section cards', () => {
  it('CONTROL: the light themes are found', () => expect(lights.length).toBeGreaterThan(3))

  it.each(['.accGold', '.accGreen', '.accBlue', '.accRed', '.accPurple', '.accTeal'])('%s reads 4.5:1 or more on its card, at rest and under the pointer', (name) => {
    const low = []
    for (const [theme, base] of lights) {
      const vars = accented(base, name)
      const page = paint('var(--bg)', vars, [255, 255, 255])
      for (const [state, selector] of [['at rest', '.secCard'], ['under the pointer', '.secCard:not(.secCardGhost):hover']]) {
        const card = paint(says(BUILDER, selector, 'background'), vars, page)
        for (const ink of ['var(--acc)', 'var(--text)']) {
          const r = contrast(paint(ink, vars, card), card)
          if (r < 4.5) low.push(`${theme}, ${state}, ${ink}: ${r.toFixed(2)}`)
        }
      }
    }
    expect(low).toEqual([])
  })

  it('an entry\'s card and a suggestion under the pointer are light too', () => {
    for (const [theme, vars] of lights) {
      const page = paint('var(--bg)', vars, [255, 255, 255])
      for (const selector of ['.entryCard', '.secCardGhost:hover']) {
        const card = paint(says(BUILDER, selector, 'background'), vars, page)
        expect(contrast(paint('var(--text)', vars, card), card), `${theme} ${selector}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('"Create" is dark on gold in every theme, and "Delete" can be read on a light page', () => {
    const ink = says(BUILDER, '.primaryBtn', 'color')
    for (const gold of ['#f0d479', '#dcbb5e']) expect(contrast(paint(ink, new Map(), []), paint(gold, new Map(), []))).toBeGreaterThan(7)
    expect(says(BUILDER, '.primaryBtn', 'background')).toContain('#f0d479')
    for (const [theme, vars] of lights) {
      const page = paint('var(--bg)', vars, [255, 255, 255])
      expect(contrast(paint(says(BUILDER, '.dangerBtn', 'color'), vars, page), page), theme).toBeGreaterThanOrEqual(4.5)
    }
  })
})

describe('the Model Book\'s own cards', () => {
  it.each(['.hubCard', '.hubCardLive:hover', '.hubCardSoon:hover', '.hubCardYours', '.hubCardYours:hover'])('%s is a light card on a light page', (selector) => {
    for (const [theme, vars] of lights) {
      const card = paint(says(HUB, selector, 'background'), vars, paint('var(--bg)', vars, [255, 255, 255]))
      for (const ink of ['var(--text)', 'var(--accent)']) expect(contrast(paint(ink, vars, card), card), `${theme} ${ink}`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('the cover\'s drawing fades into a light page at its edges, not into black', () => {
    expect(says(HUB, '.hubEdge', 'stop-color')).toBe('var(--bg)')
    const drawn = readFileSync(join(process.cwd(), 'src/pages/ModelBook.jsx'), 'utf8').match(/<radialGradient id="mbVig"[^]*?<\/radialGradient>/)[0].match(/<stop [^>]*>/g)
    expect(drawn).toHaveLength(2)
    for (const stop of drawn) expect(stop).toContain('className={styles.hubEdge}')
  })
})
