// ⚡ (2026-12-01, the 40 ms flip program: traces of arrow flips on production, runs 46571337267 / 46576689836) NO `[class...]`
// ATTRIBUTE SELECTOR IN THE CSS THE CHARTS PAGE LOADS. One such rule (ChartsWorkspace `[class*='colorDotN']`) made EVERY class
// change on the page schedule a second invalidation set (`changedAttribute: class`), inside React's commit: a flip toggles
// classes on the double-buffer layers and the selected row, and the keydown task spent 16-17 ms in setAttribute with the
// rule, 10-12 ms without it (same runner class). A class is matched with a class selector (`.colorDotN`: CSS modules hash
// both sides alike); a lazily loaded page's own CSS (breadth, study) is not this rail's.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const ROOTS = ['pages/charts', 'components/chart', 'components/StockChart.module.css', 'components/Layout.module.css', 'index.css']

function cssFiles(p) {
  const abs = join(SRC, p)
  let st
  try { st = statSync(abs) } catch { return [] }
  if (st.isFile()) return abs.endsWith('.css') ? [abs] : []
  return readdirSync(abs).flatMap((f) => cssFiles(join(p, f)))
}
/** The `[class` attribute selectors of a stylesheet, comments removed. */
function classAttrSelectors(css) {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...code.matchAll(/\[\s*class\s*[\]~|^$*]?=?/g)].map((m) => code.slice(Math.max(0, m.index - 60), m.index + 40).replace(/\s+/g, ' '))
}

describe('the charts page loads no [class] attribute selector', () => {
  it('NON-VACUITY: the scan finds one when there is one, not in a comment', () => {
    expect(classAttrSelectors('.a > button[class*="x"]::after { opacity: .6 }')).toHaveLength(1)
    expect(classAttrSelectors('/* hides [class*="legend" i] */ .a { }')).toHaveLength(0)
    expect(cssFiles('pages/charts').length).toBeGreaterThan(5)
  })
  it('(red first) none in the CSS of the charts page and the chart', () => {
    const found = ROOTS.flatMap(cssFiles).flatMap((f) => classAttrSelectors(readFileSync(f, 'utf8')).map((s) => `${f.slice(SRC.length + 1)}: ${s}`))
    expect(found, 'a [class...] attribute selector makes every class change on the page schedule a second invalidation').toEqual([])
  })
})
