// app/src/__tests__/entryExcludesChartEngine.test.js
//
// ─── 🔴 THE RAIL: THE ENTRY CHUNK DOES NOT CARRY THE PINE CHART ENGINE ───────
//
// Every route downloads the entry chunk before it can paint. Until this rail the
// entry statically reached the whole chart engine (`components/chart/engine/**`:
// the Pine interpreter, parser, pcf, closedTable.json, nativeRegistry, defSchema,
// the pool, …, ~1.2 MB rendered) through ONE measured chain:
//
//   main.jsx → App → Layout → MobileNav → MoversSidebar → TickerPopup
//     → TickerActions → widgetEmbedCore → ownChartSettings → chartDefaults
//     → nativeRegistry → ast/*
//
// The cut is TickerActions' send-to-note door, which now loads widgetEmbedCore /
// sendToJournal on demand through `components/journalCaptureLoader.js`. This
// rail keeps it cut: it walks the STATIC import graph from the module that
// `index.html` loads and fails, BY NAME and with the whole chain, on the next
// static edge that reaches the engine from anything on every route.
//
// ⛔ AN AST, NEVER A GREP (see screener/reachable.test.js for the history): only
// a parsed module specifier is an edge. And ONLY STATIC edges are followed —
// `import x from`, `export … from`, `export * from`. A dynamic `import()` (and so
// every `lazy(() => import(…))` route) is a separate chunk Rollup loads on demand,
// which is exactly what is allowed to hold the engine.
//
// ⭐ THE CONTROLS PROVE THE WALK CAN SEE AN EAGER EDGE: from `widgetEmbedCore`
// (still static all the way down) the same walker MUST reach the engine, and from
// the lazy loader it must NOT, although that loader's dynamic targets do. A walker
// that resolved nothing would pass the main assertion and fail the first control.

import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, it, expect } from 'vitest'
import { Parser } from 'acorn'
import jsx from 'acorn-jsx'

const APP = (() => {
  let dir = process.cwd()
  for (let i = 0; i < 8; i += 1) {
    if (fs.existsSync(path.join(dir, 'index.html')) && fs.existsSync(path.join(dir, 'src'))) return dir
    if (fs.existsSync(path.join(dir, 'app', 'index.html'))) return path.join(dir, 'app')
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  throw new Error(`entryExcludesChartEngine: could not find app/ from ${process.cwd()}`)
})()
const SRC = path.join(APP, 'src')

/** What must never be on the entry's static closure. */
const FORBIDDEN_PREFIX = 'components/chart/engine/'

/** One file of that folder is no part of the engine: what tells a coin by its letters alone. It lives there because the
 *  engine's worker reads it, `lib/pairShape.js` hands it to the rest of the page, and since 2027-01-01 the price line of the
 *  ticker popup asks it too (`lib/quoteSession.js`). It brings nothing along as long as it imports nothing: pinned below. */
const NOT_THE_ENGINE = 'components/chart/engine/coinSymbol.js'

const CODE_EXT = ['.js', '.jsx', '.mjs']
const rel = (abs) => path.relative(SRC, abs).split(path.sep).join('/')
const P = Parser.extend(jsx())

function resolve(fromFile, specRaw) {
  const spec = String(specRaw).split('?')[0]
  let base
  if (spec.startsWith('.')) base = path.resolve(path.dirname(fromFile), spec)
  else if (spec.startsWith('/src/')) base = path.join(APP, spec.slice(1))
  else return null // a package: node_modules is not this rail's question
  const candidates = [base, ...CODE_EXT.map((e) => base + e), base + '.json',
    ...CODE_EXT.map((e) => path.join(base, `index${e}`))]
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c
  }
  return null
}

/** Static and dynamic specifiers of one module, parsed — never grepped. */
function importsOf(file) {
  if (!CODE_EXT.includes(path.extname(file))) return { statics: [], dynamics: [] }
  const src = fs.readFileSync(file, 'utf8')
  // ⛔ A file that does not parse FAILS the rail: skipping it would silently drop
  // every edge it carries and read as "clean".
  const ast = P.parse(src, { ecmaVersion: 'latest', sourceType: 'module' })
  const statics = []
  const dynamics = []
  for (const n of ast.body) {
    if ((n.type === 'ImportDeclaration' || n.type === 'ExportNamedDeclaration'
      || n.type === 'ExportAllDeclaration') && n.source) statics.push(n.source.value)
  }
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.type === 'ImportExpression' && node.source && node.source.type === 'Literal') {
      dynamics.push(node.source.value)
    }
    for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v)
  }
  walk(ast)
  return { statics, dynamics }
}

