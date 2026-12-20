// app/src/components/chart/engine/ast/memberNoteText.js
// ⭐⭐ (2026-12-20, drive DV5502: alerts-D004, pine_edit-D001, pine_edit-D004, impossible_refuse-D002) WHAT A MEMBER READS UNDER
// THE CHART IS THE NOTE, NOT ITS EVIDENCE. The engine's disclosures carry their proof for developers: "(measured from the
// listing on NYSE:RDDT and AMEX:SPY 1D, captures `vw-cs2-...-2026-11-15`)", "What would settle it: nothing to capture", and a
// field named twice ("UCT's GEX call wall (`UCT_GEX_CALL_WALL`, `D`)"). Graders read all of it as jargon on the member's chart.
// `withoutGuardIds` (guardIdText.js) strips guard ids only; this strips the evidence, after it, at the one print site.
// ⛔ It never rewrites the claim itself: only a parenthesis of evidence or of code names, and the developer's closing sentence.

/** a parenthesis that is evidence: a measurement, a capture, a dated id */
// ⛔ "measured" counts only as the parenthesis's FIRST word: "(line.get_price of a vertical line: what TradingView answers
// has not been measured yet)" is the note's own content, and stays
const EVIDENCE = /\s*\((?:\s*measured\b[^()]*|[^()]*?(?:\bcaptures?\b|\bvw-[\w*-]+|\b\d{4}-\d{2}-\d{2}\b)[^()]*)\)/gi
/** a parenthesis of code names only: "(`UCT_GEX_CALL_WALL`, `D`)" */
const CODE_ONLY = /\s*\(\s*`[^`]+`(?:\s*,\s*`[^`]+`)*\s*\)/g
/** the developer's sentence on what would settle it: that sentence only (a full stop then a space, or the end; a dot inside
 *  `ta.highest` is not one). A sentence after it (what the chart withholds here) is the member's and stays. */
const SETTLE = /\s*What would settle it\b[\s\S]*?\.(?=\s|$)/gi

export function memberNote(text) {
  if (typeof text !== 'string') return text
  const out = text.replace(SETTLE, '').replace(EVIDENCE, '').replace(CODE_ONLY, '')
    .replace(/\s+([,.;:])/g, '$1').replace(/\s{2,}/g, ' ').trim()
  return out || text
}
