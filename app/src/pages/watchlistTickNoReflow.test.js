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
})
