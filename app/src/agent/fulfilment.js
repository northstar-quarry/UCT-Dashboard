// ── FULFILMENT ACCOUNTING, REPORT-ONLY (AGENT-COMMON-ARCHITECTURE.md §3.5; owner live test 2026-12-05, ROUTING-ROOT-CAUSE (h)) ──
//
// "Change SPY to weekly, add RSI 14 to NVDA and TSLA, and remove the 200-day SMA from QQQ" ran the first two parts and LISTED
// QQQ's indicators in place of the remove. The reply never said the remove did not happen. Whatever the cause (the dual
// target tables, a refusal, a stand-in read), a change the member asked for that did not happen is now SAID.
//
// MECHANICAL, never prose matching, never a phrase reader. With UCT_AGENT_ITEMS_REPORT on (server; config `items_report`),
// the model declares its plan's `items` (ledger_items.py): each with the member's own words (`quote`, checked verbatim against
// the message), the ops that carry it, and `change: true` when the member asked for a change. Each declared change is set
// against the ops that carry it and what THIS execution's records say they came to ({ kind, actions }):
//   skipped  no op carries it                                  → "Not done: “…” — I didn’t act on it."
//   read     every op that carries it only reads (query: true)  → "Not done: “…” — I only looked, I didn’t make that change."
//   refused  every action that would make the change appears in a record that did not run ('partial', 'refused…', 'failed')
//            and in no record that ran or waits                 → "Not done: “…” — it didn’t go through (see above)."
// Anything else (done, on an approval card, or run through a path that rewrote the op: a grid, a split, a follow-up) is NOT
// reported: a change is called missing only on positive evidence (AUDIT-2 A6: no false "not done" and no false "done").
// Items that fail the server's own checks (ledger/items.js checkItems, the parity vectors) say nothing. The sentences are fixed
// templates with the member's quoted words; nothing is stored and nothing leaves the browser. Pure.

import { checkItems } from './ledger/items.js'

/** Record kinds that ran (or wait on the member: a card, a question) — an action in one of these is not "not done". */
const RAN_OR_WAITS = (kind) => !DID_NOT_RUN(kind)
/** Record kinds whose actions did NOT run. ('partial': the op the pre-check dropped while the rest ran.) */
const DID_NOT_RUN = (kind) => kind === 'partial' || kind === 'failed' || /^refused/.test(String(kind || ''))

const said = (quote) => `“${String(quote).trim().replace(/[,;.!?]+$/, '')}”`
export const SKIPPED = (q) => `Not done: ${said(q)} — I didn’t act on it.`
export const READ_ONLY = (q) => `Not done: ${said(q)} — I only looked, I didn’t make that change.`
export const REFUSED = (q) => `Not done: ${said(q)} — it didn’t go through (see above).`

/**
 * The fixed "Not done: …" sentences for the declared changes of a model turn that did not happen.
 *   message   the member's words (the items' quotes are checked against them)
 *   items     the envelope's `items` (as the model declared them)
 *   ops       the envelope's `ops` (the items index them)
 *   refs      the request's context refs (the items' claimed target refs are checked against them)
 *   outcomes  this execution's records, in order: [{ kind, actions }]
 *   isQuery   action → true when the capability only reads (registry `query: true`)
 */
export function unfulfilledLines(message, { items, ops, refs = [], outcomes = [], isQuery = () => false } = {}) {
  const list = Array.isArray(ops) ? ops : []
  if (!Array.isArray(items) || !items.length || !checkItems(items, list.length, message, refs).ok) return []
  const outs = (outcomes || []).filter(o => o && o.kind)
  const ranActs = new Set(outs.filter(o => RAN_OR_WAITS(o.kind)).flatMap(o => o.actions || []))
  const notRunActs = new Set(outs.filter(o => DID_NOT_RUN(o.kind)).flatMap(o => o.actions || []))
  const lines = []
  for (const it of items) {
    if (it.change !== true) continue
    const mine = (it.ops || []).map(i => list[i]).filter(o => o && typeof o === 'object')
    if (!mine.length) { lines.push(SKIPPED(it.quote)); continue }
    const writes = mine.filter(o => !isQuery(o.action))
    if (!writes.length) { lines.push(READ_ONLY(it.quote)); continue }
    const acts = [...new Set(writes.map(o => o.action))]
    if (acts.every(a => notRunActs.has(a) && !ranActs.has(a))) lines.push(REFUSED(it.quote))
  }
  return lines
}