/** BFS over STATIC edges only. Returns Map<file, parentFile|null>. */
function staticClosure(startAbs) {
  const parent = new Map([[startAbs, null]])
  const queue = [startAbs]
  while (queue.length) {
    const f = queue.shift()
    for (const spec of importsOf(f).statics) {
      const t = resolve(f, spec)
      if (t && !parent.has(t)) { parent.set(t, f); queue.push(t) }
    }
  }
  return parent
}

function chainTo(parent, target) {
  const chain = []
  for (let f = target; f; f = parent.get(f)) chain.unshift(rel(f))
  return chain.join('\n    → ')
}

function engineHits(parent) {
  return [...parent.keys()].filter((f) => rel(f).startsWith(FORBIDDEN_PREFIX) && rel(f) !== NOT_THE_ENGINE)
}

/** The entry is READ OFF index.html (the module script Vite bundles), not typed. */
function entryModule() {
  const html = fs.readFileSync(path.join(APP, 'index.html'), 'utf8')
  const m = html.match(/<script\s+type="module"\s+src="([^"]+)"/)
  if (!m) throw new Error('index.html has no <script type="module" src=…>')
  const abs = resolve(path.join(APP, 'index.html'), m[1].startsWith('/') ? m[1] : `./${m[1]}`)
  if (!abs) throw new Error(`index.html module script ${m[1]} does not resolve`)
  return abs
}

const at = (p) => path.join(SRC, ...p.split('/'))

describe('⛔ the entry chunk does not statically reach the chart engine', () => {
  const entry = entryModule()
  const closure = staticClosure(entry)

  it('⭐ NON-VACUITY: the walk from index.html reaches the always-mounted shell', () => {
    expect(rel(entry)).toBe('main.jsx')
    expect(closure.size).toBeGreaterThan(100)
    // The always-mounted shell — the rail is about modules that are really there, not ones that fell off the graph.
    // (2026-11-29, #3180) TickerActions (the door that USED to carry the engine) and journalCaptureLoader left the entry
    // with the ticker popup: MobileNav's movers sheet and the compare doors are lazy now, so the shell modules that
    // opened them stand in for them here.
    for (const m of ['App.jsx', 'components/Layout.jsx', 'components/MobileNav.jsx',
      'components/mobile/TickerHubDoor.jsx']) {
      expect(closure.has(at(m)), `${m} is not on the entry's static closure`).toBe(true)
    }
  })

  it('⛔ the ticker hub is not on it: TickerHubDoor loads the sheet once the page is idle, or on the press (2026-12-26)', () => {
    for (const m of ['components/mobile/TickerHubSheet.jsx', 'components/TickerActions.jsx']) {
      expect(closure.has(at(m)), `${m} is on every page's first load again (the Notebook's byte budget)`).toBe(false)
    }
  })

  it('⛔ no module under components/chart/engine/ is on the entry\'s static closure', () => {
    const hits = engineHits(closure)
    const report = hits.slice(0, 3).map((h) => `  ${rel(h)} via\n    → ${chainTo(closure, h)}`).join('\n')
    expect(hits.length, `the entry chunk statically reaches the chart engine (${hits.length} modules):\n${report}\n`
      + 'Make the edge nearest the always-mounted shell a dynamic import() — see '
      + 'components/journalCaptureLoader.js.').toBe(0)
  })

  it('⛔ the one file of the engine\'s folder that may be on it imports nothing and stays a few lines', () => {
    expect(importsOf(at(NOT_THE_ENGINE))).toEqual({ statics: [], dynamics: [] })
    expect(fs.statSync(at(NOT_THE_ENGINE)).size).toBeLessThan(2000)
    // it is really on the way from the page's own reader, so the exception is not a dead name
    expect(staticClosure(at('lib/pairShape.js')).has(at(NOT_THE_ENGINE))).toBe(true)
  })

  it('🧪 CONTROL: the same walker DOES reach the engine along a chain that is still static', () => {
    // ownChartSettings merges through chartDefaults synchronously, so it still
    // reaches the engine — which is exactly why every door to it is lazy.
    const from = staticClosure(at('components/chart/pane/ownChartSettings.js'))
    expect(from.has(at('components/chart/engine/nativeRegistry.js'))).toBe(true)
    expect(from.has(at('components/chart/engine/ast/interpret.js'))).toBe(true)
    // …and would name it: the chain runs through the edges measured in the header.
    expect(chainTo(from, at('components/chart/engine/nativeRegistry.js'))).toContain('components/chart/chartDefaults.js')
  })

  it('🧪 CONTROL: a dynamic import() is not followed, although its target is eager-heavy', () => {
    const loader = at('components/journalCaptureLoader.js')
    const { statics, dynamics } = importsOf(loader)
    expect(statics).toEqual([])
    const targets = dynamics.map((s) => resolve(loader, s))
    expect(targets.map((t) => t && rel(t)).sort()).toEqual([
      'pages/journal-2-0/lib/sendToJournal.js',
      'pages/journal-2-0/lib/widgetEmbedCore.js',
    ])
    // Since widgetEmbedCore loads ownChartSettings lazily, neither target reaches
    // the engine statically any more — and the loader, walked the same way, does not.
    expect(engineHits(staticClosure(targets[0]))).toEqual([])
    expect(engineHits(staticClosure(targets[1]))).toEqual([])
    expect(engineHits(staticClosure(loader))).toEqual([])
  })

  it('🧪 CONTROL: the note core has no door to the chart settings at all, and the walk sees a lazy door that exists', () => {
    // 2026-12-22: a note chart draws the member's main chart, so nothing stamps settings from here any more.
    const doors = (file) => importsOf(file).dynamics.map((d) => resolve(file, d)).filter(Boolean).map(rel)
    const core = at('pages/journal-2-0/lib/widgetEmbedCore.js')
    const statics = importsOf(core).statics.map((d) => resolve(core, d)).filter(Boolean).map(rel)
    expect([...statics, ...doors(core)]).not.toContain('components/chart/pane/ownChartSettings.js')
    expect(doors(at('pages/journal-2-0/components/notebook/WidgetEmbedView.jsx'))).toContain('pages/journal-2-0/components/notebook/ChartEmbed.jsx')
    expect(engineHits(staticClosure(at('components/chart/pane/ownChartSettings.js'))).length).toBeGreaterThan(0)
  })
})

