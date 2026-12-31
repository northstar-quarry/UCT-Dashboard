// app/src/components/chart/builder/inspect/whyInside.js
//
// (2026-12-30) One bar of a program, explained: the marked text (`whyProgram.js`) run the way every look at the program is
// run (`look`: the Code tab's own, `jsInspection.lookInside`, on the chart's bars, settings and reads). The parser is a
// chunk of its own, asked for the first time a member asks why.
import { markProgram, sameRun, readNotes, whyLines, askable, ALERT_KEY } from './whyProgram.js'

let parser = null
const loadParser = () => (parser = parser || import('acorn').catch((e) => { parser = null; throw e }))

/** Did output `key` (or the program's own alert) come true on bar `index` of this look? */
export function firedOn(look, key, index) {
  if (key === ALERT_KEY) return Array.isArray(look.alerts && look.alerts[index]) && look.alerts[index].length > 0
  const v = look.columns[key] ? look.columns[key][index] : NaN
  return Number.isFinite(v) && v !== 0
}

/** The newest bars it came true on, newest first. */
export function recentFires(look, key, many) {
  const out = []
  for (let i = look.bars.length - 1; i >= 0 && out.length < many; i--) if (firedOn(look, key, i)) out.push(i)
  return out
}

/** What a member can ask about in this program: `[{key, title}]` (none: []). */
export async function askableIn(source, look) {
  const marked = markProgram(source, Math.max(0, look.bars.length - 1), await loadParser())
  return marked ? askable(look.outputs, marked.plan) : []
}

/**
 * Why `key` was or was not there on bar `index`: `{ok: true, held, lines, agrees, cut}`, or `{ok: false}` when this
 * program cannot be read this way or its marked run drew anything else than its own.
 */
export async function whyInside(run, look, source, key, index) {
  try {
    const marked = markProgram(source, index, await loadParser())
    if (!marked) return { ok: false }
    const seen = await run(marked.source)
    if (!seen.ok || !sameRun(look.columns, seen.columns)) return { ok: false }
    const notes = readNotes(seen.logs[index])
    if (!notes) return { ok: false }
    const why = whyLines(marked.plan, notes, key)
    const held = firedOn(look, key, index)
    return { ok: true, held, lines: why.lines, cut: why.cut, agrees: why.held === null || why.held === held }
  } catch {
    return { ok: false }
  }
}
