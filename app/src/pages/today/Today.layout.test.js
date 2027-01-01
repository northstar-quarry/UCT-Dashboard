import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'Today.module.css'), 'utf8')
const block = (q) => {
  const i = css.indexOf(q)
  if (i < 0) return ''
  let depth = 0
  for (let j = css.indexOf('{', i); j < css.length; j++) {
    if (css[j] === '{') depth++
    else if (css[j] === '}' && --depth === 0) return css.slice(i, j + 1)
  }
  return ''
}

describe('Today layout rails (mobile-webkit-audit findings, 2026-12-20)', () => {
  test('catalysts spans the whole row from 641 px (its own header row wrapped at half width)', () => {
    expect(block('@media (min-width: 641px)')).toMatch(/data-today-widget='catalysts'\]\s*\{\s*grid-column:\s*1\s*\/\s*-1/)
  })
  test('on touch, with the hub on screen, the page ends with room to scroll the last card clear of it', () => {
    expect(block('@media (max-width: 1024px)')).toMatch(/html\[data-hub-engaged\]\)\s*\.page\s*\{\s*padding-bottom:\s*calc\(32px \+ 152px\)/)
  })
  // iPad app, 2027-01-01: a short card (the Wire) left a black hole under itself beside a tall one (My alerts).
  test('on touch, two abreast, both cards of a row end on one line; the desktop column keeps its own heights', () => {
    expect(block('@media (max-width: 1024px)')).toMatch(/\.grid\s*\{\s*align-items:\s*stretch;?\s*\}/)
    expect(block('@media (min-width: 641px)')).toMatch(/\.grid\s*\{[^}]*align-items:\s*start;?\s*\}/)
  })
})
