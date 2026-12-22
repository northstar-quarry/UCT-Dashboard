// @vitest-environment node
// app/src/components/chart/builder/memberPane/memberDoorWorkerGraph.test.js
//
// ─── ⭐⭐ THE PASTE WORKER — THE WORKER-ONLY RESOLUTION: THE SAME FUNCTIONS, NOTHING ELSE ALIASED, NOTHING LEFT OUT ───
//
// `scripts/memberDoorWorkerPure.mjs` (vite `worker.plugins`): inside a WORKER bundle a few named imports of pure
// functions through React components (`../FormulaField` from the chart door,
// `./FormulaField` from PasteBox's report and from the several-scripts intake) resolve to the pure modules, so the
// member door's worker holds no React. On the page every one of those imports stays as it was. So:
//   1. the SAME functions either way: every name an importer takes through a component IS the pure module's export
//      (identity, not equality);
//   2. the table names real files, and every row is an import the file really makes (no stale row);
//   3. the resolver matches the named (specifier, importer) pairs and NOTHING ELSE: other specifiers from those files,
//      the same specifiers from any other file (a test, a namesake, a near-miss name), and the prototype's keys;
//   4. over EVERY import of every non-test module in app/src, it matches exactly the table's pairs (with a control:
//      the walk reads the door's own imports, so "nothing matched" cannot pass by reading nothing);
//   5. the worker graph makes every load-time registration the page's door graph makes, except named page-only ones
//      (with a control), and holds no React and no CSS.
// The census proves the bundle's ANSWER equals the page's (docs/pine/evidence/2026-11-20-paste-worker, section 4);
// this rail proves the alias cannot reach anything it was not written for, and leaves nothing out.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { memberDoorWorkerPureTarget, WORKER_PURE_RESOLUTIONS } from '../../../../../scripts/memberDoorWorkerPure.mjs'

const APP = path.resolve(__dirname, '../../../../..')
const DOOR_FILE = 'src/components/chart/builder/memberPane/memberPaneDefinition.js'
const DOOR = path.join(APP, DOOR_FILE)
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1')
const ROWS = Object.entries(WORKER_PURE_RESOLUTIONS)
  .flatMap(([file, table]) => Object.entries(table).map(([spec, to]) => ({ file, spec, to })))
const IMPORT_NAMED = /import\s*\{([^}]*)\}\s*from\s*'([^']+)'/g
/** The names `file` imports from `spec` (`import { a, b as c } from 'spec'`). */
function namesImported(file, spec) {
  const src = strip(fs.readFileSync(path.join(APP, file), 'utf8'))
  return [...src.matchAll(IMPORT_NAMED)].filter((m) => m[2] === spec)
    .flatMap((m) => m[1].split(',').map((x) => x.trim().split(/\s+as\s+/)[0]).filter(Boolean))
}
const resolveFrom = (file, spec) => {
  const base = path.resolve(path.dirname(path.join(APP, file)), spec)
  return [base, `${base}.js`, `${base}.jsx`].find((c) => fs.existsSync(c) && fs.statSync(c).isFile())
}

/** The static module graph from `root` (app-relative), every relative import resolved as vite resolves it: on the
 *  page, or (`worker`) inside a worker bundle, through `memberDoorWorkerPureTarget`. Dynamic imports are other
 *  chunks, not this graph's load. */
