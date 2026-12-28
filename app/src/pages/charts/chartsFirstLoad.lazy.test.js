// What the Charts page does NOT load before its first chart (2026-12-28, the page's first-load budget:
// docs/test-data/phone-perf-budgets.json `/charts`). Each file here opens on a press, so it comes after the board: the STATIC import
// closure of ChartsWorkspace.jsx must not reach it, and one dynamic import must. An AST walk, as chartsGraphNoEcharts.test.js.
// ...and what it needs one small part of comes as that part alone (`NEVER`).
// Mutation proof: a plain `import` of the window in ChartsWorkspace.jsx, or of versionSummary in the card -> both cases red; the widget's parser from
// flowCompute.js again -> the first red.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { Parser } from 'acorn'
import jsx from 'acorn-jsx'

const SRC = path.resolve(__dirname, '../..')
const EXT = ['.js', '.jsx', '.mjs']
const P = Parser.extend(jsx())
const PAGE = 'pages/charts/ChartsWorkspace.jsx'
/** file -> the module that loads it, and as what */
const LATER = {
  'pages/charts/density/WidgetSettingsWindow.jsx': [PAGE, './density/WidgetSettingsWindow'],   // Widget settings, and a widget's own gear
  'pages/charts/density/BoardPage.jsx': [PAGE, './density/WidgetSettingsWindow'],              // ...its Board page
  'components/chart/builder/authoring/versionSummary.js': ['components/chart/IndicatorVersionHistory.jsx', './builder/authoring/versionSummary'],   // an indicator's version history
  'components/chart/builder/authoring/versionDiff.js': ['components/chart/IndicatorVersionHistory.jsx', './builder/authoring/versionSummary'],
}
/** never loaded by this page: the Options Flow widget reads its file with optionsFlow/parseCsv.js alone */
const NEVER = ['pages/optionsFlow/flowCompute.js']
const abs = (rel) => path.join(SRC, rel)
const treeOf = (file) => P.parse(fs.readFileSync(file, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' })
function resolve(from, spec) {
  if (!spec.startsWith('.')) return null
  const base = path.resolve(path.dirname(from), spec)
  return [base, ...EXT.map((e) => base + e), ...EXT.map((e) => path.join(base, `index${e}`))].find((c) => fs.existsSync(c) && fs.statSync(c).isFile()) || null
}
const staticsOf = (file) => (EXT.includes(path.extname(file)) ? treeOf(file).body.filter((n) => /^(Import|ExportNamed|ExportAll)Declaration$/.test(n.type) && n.source).map((n) => n.source.value) : [])
function closure(start) {
  const from = new Map([[start, null]]), q = [start]
  while (q.length) {
    const f = q.shift()
    for (const s of staticsOf(f)) { const t = resolve(f, s); if (t && !from.has(t)) { from.set(t, f); q.push(t) } }
  }
  return from
}
const wayTo = (from, f) => { const way = []; for (let x = f; x; x = from.get(x)) way.unshift(path.relative(SRC, x).split(path.sep).join('/')); return way.join(' -> ') }

describe("the Charts page's first load", () => {
  it('has none of what opens on a press', () => {
    const page = closure(abs(PAGE))
    expect(page.size, 'NON-VACUITY: the walk reached the board').toBeGreaterThan(500)
    expect(page.has(abs('pages/charts/density/WidgetSettingsSection.jsx')), 'NON-VACUITY: and the folder these are in').toBe(true)
    expect(page.has(abs('pages/optionsFlow/parseCsv.js')), 'NON-VACUITY: the widget reads its file').toBe(true)
    expect([...Object.keys(LATER), ...NEVER].filter((f) => page.has(abs(f))).map((f) => wayTo(page, abs(f)))).toEqual([])
  })
  it('and each still opens: the file that needs it loads it', () => {
    for (const [file, [by, spec]] of Object.entries(LATER)) {
      expect(fs.readFileSync(abs(by), 'utf8'), file).toMatch(new RegExp(`import\\('${spec.replace(/[./]/g, '\\$&')}'\\)`))
      expect(closure(resolve(abs(by), spec)).has(abs(file)), file).toBe(true)
    }
  })
})