// ⛔ THE NOTEBOOK AND JOURNAL ROUTES, NOT ONLY THE ENTRY. The promotion gate's
// first-open byte budget (tools/notebook_perf_budgets.py) is measured on the
// Notebook route, and it reached the engine through its OWN edges
// (NoteEditorPage → widgetEmbedCore → ownChartSettings; AddPositionModal →
// widgetEmbedCore) after the entry stopped carrying it. Owner-approved change,
// 2026-09-29: widgetEmbedCore loads ownChartSettings lazily.
//
// Wave 12-15 landing, 2026-10-07: the Journal layout no longer holds the embed core at all.
// Its only static path to it was LogTradeButton → AddPositionModal, and those two dialogs
// load on first open now (LogTradeButton.jsx). So the non-vacuity anchor
// is named per start: the Notebook surface must still hold the embed core (the editor), and
// the Journal layout must hold LogTradeButton, the module the old edge went through. The
// last test pins the new fact itself, so the edge cannot come back as a static import.
describe('⛔ the Notebook and Journal routes do not statically reach the chart engine', () => {
  const STARTS = [
    ['pages/journal-2-0/surfaces/NotebookSurface.jsx', 'pages/journal-2-0/lib/widgetEmbedCore.js'],
    ['pages/journal-2-0/JournalLayout.jsx', 'pages/journal-2-0/LogTradeButton.jsx'],
    // 2026-12-29: /journal's own root, with its lists. The colours of a trade's marks (lib/tradeInk.js) held their hook too,
    // and the hook knows the member's chart: 780 KB compressed on every first opening of the Journal. lib/useTradeInk.js.
    ['pages/journal-2-0/JournalTwoRoot.jsx', 'pages/journal-2-0/lib/tradeInk.js'],
  ]
  for (const [start, anchor] of STARTS) {
    it(`${start}: no components/chart/engine/ module on its static closure`, () => {
      const closure = staticClosure(at(start))
      // non-vacuity: the walk really covers this route's own code
      expect(closure.size).toBeGreaterThan(50)
      expect(closure.has(at(anchor)), `${anchor} is not on the closure of ${start}`).toBe(true)
      const hits = engineHits(closure)
      const report = hits.slice(0, 3).map((h) => `  ${rel(h)} via\n    → ${chainTo(closure, h)}`).join('\n')
      expect(hits.length, `${start} statically reaches the chart engine (${hits.length} modules):\n${report}\n`).toBe(0)
    })
  }

  it('the Journal layout reaches the embed core only through the two lazy Log Trade dialogs', () => {
    const closure = staticClosure(at('pages/journal-2-0/JournalLayout.jsx'))
    expect(closure.has(at('pages/journal-2-0/lib/widgetEmbedCore.js'))).toBe(false)
    expect(closure.has(at('pages/journal-2-0/components/AddPositionModal.jsx'))).toBe(false)
    const { statics, dynamics } = importsOf(at('pages/journal-2-0/LogTradeButton.jsx'))
    const rels = (specs) => specs.map((s) => resolve(at('pages/journal-2-0/LogTradeButton.jsx'), s)).filter(Boolean).map(rel)
    expect(rels(statics)).not.toContain('pages/journal-2-0/components/AddPositionModal.jsx')
    expect(rels(dynamics)).toContain('pages/journal-2-0/components/AddPositionModal.jsx')
    // and the dialog is where the embed core lives, so the lazy edge is the one that matters
    expect(staticClosure(at('pages/journal-2-0/components/AddPositionModal.jsx'))
      .has(at('pages/journal-2-0/lib/widgetEmbedCore.js'))).toBe(true)
  })
})