const STATIC_IMPORT = /\b(?:import|export)\s[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s+['"]([^'"]+)['"]/g
function graph(root, worker) {
  const mods = new Map()
  const queue = [path.join(APP, root)]
  mods.set(root, '')
  while (queue.length) {
    const abs = queue.shift()
    if (!/\.(js|jsx|mjs)$/.test(abs)) continue
    const src = strip(fs.readFileSync(abs, 'utf8'))
    mods.set(path.relative(APP, abs).split(path.sep).join('/'), src)
    for (const m of src.matchAll(STATIC_IMPORT)) {
      let spec = m[1] || m[2]
      if (!spec.startsWith('.')) continue
      if (worker) spec = memberDoorWorkerPureTarget(spec, abs) || spec
      const base = path.resolve(path.dirname(abs), spec)
      const hit = [base, `${base}.js`, `${base}.jsx`, `${base}.mjs`, path.join(base, 'index.js')]
        .find((c) => fs.existsSync(c) && fs.statSync(c).isFile())
      if (!hit) continue
      const rel = path.relative(APP, hit).split(path.sep).join('/')
      if (!mods.has(rel)) { mods.set(rel, ''); queue.push(hit) }
    }
  }
  return mods
}
/** Modules of `page` missing from `work` that DO something when they load: a statement at column 0 that is a call
 *  (`registerX(fn)`, `store.register(...)`), outside a template string. */
function loadTimeEffects(page, work) {
  const out = []
  for (const [m, src] of page) {
    if (work.has(m) || !/\.(js|jsx|mjs)$/.test(m)) continue
    const code = src.replace(/`(?:\\[\s\S]|[^`\\])*`/g, '``')
    const calls = code.split('\n').filter((l) => /^[A-Za-z_$][\w$.]*\s*\(/.test(l)
      && !/^(if|for|while|switch|return|function|export|import|const|let|var|class|describe|it|test)\b/.test(l))
    if (calls.length) out.push(m)
  }
  return out.sort()
}

describe('⭐⭐ the member door worker resolves named imports to the pure modules, and nothing else', () => {
  it('1. every name taken through a component is the pure module\'s own export (identity)', async () => {
    let names = 0
    for (const { file, spec, to } of ROWS) {
      const via = await import(resolveFrom(file, spec))
      const pure = await import(resolveFrom(file, to))
      for (const n of namesImported(file, spec)) {
        names += 1
        expect(typeof pure[n], `${file}: ${n} from ${to}`).toBe('function')
        expect(via[n], `${file}: ${n} through ${spec}`).toBe(pure[n])
      }
    }
    // (2026-12-22) four: the door's `buildDefinition` no longer goes through the sheet (memberDoorNoSheetCycle.test.js)
    expect(names, 'the rows import something').toBeGreaterThanOrEqual(4)
  })

  it('2. the table names real files, and every row is an import the file makes', () => {
    // (2026-12-22) three: the door's `../BuilderSheet` row left with the cycle (the door imports `../buildDefinition`)
    expect(ROWS.length, 'the table holds exactly the three pairs (one more would alias another import)').toBe(3)
    for (const { file, spec, to } of ROWS) {
      expect(fs.existsSync(path.join(APP, file)), file).toBe(true)
      expect(resolveFrom(file, to), `${file} -> ${to}`).toBeTruthy()
      expect(namesImported(file, spec).length, `${file} imports from ${spec}`).toBeGreaterThan(0)
    }
    expect(namesImported(DOOR_FILE, '../BuilderSheet'), 'the door imports nothing through the sheet').toEqual([])
    expect(namesImported(DOOR_FILE, '../buildDefinition')).toEqual(['buildDefinition'])
    expect(namesImported(DOOR_FILE, '../FormulaField')).toEqual(['evaluateFormula'])
  })

  it('3. the resolver matches the named pairs and nothing else', () => {
    for (const { file, spec, to } of ROWS) {
      const abs = path.join(APP, file)
      const posix = abs.split(path.sep).join('/')
      expect(memberDoorWorkerPureTarget(spec, abs)).toBe(to)
      expect(memberDoorWorkerPureTarget(spec, `${posix}?worker_file&type=module`)).toBe(to)
      const dir = path.dirname(abs)
      const base = path.basename(file, '.js')
      const otherImporters = [
        path.join(dir, `${base}.test.js`), path.join(dir, `x${base}.js`), path.join(dir, `${base}.jsx`),
        path.join(APP, 'src', `${base}.js`), path.join(dir, '..', `${base}.js`), path.join(dir, 'PineBox.jsx'),
        path.join(dir, 'MemberPane.jsx'), path.join(dir, 'memberDoorWorkerCore.js'), '', null, undefined,
      ]
      for (const imp of otherImporters) expect(memberDoorWorkerPureTarget(spec, imp), `${spec} from ${imp}`).toBe(null)
      const near = [`${spec}.jsx`, spec.replace(/^\.\.?\//, './x'), '../pineParamManifest', to.replace(/\.js$/, ''),
        'react', 'constructor', 'toString', '__proto__', 'hasOwnProperty', '', null, undefined]
      for (const other of near) {
        if (ROWS.some((r) => r.file === file && r.spec === other)) continue
        expect(memberDoorWorkerPureTarget(other, abs), `${other} from ${file}`).toBe(null)
      }
    }
  })

  it('4. over every import of every non-test module in app/src, exactly the table\'s pairs match (with a control)', () => {
    const files = []
    const walk = (d) => {
      for (const n of fs.readdirSync(d)) {
        const p = path.join(d, n)
        if (fs.statSync(p).isDirectory()) { if (n !== 'node_modules') walk(p) } else if (/\.(js|jsx|mjs)$/.test(n) && !/\.test\.|\.spec\./.test(n)) files.push(p)
      }
    }
    walk(path.join(APP, 'src'))
    const SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])([^'"]+)\1/g
    const matched = []
    let doorImports = 0
    for (const f of files) {
      for (const m of strip(fs.readFileSync(f, 'utf8')).matchAll(SPEC)) {
        if (f === DOOR) doorImports += 1
        if (memberDoorWorkerPureTarget(m[2], f)) matched.push(`${path.relative(APP, f).split(path.sep).join('/')} ${m[2]}`)
      }
    }
    expect(files.length, 'the walk read the app').toBeGreaterThan(1000)
    expect(doorImports, 'the control: the walk read the door\'s own imports').toBeGreaterThan(20)
    expect(matched.sort()).toEqual(ROWS.map((r) => `${r.file} ${r.spec}`).sort())
  })

  it('5. the worker graph makes every load-time registration the page\'s door graph makes (with a control)', () => {
    // A worker is its own module graph: a registration the page makes when a module LOADS (`registerX(fn)` at the
    // top level) exists in the worker only if that module is in the worker's graph. The page's door graph is
    // BuilderSheet's; the worker's is the pure one (the resolution above). Every module the page's graph has and the
    // worker's lacks, that does something when it loads, is named here as the page's own, with its reason.
    const pageOnly = {
      'src/components/StockChart.jsx': 'the chart: its runtime lane loader and warmers serve painting, on the page',
      'src/hooks/usePreferences.js': 'the member\'s preferences store',
      'src/lib/priceStreamManager.js': 'the live price stream',
      'src/lib/barsStreamManager.js': 'the live bars stream',
      'src/components/chart/drawingsStore.js': 'the chart\'s drawings',
      'src/components/chart/builder/authoring/patchValidate.js': 'an import-time self-check of its own tables, no state',
      // (2026-11-27, lib/barBudget.js) each per-symbol bar cache names itself to the page's ledger, and the adapter drops a
      // key's slot when the page's registry evicts it: page caches, no answer the member door computes reads them
      'src/components/chart/neighborFrames.js': "the page's derived-rows cache names itself to the bar budget ledger",
      'src/data/barStore/adapter.js': "the chart's legacy-copy memo: the ledger, and the registry's evictions",
      'src/utils/barsMemCache.js': 'the saved-copy cache in front of IndexedDB names itself to the bar budget ledger',
      // ⭐⭐ (2026-11-29) the script lane's sandbox: a worker built as one file cannot split its own import(), so the page
      // installs it (`scriptColumns.installScriptSandbox`) and a worker refuses a script document by name
      'src/components/chart/engine/jsLane/install.js': 'the JavaScript sandbox, installed for the chart on the page only',
      // (2026-11-29, #3252) the page boot's early chart bars drop every untaken answer on a member change: answers only the
      // page's own chart requests adopt (prefetchBars `_chartLaneFetch`); the member door's worker asks and adopts none
      'src/lib/bootChartBars.js': "the page boot's early bars answers, dropped on a member change: page-only",
      // (2026-11-29) ...and its layout list for the Layout Dock (member data), dropped on a member change: page-only
      'src/lib/bootChartLayouts.js': "the page boot's layout list, dropped on a member change: page-only",
      // (2026-11-30) reached through the dock's saved-value answer (`authoringSession` lazily imports the H15 capability,
      // `agent/capabilities/definitionValue.js`, whose reads reach the bar store): the persisted bar store's own
      // registration. The member door's worker answers no saved-value question and reads no stored bars that way
      'src/data/barStore/persist.js': "the persisted bar store, reached only by the page's saved-value answer",
      // (2026-12-10, #4443) a live voice conversation holds the page's quiet reload (lib/reloadHolds.js): a reload is the
      // page's, and the member door's worker neither reloads nor holds a voice session
      'src/hooks/useRealtimeSession.js': "the live voice session's hold on the page's quiet reload: page-only",
    }
    // (2026-12-22) the page runs the door inside the SHEET's graph (the sheet imports the member pane, and the chart
    // lazy-loads the sheet). Until then the door's own graph reached the sheet through a cycle, and that cycle let
    // module order decide whether `buildDefinition` existed when the door ran (memberDoorNoSheetCycle.test.js); the
    // page's side is now named for what it is
    const page = new Map([
      ...graph('src/components/chart/builder/BuilderSheet.jsx', false),
      ...graph('src/components/chart/builder/memberPane/memberPaneDefinition.js', false),
    ])
    const work = graph('src/components/chart/builder/memberPane/memberDoorWorker.js', true)
    expect(page.size, 'the page graph is BuilderSheet\'s').toBeGreaterThan(500)
    expect(work.size, 'the worker graph is the pure one').toBeLessThan(400)
    expect([...work.keys()].filter((m) => /\.jsx$|\.css$/.test(m)), 'no React, no CSS in the worker').toEqual([])
    const missing = loadTimeEffects(page, work).filter((m) => !Object.prototype.hasOwnProperty.call(pageOnly, m))
    expect(missing, 'registrations the page makes and the member door\'s worker would not').toEqual([])
    // every page-only row is still a real difference (a stale row is a hole in the check)
    expect(Object.keys(pageOnly).filter((m) => !loadTimeEffects(page, work).includes(m))).toEqual([])
    // ⛔ THE CONTROL: a worker graph that lacks two modules that register when they load must be reported missing both.
    // (2026-12-22) Until then the control was the chart door alone, which lacked the run half's rail; the runtime lane
    // now imports the rail itself (engine/__tests__/runHalfLoadsItsRail.test.js), so the door alone has it, and the
    // control cuts the two modules out of the worker's own graph instead
    const RAIL = 'src/components/chart/engine/runHalfObjectRail.js'
    const STOP = 'src/components/chart/engine/runtimeErrorStop.js'
    expect(work.has(RAIL) && work.has(STOP) && page.has(RAIL) && page.has(STOP), 'both are in both graphs').toBe(true)
    const cut = new Map(work)
    cut.delete(RAIL)
    cut.delete(STOP)
    const caught = loadTimeEffects(page, cut).filter((m) => !Object.prototype.hasOwnProperty.call(pageOnly, m))
    expect(caught).toEqual([RAIL, STOP].sort())
  })

})
