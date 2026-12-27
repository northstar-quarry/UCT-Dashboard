// Breadth's first paint carries no chart engine, no ECharts and no Chart.js (2026-12-27, phone speed).
//
// Measured on a production build (Vite manifest, gzip -9 per chunk): the static import closure of the Breadth route
// was 1,573,865 B compressed. 735 KB of it was the chart engine (native indicator registry, the Pine runtime and
// interpreter), reached through ONE import: today/todayLook.js took `appLook` (three theme colours) from
// drill/drillTheme.js, which imports components/chart/chartDefaults.js, which imports the engine. Another ~460 KB was
// ECharts and Chart.js, reached because Breadth.jsx imported the Charts and Positioning tabs statically, although a
// phone lands on Today and needs neither. Now `appLook` lives in drill/appLook.js and those two tabs are lazy.
//
// This walks the STATIC import graph from the source files (acorn), the same graph Rollup splits on. A literal
// `import()` is a separate chunk and is not followed. A module named below reached again by a static import puts the
// bytes back on every Breadth open, phone and desktop, and fails here by name with the path that reaches it.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Parser } from 'acorn'
import jsx from 'acorn-jsx'

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const rel = (abs) => path.relative(SRC, abs).split(path.sep).join('/')
const parse = (src) => Parser.extend(jsx()).parse(src, { ecmaVersion: 'latest', sourceType: 'module' })
const EXTS = ['', '.js', '.jsx', '.mjs', '/index.js', '/index.jsx']

function resolveSpec(fromAbs, spec) {
  if (!spec.startsWith('.')) return { pkg: spec.split('/')[0].startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0] }
  const base = path.resolve(path.dirname(fromAbs), spec.split('?')[0])
  for (const e of EXTS) {
    const p = base + e
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return { file: p }
  }
  return { missing: base }
}

/** Static imports and re-exports of one module (not `import()`). */
function staticSpecs(abs) {
  if (!/\.(js|jsx|mjs)$/.test(abs)) return []
  const out = []
  for (const n of parse(fs.readFileSync(abs, 'utf8')).body) {
    if ((n.type === 'ImportDeclaration' || n.type === 'ExportAllDeclaration' || n.type === 'ExportNamedDeclaration')
        && n.source && typeof n.source.value === 'string') out.push(n.source.value)
  }
  return out
}

/** Map of every reached module (file path relative to src, or a package name) to the chain that first reached it. */
function closure(rootRel) {
  const root = path.join(SRC, ...rootRel.split('/'))
  const seen = new Map([[rootRel, [rootRel]]])
  const stack = [root]
  while (stack.length) {
    const abs = stack.pop()
    const chain = seen.get(rel(abs))
    for (const spec of staticSpecs(abs)) {
      const r = resolveSpec(abs, spec)
      const key = r.file ? rel(r.file) : (r.pkg || `missing:${spec}`)
      if (seen.has(key)) continue
      seen.set(key, [...chain, key])
      if (r.file) stack.push(r.file)
    }
  }
  return seen
}

const HEAVY = [
  'components/chart/chartDefaults.js',          // pulls the chart engine below
  'components/chart/engine/nativeRegistry.js',  // the native indicator registry (and the Pine runtime behind it)
  'pages/BreadthCharts.jsx',                     // the Charts tab: lazy
  'pages/positioning/PositioningTab.jsx',        // the Positioning tab: lazy
  'pages/CotData.jsx',
  'echarts', 'echarts-for-react', 'chart.js', 'react-chartjs-2',
]

describe("Breadth's first paint carries no chart engine, ECharts or Chart.js", () => {
  const reached = closure('pages/Breadth.jsx')
  for (const heavy of HEAVY) {
    it(`Breadth.jsx does not statically reach ${heavy}`, () => {
      expect(reached.has(heavy), `reached by: ${(reached.get(heavy) || []).join(' -> ')}`).toBe(false)
    })
  }

  // Controls: the walk is able to see each of those (it is not passing by reaching nothing).
  it('control: the walk reaches a real, deep dependency of Breadth.jsx', () => {
    expect(reached.has('pages/breadth/today/TodayTab.jsx')).toBe(true)
    expect(reached.has('pages/breadth/drill/appLook.js')).toBe(true)
    expect(reached.has('components/chart/chartThemes.js')).toBe(true)
    expect(reached.size).toBeGreaterThan(50)
  })
  it('control: the drill window (lazy) still reaches chartDefaults and the engine', () => {
    const drill = closure('pages/breadth/drill/drillTheme.js')
    expect(drill.has('components/chart/chartDefaults.js')).toBe(true)
    expect(drill.has('components/chart/engine/nativeRegistry.js')).toBe(true)
  })
  it('control: the Charts and Positioning tabs still reach ECharts and Chart.js', () => {
    expect(closure('pages/BreadthCharts.jsx').has('echarts-for-react')).toBe(true)
    expect(closure('pages/positioning/PositioningTab.jsx').has('chart.js')).toBe(true)
  })
  it('the two lazy tabs and the drill window keep their head start once the rows are in', () => {
    const src = fs.readFileSync(path.join(SRC, 'pages', 'Breadth.jsx'), 'utf8')
    expect(/import\(\s*'\.\/BreadthCharts'\s*\)/.test(src)).toBe(true)
    expect(/import\(\s*'\.\/positioning\/PositioningTab'\s*\)/.test(src)).toBe(true)
    expect(/useIdleWhen\(\s*sheetIn\s*,\s*preloadOtherTabs\s*\)/.test(src)).toBe(true)
  })
})
