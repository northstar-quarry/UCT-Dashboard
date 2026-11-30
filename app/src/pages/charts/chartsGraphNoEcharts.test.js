// The /charts first-open graph carries no echarts (2026-11-29, the cold first open: echarts + zrender evaluated in the
// ChartsWorkspace module graph on every board, ~8 ms of module evaluation and their chunks' bytes, for a dock tab and one
// widget type nobody's board needs at first paint). INVARIANT: the STATIC import closure of ChartsWorkspace.jsx imports
// no `echarts*` / `zrender*` package. An AST walk (only parsed specifiers are edges), with a CONTROL: the same walker
// does reach echarts from the research-kit barrel and from the NH/NL pulse widget.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { Parser } from 'acorn'
import jsx from 'acorn-jsx'

const SRC = path.resolve(__dirname, '../..')
const EXT = ['.js', '.jsx', '.mjs']
const P = Parser.extend(jsx())
const rel = (abs) => path.relative(SRC, abs).split(path.sep).join('/')
function resolve(from, spec) {
  if (!spec.startsWith('.')) return null
  const base = path.resolve(path.dirname(from), spec)
  for (const c of [base, ...EXT.map((e) => base + e), ...EXT.map((e) => path.join(base, `index${e}`))]) if (fs.existsSync(c) && fs.statSync(c).isFile()) return c
  return null
}
const staticsOf = (file) => {
  if (!EXT.includes(path.extname(file))) return []
  const ast = P.parse(fs.readFileSync(file, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' })
  return ast.body.filter((n) => (n.type === 'ImportDeclaration' || n.type === 'ExportNamedDeclaration' || n.type === 'ExportAllDeclaration') && n.source).map((n) => n.source.value)
}
function echartsFrom(startRel) {
  const start = path.join(SRC, startRel)
  const parent = new Map([[start, null]])
  const q = [start]
  const hits = []
  while (q.length) {
    const f = q.shift()
    for (const s of staticsOf(f)) {
      if (/^(echarts|zrender)/.test(s)) { const ch = []; for (let x = f; x; x = parent.get(x)) ch.unshift(rel(x)); hits.push(`${s} <- ${ch.join(' -> ')}`); continue }
      const t = resolve(f, s)
      if (t && !parent.has(t)) { parent.set(t, f); q.push(t) }
    }
  }
  return { hits, size: parent.size }
}

describe('the /charts first-open graph carries no echarts', () => {
  it('ChartsWorkspace.jsx static closure: no echarts / zrender import', () => {
    const { hits, size } = echartsFrom('pages/charts/ChartsWorkspace.jsx')
    expect(size).toBeGreaterThan(500)   // NON-VACUITY: the walk reached the board
    expect(hits).toEqual([])
  })
  it('CONTROL: the walker sees echarts where it is', () => {
    expect(echartsFrom('components/research-kit/index.js').hits.length).toBeGreaterThan(0)
    expect(echartsFrom('pages/charts/widgets/NhnlPulseWidget.jsx').hits.length).toBeGreaterThan(0)
  })
})
