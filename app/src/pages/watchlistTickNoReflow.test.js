// (2026-11-29, zero shifts) a watchlist tick never changes a value's width: the bold pulse (`.tickFlash`) must not change
// any property that lays text out (font weight, size, family, letter spacing, padding, border), and the numeric cells keep
// tabular figures. A stylesheet rail: jsdom lays nothing out.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const css = readFileSync(join(process.cwd(), 'src/pages/Watchlists.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const rulesFor = (sel) => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1].split(',').some((s) => s.trim() === sel)).map((m) => m[2])

describe('a watchlist tick lays out at the resting width', () => {
  it('.tickFlash changes no layout property', () => {
    const body = rulesFor('.tickFlash').join(';')
    expect(body).not.toBe('')
    expect(body).not.toMatch(/font(-weight|-size|-family|-stretch)?\s*:|letter-spacing|padding|border|margin|width/)
  })
  it('the price, volume and change cells use tabular figures', () => {
    expect(rulesFor('.priceCell').join(';') + rulesFor('.changeCell').join(';')).toMatch(/font-variant-numeric:\s*tabular-nums/)
  })
  // (2026-11-30, zero shifts) the value's box is FIXED for every realistic value: tabular digits and a minimum width in ch
  // covering the longest the cells show (the formats below are Watchlists.jsx's: price toFixed(2), signed % / change
  // toFixed(2)); under tabular-nums every digit is 1ch and the signs, point and % are narrower, so a value of at most
  // 7 (the min-width) characters lays out inside the minimum box: its box never changes, so no neighbour moves
  it('.tickInner holds a fixed box for every realistic price / percent, a sign flip and 9.99 -> 10.00 included', () => {
    const body = rulesFor('.tickInner').join(';')
    expect(body).toMatch(/font-variant-numeric:\s*tabular-nums/)
    expect(body).toMatch(/text-align:\s*center/)
    const ch = Number(/min-width:\s*(\d+(?:\.\d+)?)ch/.exec(body)?.[1])
    expect(ch, 'a minimum width in ch').toBeGreaterThan(0)
    const price = (v) => v.toFixed(2)
    const pct = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`
    // realistic: prices to 9999.99, day changes to +-99.99% (a larger value widens the box as before: rare)
    const cases = [price(9.99), price(10), price(99.99), price(100), price(999.99), price(1000), price(9999.99),
      pct(9.99), pct(10), pct(-9.99), pct(-10), pct(0.01), pct(-0.01), pct(99.99), pct(-99.99)]
    for (const t of cases) expect(t.length, `"${t}" fits the fixed box`).toBeLessThanOrEqual(ch)
  })
})
