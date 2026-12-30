// @vitest-environment node
// Tier 3b fix round 2 (R1-A): the Today home reserves height on its SKELETONS only, at a card's TYPICAL filled
// height; a filled card takes its own height. Why that is enough: a skeleton and the card that replaces it are
// different components under one key, so React REPLACES the node -- and the Layout Instability API scores only nodes
// that existed in the previous frame and moved. The cards cannot shift; what is left is what sits below the grid
// (the footer, and the first-run slot, which holds its own height while it loads). Fix round 1 reserved each card's
// CAPPED height on the filled card too, which left large blank areas (against S17: never reserve blank space).
// jsdom lays nothing out, so this rail reads the CSS. The browser figure is the clsDebug rig's (lib/clsDebug.js).
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { CARD_ORDER, SKELETON_ORDER } from './TodayHome'

const CSS = fs.readFileSync(path.join(path.resolve(__dirname), 'TodayHome.module.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
const RULES = [...CSS.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }))
const px = (name) => {
  const m = CSS.match(new RegExp(`${name}:\\s*(\\d+)px`))
  if (!m) throw new Error(`${name} not declared`)
  return Number(m[1])
}
const SHARED = fs.readFileSync(path.join(path.resolve(__dirname), 'page.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
/** The rules of `text` whose selector names `cls`. */
const naming = (text, cls) => [...text.matchAll(/([^{}]+)\{([^}]*)\}/g)]
  .filter((m) => new RegExp(`\\.${cls}(?![\\w-])`).test(m[1])).map((m) => m[2]).join(';')

describe('the Today home reserves height on its skeletons only (R1-A)', () => {
  it('a FILLED card has no reserve: neither the shared card nor the columns it stands in set a height', () => {
    expect(naming(SHARED, 'card')).toMatch(/background/)                    // non-vacuity: this is the card's look
    expect(naming(SHARED, 'card')).not.toMatch(/(^|[^-])height/)
    expect(naming(SHARED, 'card')).not.toMatch(/min-height/)
    expect(naming(CSS, 'columns')).toMatch(/align-items:\s*start/)          // a short card is not stretched to its neighbour
    expect(naming(CSS, 'columns')).not.toMatch(/height/)
  })

  // Simplify pass 2, fix round 1: B2 hides empty cards, so the answer's card count is unknown before it lands. ONE
  // skeleton is drawn (the plan card's), and nothing below the grid until the answer (TodayHome.test.jsx rails that).
  it('the one skeleton is the plan card, reserved at its typical filled height (220 px); nothing else on the page reserves a card', () => {
    expect([...SKELETON_ORDER]).toEqual(['plan'])
    const reserved = RULES.filter((r) => /min-height:\s*var\(--today-/.test(r.body))
    expect(reserved.map((r) => r.sel)).toEqual(['.skeleton'])
    expect(px(reserved[0].body.match(/min-height:\s*var\((--[\w-]+)\)/)[1])).toBe(220)
  })

  it('every session order holds the plan card the skeleton stands for', () => {
    for (const order of Object.values(CARD_ORDER)) expect(order).toContain('plan')
  })
})
