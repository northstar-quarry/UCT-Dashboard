// (2026-12-29) What opens from the chart's bar is painted above the chart's own labels.
// The bar is a stacking level of its own, so its alert form and menus are painted at the BAR's level. The range buttons
// and pane labels sat one level higher and covered the open alert form on a short chart (seen in a real browser).
// A stylesheet cannot be exercised in jsdom, so the two sheets are read and their levels compared: the numbers are
// read from the rules, never restated here.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

// read from disk: a `.module.css` imported under vitest is the class-name proxy, not the sheet
const sheet = (rel) => fs.readFileSync(path.join(process.cwd(), 'src/components', rel), 'utf8')
const TOOLBAR_CSS = sheet('chart/ChartToolbar.module.css')
const CHART_CSS = sheet('StockChart.module.css')

const bare = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '')
/** The z-index of the first rule whose selector list is exactly `selector`. */
function levelOf(css, selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s*,\s*/g, '\\s*,\\s*')
  const m = new RegExp(`(?:^|\\})\\s*${esc}\\s*\\{([^}]*)\\}`, 'm').exec(bare(css))
  if (!m) return null
  const z = /z-index:\s*(\d+)/.exec(m[1])
  return z ? Number(z[1]) : null
}

describe('the chart bar with something open', () => {
  const OPEN = ".toolbar:has([role='dialog'], [role='menu'], [role='listbox'])"
  const resting = levelOf(TOOLBAR_CSS, '.toolbar')
  const open = levelOf(TOOLBAR_CSS, OPEN)
  const labels = {
    'the range buttons': levelOf(CHART_CSS, '.rangeBar'),
    'the pane labels': levelOf(CHART_CSS, '.volLegend, .paneLegend'),
    'the scroll-to-present button': levelOf(CHART_CSS, '.toPresentBtn'),
  }

  it('every level was read off its rule (a level that could not be read proves nothing)', () => {
    expect(resting).toBe(5)
    expect(open).not.toBeNull()
    for (const [what, z] of Object.entries(labels)) expect(z, what).toBeGreaterThan(0)
  })

  it('\u26d4 the labels sit above the RESTING bar, which is why an open form needs its own level', () => {
    for (const [what, z] of Object.entries(labels)) expect(z, what).toBeGreaterThan(resting)
  })

  it('\u2b50 with a form or a menu open the bar is above every one of them', () => {
    for (const [what, z] of Object.entries(labels)) expect(open, what).toBeGreaterThan(z)
  })

  it('the resting bar keeps its level (the rule is only for a bar with something open)', () => {
    expect(bare(TOOLBAR_CSS).split('.toolbar:has(').length - 1).toBe(1)
    expect(open).toBeGreaterThan(resting)
  })
})
