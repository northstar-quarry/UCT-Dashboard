// app/src/components/chart/builder/memberPane/memberDoorNoSheetCycle.test.js
//
// ─── ⛔⛔ THE MEMBER DOOR DOES NOT IMPORT THE SHEET THAT IMPORTS IT: MODULE ORDER CANNOT DECIDE WHETHER IT WORKS ───
//
// (2026-12-22, stockChartWiring B1: red on some CI runs of pine heavy's engine-tests-1, green on others, the same
// 198-file shard both times.) The sheet (`BuilderSheet.jsx`) imports the member pane, and the pane imports the door
// (`memberPaneDefinition.js`). The door imported `buildDefinition` back through the `../BuilderSheet` barrel: a cycle.
// A cycle hands the inner module the outer one's namespace BEFORE the outer one has run its `export` lines. When the
// sheet loaded first (the chart's toolbar lazy-loads it) the door was handed a half-built sheet, and until the sheet
// finished loading `buildDefinition` was not a function. The test runner loads a module one `await` at a time, so a
// test that ran the door in that window failed:
//   "the document could not be built: (0 , __vite_ssr_import_40__.buildDefinition) is not a function".
// Whether a run went red was a race between a lazy import and a test, never a defect in the test.
//
// The fix is the cycle, not a retry: every name now comes from the module that defines it (`../buildDefinition`,
// `../documentParts`), and no module the sheet reaches imports the sheet.
//   1. THE RED RUN'S MODULE ORDER, made deterministic. The sheet loads first, the door loads inside the sheet's graph,
//      and the door runs before the sheet has finished loading (from inside the sheet's own import of `ConciergeBox`,
//      which comes after the member pane). The door must build the document. With the cycle put back it cannot.
//   2. THE STATIC GRAPH: no module the sheet's static graph reaches imports the sheet (`authoring/model.js`,
//      `applyPatch.js`, `conversationSave.js` and `builtinCopy.js` did, through `draftDefId` and the document helpers).
//      CONTROL: the walk reads the sheet's whole graph and finds the door in it.
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const SRC = '//@version=5\nindicator("no sheet cycle", overlay = true)\nplot(close, "c")\nbarcolor(close > open ? #123456 : na)\n'

const seen = vi.hoisted(() => ({ order: [], door: null, sheetLoaded: false }))

// the member pane: the sheet's import that brings the door in
vi.mock('./MemberPane', async (importOriginal) => {
  const real = await importOriginal()
  seen.order.push('member pane loaded')
  return real
})
// ...and a later import of the sheet's, still inside the sheet's own load: the door runs HERE, as B1's test did
vi.mock('../ConciergeBox', async (importOriginal) => {
  seen.order.push(`concierge (sheet loaded: ${seen.sheetLoaded})`)
  const { memberPaneDefinition } = await import('./memberPaneDefinition')
  try {
    seen.door = memberPaneDefinition({ source: SRC, id: 'u_member-pane-nocycle' })
  } catch (e) {
    seen.door = { ok: false, reason: `threw: ${e && e.message}` }
  }
  return importOriginal()
})

const APP = path.resolve(__dirname, '../../../../..')
const SHEET = 'src/components/chart/builder/BuilderSheet.jsx'
const DOOR = 'src/components/chart/builder/memberPane/memberPaneDefinition.js'
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1')
const STATIC_IMPORT = /\b(?:import|export)\s[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s+['"]([^'"]+)['"]/g
const rel = (abs) => path.relative(APP, abs).split(path.sep).join('/')
const resolve = (from, spec) => {
  const base = path.resolve(path.dirname(from), spec)
  return [base, `${base}.js`, `${base}.jsx`, `${base}.mjs`, path.join(base, 'index.js')]
    .find((c) => fs.existsSync(c) && fs.statSync(c).isFile())
}
/** The sheet's static module graph: module -> the modules it imports (dynamic imports load later, as other chunks). */
function sheetGraph() {
  const edges = new Map()
  const queue = [path.join(APP, SHEET)]
  while (queue.length) {
    const abs = queue.shift()
    const at = rel(abs)
    if (edges.has(at)) continue
    edges.set(at, [])
    if (!/\.(js|jsx|mjs)$/.test(abs)) continue
    for (const m of strip(fs.readFileSync(abs, 'utf8')).matchAll(STATIC_IMPORT)) {
      const spec = m[1] || m[2]
      if (!spec.startsWith('.')) continue
      const hit = resolve(abs, spec)
      if (!hit) continue
      edges.get(at).push(rel(hit))
      if (!edges.has(rel(hit))) queue.push(hit)
    }
  }
  return edges
}

describe('⛔⛔ the member door does not import the sheet that imports it', () => {
  it('1. the red run\'s module order: the door runs inside the sheet\'s own load, and builds the document', async () => {
    await import('../BuilderSheet')
    seen.sheetLoaded = true
    // the order the rail claims: the door came in through the member pane, then ran while the sheet was still loading
    expect(seen.order).toEqual(['member pane loaded', 'concierge (sheet loaded: false)'])
    expect(seen.door, 'the door ran inside the sheet\'s load').not.toBe(null)
    expect(seen.door.ok, seen.door.reason).toBe(true)
    expect(seen.door.definition.plots.length).toBeGreaterThan(0)
  }, 180_000)

  it('2. no module the sheet\'s static graph reaches imports the sheet (with a control)', () => {
    const edges = sheetGraph()
    expect(edges.size, 'the control: the walk read the sheet\'s whole graph').toBeGreaterThan(500)
    expect(edges.has(DOOR), 'the control: the door is in the sheet\'s graph').toBe(true)
    const back = [...edges].filter(([, to]) => to.includes(SHEET)).map(([from]) => from).sort()
    expect(back, 'modules the sheet reaches that import the sheet back (a cycle)').toEqual([])
  })
})
