// ── M1 · CONTENT-FREE LEDGER STATISTICS (owner-approved 11-28; AUDIT S10) ───────────────────────────────────────────
//
// One summary per closed row, POSTed to /api/agent/ledger ONLY while the server's config said `ledger` for this admin
// (ledger.js checks serverLedgerMode() before calling sendStats). The summary is built to the CLOSED schema
// row.schema.json#/$defs/stats (the server re-validates it, extra='forbid'):
//   step counts, outcomes, causes, record kinds (fixed enums), path tags, the census totals, and performance timings.
//   NEVER the member's words, a span, a market value, a ticker, a ref, a row / turn / conversation id, or a hash.
// Fire and forget: never awaited by a turn, never retried, a failure is silent.

import { agentLedgerStat } from '../agentClient'
import { OUTCOMES, ALL_CAUSES, PATH_TAGS, ENTRIES, FINAL_OUTCOMES } from './types'
import { OUTCOME_MAP } from './outcomes'

const int = (v, max = 1e9) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(max, Math.round(v))) : null)
const sum = (o) => Object.values(o || {}).reduce((a, n) => a + (Number(n) || 0), 0)

/** The content-free summary of one exported row. */
export function statsOf(row, { elapsedMs = null, ledgerUs = 0, outputMs = null, visibleMs = null, verifiedMs = null } = {}) {
  const outcomes = Object.fromEntries([...OUTCOMES, 'unaccounted'].map(k => [k, 0]))
  const causes = {}
  const kinds = {}
  let unsaved = 0
  for (const s of row.steps || []) {
    const o = s.outcome
    if (o && OUTCOMES.includes(o.outcome)) outcomes[o.outcome] += 1
    else outcomes.unaccounted += 1
    if (o && ALL_CAUSES.includes(o.cause)) causes[o.cause] = (causes[o.cause] || 0) + 1
    if (s.saved === false) unsaved += 1
  }
  for (const [k, n] of Object.entries(row.census?.records || {})) if (Object.hasOwn(OUTCOME_MAP, k)) kinds[k] = int(n, 1e6)
  // (rev 3, PR4) the OPTIONAL verify block: only when a step carries a verification — counts and two timings
  const vs = (row.steps || []).map(s => s.verify).filter(Boolean)
  const verify = vs.length ? {
    verified: vs.filter(v => v.checked && v.inPlace && v.onTarget && v.saved !== 'no').length,
    mismatch: vs.filter(v => v.checked && (!v.inPlace || !v.onTarget) && !v.supersededBy).length,
    superseded: vs.filter(v => !!v.supersededBy).length,         // "done, then changed by step N" (design §1.5 (i)): no mismatch
    unverifiable: vs.filter(v => !v.checked).length,
    not_saved: vs.filter(v => v.saved === 'no').length,
    visible_ms: int(visibleMs, 36e5), verified_ms: int(verifiedMs, 36e5),
  } : null
  return {
    v: 1,
    mode: row.mode === 'on' ? 'on' : 'shadow',
    entry: ENTRIES.includes(row.entry) ? row.entry : 'send',
    paths: (row.paths || []).filter(p => PATH_TAGS.includes(p)),
    steps: int((row.steps || []).length, 64),
    outcomes,
    causes,
    kinds,
    unsaved: int(unsaved, 64),
    final: FINAL_OUTCOMES.includes(row.final?.outcome) ? row.final.outcome : 'none',
    census: { pushes: int(sum(row.census?.pushes), 1e6), records: int(sum(row.census?.records), 1e6), unattributed: int(row.census?.unattributed, 1e6), late: int(row.census?.late, 1e6) },
    ms: { elapsed: int(elapsedMs, 36e5), output: int(outputMs, 36e5), ledger_us: int(ledgerUs, 1e9) },
    ...(verify ? { verify } : {}),
  }
}

export function sendStats(row, timings) {
  let body
  try { body = statsOf(row, timings) } catch { return }
  try { agentLedgerStat(body).catch(() => {}) } catch { /* telemetry never breaks a turn */ }
}
