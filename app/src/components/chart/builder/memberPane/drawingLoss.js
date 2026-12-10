// app/src/components/chart/builder/memberPane/drawingLoss.js
//
// ⭐ WHAT THE LANE THAT TOOK A SCRIPT SAYS IT COULD NOT CARRY OF ITS DRAWINGS (moved here 2026-12-09 from
// `authoring/scriptAnswer.js`, unchanged). Two readers ask the SAME question of a `memberPaneDefinition` result:
//   · the dock's paste check (`authoring/scriptAnswer.js::verdictFrom`): a lost drawing leads the reasons and the
//     script goes back to the assistant;
//   · the door's server-side self-check (`builder/doorVerify/doorVerifyDrawings.js`), which runs BEFORE the member is
//     answered, so a reply never says "a label sits at ..." over a script the chart draws no label for.
// A tiny module with no imports, so the self-check bundle does not carry the dock's lazy engine graph.

/** The name the engine gives a disclosure about a script's drawings (`engine/ast/objectLoss.js`,
 *  `DRAWING_NOTE_NAME`). A copy, because the dock loads the engine only when a script arrives;
 *  `scriptAnswer.test.js` holds it equal to the engine's. */
export const DRAWINGS_NOTE = 'Drawings'

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim()

/**
 * What the lane that took this script says it could NOT carry of its drawings, in the engine's own
 * words, or null. A document whose RUN owns its drawings carries a disclosure of the same name that
 * is not a loss ("made by the same bar-by-bar run"), so that one is never read as one.
 */
export function drawingLossOf(pane) {
  const def = pane && pane.definition
  if (!def || !def.meta || !Array.isArray(def.meta.disclosures)) return null
  if (def.compute && def.compute.objects === true) return null
  const d = def.meta.disclosures.find((x) => x && x.name === DRAWINGS_NOTE && typeof x.note === 'string' && x.note.trim())
  return d ? clean(d.note) : null
}
