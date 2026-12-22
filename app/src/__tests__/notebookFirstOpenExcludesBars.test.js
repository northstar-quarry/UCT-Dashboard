// @vitest-environment node
// app/src/__tests__/notebookFirstOpenExcludesBars.test.js
//
// ─── THE RAIL: THE NOTEBOOK'S FIRST OPEN DOES NOT CARRY THE TICKER POPUP OR THE BARS STACK ───
//
// Until 2026-12-22 one edge, NoteVideoRails -> TickerPopup, put the popup and the whole bars stack (prefetchBars,
// barsWarm, barsIDB, marketSession, ...) in what every Notebook first open downloads. The byte budget cannot see such
// an edge come back while there is headroom; this rail does, by name and with the whole chain.
//
// The roots are READ from docs/notebook/perf-budgets.json (the ones the budget prices) plus the entry main.jsx, and
// only STATIC edges are followed, parsed and never grepped (entryExcludesChartEngine.test.js, the same idea).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'
import { Parser } from 'acorn'
import jsx from 'acorn-jsx'

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const P = Parser.extend(jsx())
const CODE = /\.(js|jsx|mjs)$/
const rel = (abs) => path.relative(SRC, abs).split(path.sep).join('/')
const at = (p) => path.join(SRC, ...p.split('/'))

function resolve(from, spec) {
  if (!spec.startsWith('.')) return null   // a package
  const base = path.resolve(path.dirname(from), spec.split('?')[0])
  return ['', '.js', '.jsx', '.mjs', '.json', '/index.js', '/index.jsx'].map((e) => base + e)
    .find((c) => fs.existsSync(c) && fs.statSync(c).isFile()) ?? null
}
function staticImports(file) {
  if (!CODE.test(file)) return []
  // a file that does not parse throws: skipping it would read as clean
  return P.parse(fs.readFileSync(file, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' }).body
    .filter((n) => n.source).map((n) => n.source.value)
}
/** Map<file, importer|null> over static edges from `roots`. */
function closure(roots) {
  const parent = new Map(roots.map((r) => [r, null]))
  for (const f of parent.keys()) {   // a Map iterates over what is added while it is walked
    for (const spec of staticImports(f)) {
      const t = resolve(f, spec)
      if (t && !parent.has(t)) parent.set(t, f)
    }
  }
  return parent
}
function chain(parent, target) {
  const out = []
  for (let f = target; f; f = parent.get(f)) out.unshift(rel(f))
  return out.join(' -> ')
}

const OFF_FIRST_OPEN = [
  'components/TickerPopup.jsx',
  'utils/prefetchBars.js',
  'utils/barsWarm.js',
  'utils/barsIDB.js',
  'utils/barsMemCache.js',
  'utils/marketSession.js',
  'lib/todayPackClient.js',
]

describe('the Notebook first open excludes the ticker popup and the bars stack', () => {
  const budget = JSON.parse(fs.readFileSync(path.resolve(SRC, '../../docs/notebook/perf-budgets.json'), 'utf8'))
  const roots = ['main.jsx', ...budget.bytes.notebook_first_open.roots.map((r) => r.replace(/^src\//, ''))].map(at)
  const first = closure(roots)

  it('CONTROL: the walk reaches the editor and its video rail, and sees the bars stack behind the popup', () => {
    for (const m of ['components/Layout.jsx', 'pages/journal-2-0/components/notebook/NoteEditorPage.jsx',
      'pages/journal-2-0/components/notebook/NoteVideoRails.jsx',
      'pages/journal-2-0/components/notebook/TickerPopupDoor.jsx']) expect(first.has(at(m)), m).toBe(true)
    const popup = closure([at('components/TickerPopup.jsx')])
    for (const m of OFF_FIRST_OPEN) expect(popup.has(at(m)), m).toBe(true)
  })

  it.each(OFF_FIRST_OPEN)('%s is not on it', (m) => {
    expect(first.has(at(m)) ? chain(first, at(m)) : null).toBeNull()
  })
})
