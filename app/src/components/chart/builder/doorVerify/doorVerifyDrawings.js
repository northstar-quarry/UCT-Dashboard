// app/src/components/chart/builder/doorVerify/doorVerifyDrawings.js
//
// ⭐⭐ THE DOOR'S SELF-CHECK SEES A SCRIPT'S DRAWINGS (2026-12-09, frontier run 2026-12-09: event_memory-018,
// multi_part-005). The Create Indicator door answered "a label sits at the right-hand end of the line" and "writes a
// label at each state change" over scripts the chart drew NO label for: the engine had said so ("1 of 1 drawing
// elements in this script aren't supported yet"), but the self-check (`engine/doorVerify/doorVerifyEntry.js::answer`)
// reads plots and events only, so the door's one repair turn never heard it.
//
// This module is the bundle's entry since then (`scripts/build-door-verify.mjs`): it answers exactly as
// `doorVerifyEntry.answer` does and, for a Pine script the chart door draws on the host lane, adds `drawings`:
//
//   lost    the engine's own drawing-loss note (`memberPane/drawingLoss.js::drawingLossOf`, the question the dock's
//           paste check asks), or null
//   causes  up to 3 lost steps as the object pass named them (`{line, op, guard, why}`), so the repair is told WHICH
//           call and why
//   ops     how many drawing steps the host object program carries
//   live    what that program leaves on the chart after the last of these bars, by family (`{label, line, box,
//           table, other}`), from `engine/hostObjects.js::hostObjectRun`, the evaluation the chart's binder draws;
//           null when it was not run (no program) or could not run
//
// ⛔ THE ENGINE IS NOT CHANGED: its answer passes through untouched, `drawings` is beside it. ⛔ A RUNTIME-LANE script
// is skipped by the engine (`runtime-lane`), and stays skipped here: nothing is said about its drawings.
// ⛔ NEVER THROWS: a drawing question that fails is `drawings: null`, and the door then says nothing about drawings.
/* global process */ // (a bare `node` process: the bundle's entry, never a browser module)
import { answer as engineAnswer, DOOR_VERIFY_ID } from '../../engine/doorVerify/doorVerifyEntry.js'
import { hostObjectRun } from '../../engine/hostObjects.js'
import { memberPaneDefinition } from '../memberPane/memberPaneDefinition.js'
import { drawingLossOf } from '../memberPane/drawingLoss.js'

const FAMILIES = ['label', 'line', 'box', 'table']
const MAX_CAUSES = 3

/** The lost steps the object pass named, `{line, op, guard, why}`, at most `MAX_CAUSES`. */
function causesOf(pane) {
  const diag = (pane && pane.translation && pane.translation.objectDiagnostics) || {}
  const whys = Array.isArray(diag.guardRefusalWhy) ? diag.guardRefusalWhy.filter((w) => typeof w === 'string') : []
  const causes = Array.isArray(diag.dropCauses) ? diag.dropCauses : []
  return causes.filter((c) => c && typeof c === 'object').slice(0, MAX_CAUSES).map((c) => {
    const head = `${c.op}@${c.line}: ${c.guard} :: `
    const why = whys.find((w) => w.startsWith(head))
    return {
      line: Number.isInteger(c.line) ? c.line : null,
      op: typeof c.op === 'string' ? c.op : null,
      guard: typeof c.guard === 'string' ? c.guard : null,
      why: why ? why.slice(head.length).slice(0, 240) : null,
    }
  })
}

/** What the host object program leaves on the chart after the last bar, by family, or null. */
function liveOf(def, bars, { sym, tf }) {
  try {
    const host = hostObjectRun(def, bars, { tf, symbol: { ticker: sym }, newestBarIsForming: false })
    if (!host || !host.run || !Array.isArray(host.run.live)) return null
    const live = { label: 0, line: 0, box: 0, table: 0, other: 0 }
    for (const o of host.run.live) live[FAMILIES.includes(o && o.family) ? o.family : 'other'] += 1
    return live
  } catch {
    return null
  }
}

/** The drawing facts of a Pine script the chart door draws on the host lane, or null. Never throws. */
export function drawingsOf(source, bars, where = {}) {
  try {
    const pane = memberPaneDefinition({ source, id: DOOR_VERIFY_ID, name: 'script' })
    const def = pane && pane.ok === true ? pane.definition : null
    if (!def) return null
    const ops = def.objects && Array.isArray(def.objects.ops) ? def.objects.ops.length : 0
    return {
      lost: drawingLossOf(pane),
      causes: causesOf(pane),
      ops,
      live: ops > 0 ? liveOf(def, bars, where) : null,
    }
  } catch {
    return null
  }
}

/** `doorVerifyEntry.answer`, and for a Pine script it computed, its `drawings`. Never throws. */
export function answer(req) {
  const out = engineAnswer(req)
  try {
    if (!out || out.ok !== true || !req || req.lane !== 'pine') return out
    const bars = Array.isArray(req.bars) ? req.bars : []
    const where = { sym: typeof req.sym === 'string' ? req.sym : '', tf: typeof req.tf === 'string' ? req.tf : 'D' }
    return { ...out, drawings: drawingsOf(req.source, bars, where) }
  } catch {
    return out
  }
}

/** The process: stdin -> `answer` -> stdout, as `doorVerifyEntry.main` (the network refused before anything runs;
 *  exit once answered: modules of the chart's graph keep timers alive). */
export async function main() {
  globalThis.fetch = async () => { throw new Error('door-verify: no network in this process') }
  let raw = ''
  for await (const chunk of process.stdin) raw += chunk
  let req = null
  try { req = JSON.parse(raw) } catch { req = null }
  process.stdout.write(JSON.stringify(req ? answer(req) : { ok: false, skip: 'bad-request' }), () => process.exit(0))
}
