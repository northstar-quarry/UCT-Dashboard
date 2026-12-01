// ⚡ (2026-12-01, RUM #3600: members' long frames are render-phase, no script time) NOTHING OVER A CHART CANVAS CARRIES A
// BACKDROP FILTER. A backdrop-filter re-blurs the region under it every time the canvas beneath repaints (each live tick,
// each flip), on every chart on the board. The chart's own stylesheets and its pane / legend chrome are scanned.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

const SRC = path.resolve(globalThis.process.cwd(), 'src')
const files = [
  'components/StockChart.module.css',
  ...readdirSync(path.join(SRC, 'components/chart/pane')).filter((f) => f.endsWith('.css')).map((f) => `components/chart/pane/${f}`),
  ...readdirSync(path.join(SRC, 'components/chart/legend')).filter((f) => f.endsWith('.css')).map((f) => `components/chart/legend/${f}`),
]
const declarations = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '').match(/(^|[;{\s])(-webkit-)?backdrop-filter[ \t]*:[ \t]*(?!none\b)[^\s;}][^;}]*/g) || []

describe('no backdrop filter over a chart canvas', () => {
  it('the scan reads real stylesheets and would see one (control)', () => {
    expect(files.length).toBeGreaterThan(2)
    expect(declarations('.x { color: red; backdrop-filter: blur(2px); }')).toHaveLength(1)
    expect(declarations('/* backdrop-filter: blur(2px) */ .x { backdrop-filter: none; }')).toHaveLength(0)
  })
  for (const f of files) {
    it(f, () => { expect(declarations(readFileSync(path.join(SRC, f), 'utf8'))).toEqual([]) })
  }
})