// ⛔ THE SETTINGS ROUTE (Lane E2, 2026-12-23). `/settings` went over its phone byte budget
// (docs/test-data/phone-perf-budgets.json: 891,758 B compressed against a 891,067 line) because
// Settings statically reached the WHOLE engine through four doors, measured: Settings →
// chartDefaults (the merge) → nativeRegistry; Settings → indicatorPreservation → agentSeams →
// sourceRef → ast/*; Settings → ShortcutsCard / changedFromDefault → shortcutOverrides →
// keyboardShortcuts → indicatorCatalog → nativeRegistry; and DeviceSyncCard → personalization →
// gridLayouts → chartDefaults. The cut: the plain default VALUES moved verbatim to
// chartDefaultValues.js (chartDefaults re-exports them), `readOverrides` to a leaf, and what
// Settings > Charts truly needs from the engine (the merge, the indicator keeper, the
// shortcuts editor) loads with that section through `pages/settings/chartSettingsKit.js`.
// The colour picker's three small colour helpers stay, by name: they are not the engine's
// interpreter, registry or schema, and a new engine module on this closure fails here.
const SETTINGS_ENGINE_ALLOWED = new Set([
  'components/chart/engine/objectColour.js',
  'components/chart/engine/objectTheme.js',
  'components/chart/engine/oklab.js',
])

describe('⛔ the Settings route does not statically reach the chart engine', () => {
  it('pages/Settings.jsx: no engine module on its static closure but the colour helpers', () => {
    const closure = staticClosure(at('pages/Settings.jsx'))
    // non-vacuity: the walk covers Settings' own cards and the modules the cut moved to
    expect(closure.size).toBeGreaterThan(100)
    for (const m of ['pages/settings/SettingsHome.jsx', 'pages/settings/changedFromDefault.js',
      'pages/settings/DeviceSyncCard.jsx', 'pages/settings/chartSettingsKit.js',
      'components/chart/chartDefaultValues.js', 'components/chart/ColorPicker.jsx']) {
      expect(closure.has(at(m)), `${m} is not on Settings' static closure`).toBe(true)
    }
    const hits = engineHits(closure).filter((h) => !SETTINGS_ENGINE_ALLOWED.has(rel(h)))
    const report = hits.slice(0, 3).map((h) => `  ${rel(h)} via\n    → ${chainTo(closure, h)}`).join('\n')
    expect(hits.length, `Settings statically reaches the chart engine (${hits.length} modules):\n${report}\n`
      + 'Load what needs the engine with the Charts section (pages/settings/chartSettingsKit.js), '
      + 'or take a plain value from a leaf module (components/chart/chartDefaultValues.js).').toBe(0)
    expect(closure.has(at('components/chart/chartDefaults.js'))).toBe(false)
  })

  it('🧪 CONTROL: the Charts kit is a dynamic edge, and its target does reach the engine', () => {
    const kit = at('pages/settings/chartSettingsKit.js')
    const { statics, dynamics } = importsOf(kit)
    const rels = (specs) => specs.map((s) => resolve(kit, s)).filter(Boolean).map(rel)
    expect(rels(statics)).not.toContain('pages/settings/chartSettingsKitImpl.js')
    expect(rels(dynamics)).toEqual(['pages/settings/chartSettingsKitImpl.js'])
    const impl = staticClosure(at('pages/settings/chartSettingsKitImpl.js'))
    expect(impl.has(at('components/chart/engine/nativeRegistry.js'))).toBe(true)
    expect(impl.has(at('pages/settings/ShortcutsCard.jsx'))).toBe(true)
  })

  it('the leaf modules the cut created stay leaves', () => {
    for (const m of ['components/chart/chartDefaultValues.js', 'lib/readShortcutOverrides.js',
      'pages/settings/changedFromDefault.js', 'pages/charts/grid/gridLayouts.js']) {
      expect(engineHits(staticClosure(at(m))).map(rel), `${m} reaches the chart engine`).toEqual([])
    }
  })
})
