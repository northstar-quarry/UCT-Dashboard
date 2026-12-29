// UCT Agent scans — the LAST SCREEN as server-persisted refinement state (W1-C C-01, builder-c). SC-2 §3.
//
// capabilities/screener.js remembers the last screen it ran so "now only technology", "exclude anything under $10",
// "sort them by three-month performance", "add the top five to a watchlist" compose onto it. Until now that memory
// was the session's only (lost on reload / chat switch). This module:
//   * persists it per CONVERSATION through PUT /api/agent/conversations/{id}/state/lastScreen (fire-and-forget,
//     never blocks an answer) and restores it with the matching GET when the screener has no last screen for the
//     conversation the member is in (a reload, a chat switch);
//   * composes a refinement with the SC-2 §3 rules (mirrored from api/services/uct_agent/scan/refine.py);
//   * F-16: a refinement that adds a HIDDEN UCT field is refused with the owner's sentence (scanHidden.js, the
//     generated mirror of scan/hidden.py — one authority) AND one public alternative: a public field's name only,
//     never a formula, a weight or an input-by-input reconstruction (F-16-R, owner decision 2026-11-02).
// memory.js (result sets for "the third one") stays session-only by design; this is the screen's SPEC + result ids.

import { activeConversationId, agentConversationState, agentConversationStateSet } from '../agentClient'
import { RATING_FIELDS, FLOW_FIELDS, RATINGS_REFUSAL, FLOW_REFUSAL, hiddenPhraseIn } from './scanHidden'

export const STATE_KEY = 'lastScreen'
export const ROW_CAP = 50
export const UNIVERSE_KEYS = ['sector', 'industry']
export { RATINGS_REFUSAL, FLOW_REFUSAL }

const SETUP_KEYS = new Set(['candle_score', 'earnings_setup_grade', 'pattern_engine_id', 'pattern_engine_conf', 'pattern_engine_dir',
  'pattern_engine_vcp', 'pattern_engine_flat_base', 'pattern_expectancy_r', 'pattern_entry_dist_pct', 'pattern_stop_dist_pct',
  'base_structure', 'base_relation_count', 'base_pivot_px', 'base_pivot_dist_pct', 'hvc_52w'])
export const ALT_STRENGTH = { key: 'chg_pct_3m', label: '3-month price change' }
export const ALT_SETUP = { key: 'dist_52w_high_pct', label: 'distance from the 52-week high' }
export const ALT_FLOW = { key: 'vol_ratio', label: 'volume vs its 30-day average' }

/** The hidden keys (scanHidden.js: ratings + proprietary + flow). */
export const hiddenKeys = () => new Set([...RATING_FIELDS, ...FLOW_FIELDS])
const isFlow = (k) => FLOW_FIELDS.has(k)

/** One public field a member can use instead of the hidden `key`. */
export function publicAlternative(key) {
  return isFlow(key) ? ALT_FLOW : SETUP_KEYS.has(key) ? ALT_SETUP : ALT_STRENGTH
}

/** The F-16 sentence (+ one public alternative) for the first hidden key among `keys`, or null. */
export function refineRefusal(keys) {
  for (const k of keys || []) {
    if (!RATING_FIELDS.has(k) && !FLOW_FIELDS.has(k)) continue
    const alt = publicAlternative(k)
    return `${isFlow(k) ? FLOW_REFUSAL : RATINGS_REFUSAL}. A public alternative: ${alt.label} (${alt.key}).`
  }
  return null
}

/** W1.1 R-05 (live LT-8): the F-16 sentence + the public alternative when the member's own WORDS name a hidden field
 *  ("rs rank", "uct composite", "dark pool"…) — checked BEFORE any catalog or look-alike matching, so a hidden field is
 *  never re-mapped to a public look-alike (rs_rank → rs_line_trend) and run in its place. Null when no hidden phrase is
 *  present. The phrase list is scan/hidden.py's (one authority, generated into scanHidden.js). Mirror: refine.refusal_for_text. */
export function refineRefusalForText(text) {
  const hit = hiddenPhraseIn(text)
  return hit ? refineRefusal([hit.key]) : null
}

/**
 * SC-2 §3: the refined wire spec from the last one and the follow-up's parts. Pure (the server mirror is
 * refine.compose). `add` / `post` replace by key (add, narrow); a list filter on sector/industry replaces the whole
 * universe slot; `sort` replaces only the sort. A group stays: a new one is ANDed onto it, so a refinement can only narrow
 * the group, never lose it. One order at a time: a `sort` clears a rank and a `rank` clears the sort. → { spec } | { error }
 */
export function composeRefine(last, { wire = [], post = [], sort = null, logic = null, rank = null } = {}) {
  const why = refineRefusal([...wire.flatMap(f => [f.key, f.other]), ...post.map(f => f.key), ...(sort ? [sort.key] : []), ...(rank?.criteria || []).map(c => c.key)])
  if (why) return { error: why }
  const universe = wire.filter(f => UNIVERSE_KEYS.includes(f.key))
  const mine = new Set([...wire, ...post].map(f => f.key))
  let filters = (last?.filters || []).filter(f => !mine.has(f.key))
  if (universe.length) filters = filters.filter(f => !UNIVERSE_KEYS.includes(f.key))
  filters = [...filters, ...wire]
  const measures = [...(last?.post || []).filter(f => !mine.has(f.key)), ...post]
  const group = last?.logic && logic ? { all: [last.logic, logic] } : (logic || last?.logic || null)
  const keptRank = !sort && !rank ? last?.rank : null
  return { spec: { filters, post: measures, sort: rank ? null : (sort || last?.sort || null), ...(rank || keptRank ? { rank: rank || keptRank } : {}), ...(group ? { logic: group } : {}) } }
}

// ── persistence (fire-and-forget writes; one read per conversation switch) ──
const slim = (last) => ({
  // ⛔ the group and the rank are the screen: a restored spec without them would refine a LOOSER screen than the one shown
  spec: { filters: (last.spec?.filters || []).map(f => { const o = { ...f }; delete o.pending; return o }), post: last.spec?.post || [], sort: last.spec?.sort || null,
    ...(last.spec?.logic ? { logic: last.spec.logic } : {}), ...(last.spec?.rank ? { rank: last.spec.rank } : {}) },
  symbols: (last.symbols || []).slice(0, ROW_CAP), total: Number.isFinite(last.total) ? last.total : null,
  asOf: last.asOf || null, name: last.name || null, savedId: last.savedId != null ? String(last.savedId) : null,
})
// Backlog 4 (#1033's reference, ported): a chat's NEWEST screen whose save FAILED, held for this session — the server
// still has an older copy (or none), so a chat switch and back must refine THIS one, never the older one silently.
// Keyed by conversation; `seq` orders the saves (a later successful save supersedes an earlier failed one, never the
// reverse). Gone on a reload (nothing in memory then: the stored copy is all there is).
const unsaved = new Map()
let saveSeq = 0
const latestSave = new Map()
// AUDIT-1 (the re-sent save is a write the member did not freshly ask for), three rules:
//   (1) it re-sends EXACTLY the failed save — the same screen's same stored value (same name), same chat, same key;
//   (2) it never overwrites a NEWER server copy: it is sent only while the server still holds the copy this session last
//       saw there (`known`, a fingerprint of the stored value) or nothing at all; a copy changed elsewhere since wins;
//   (3) the reply says what happened (restoreNotes → the refinement's answer).
const known = new Map()
const restoreNotes = new Map()
const NULL_FP = 'null'
const fpOf = (v) => JSON.stringify(v ?? null)
export function _forgetUnsavedScreens() { unsaved.clear(); latestSave.clear(); known.clear(); restoreNotes.clear() }
export const RESAVED_NOTE = "This chat's last screen hadn't been saved to UCT, so I saved that same screen again now"
export const NOT_RESAVED_NOTE = "This chat's last screen still isn't saved to UCT (I tried again), so I narrowed the copy from this session"
export const UNCHECKED_NOTE = "I couldn't check UCT's copy of this chat's last screen, so I narrowed the one from this session and didn't save it over UCT's"
export const NEWER_ELSEWHERE_NOTE = "A newer screen for this chat was saved elsewhere, so I narrowed that one; the screen from this session wasn't saved"
/** The note a restore left for this chat's next answer (said once). */
export function takeRestoreNote(id) { const n = restoreNotes.get(id) || null; restoreNotes.delete(id); return n }
/** restoreLastScreen's answer when the stored screen could not be READ (≠ null: the chat has no screen). */
export const LAST_SCREEN_FAILED = Object.freeze({ lastScreenFailed: true })
/** Persist the screener's last screen for the member's current conversation. Never throws, never awaited by answers. */
export function persistLastScreen(last) {
  const id = activeConversationId()
  if (!id || !last?.spec) return null
  const seq = ++saveSeq
  latestSave.set(id, seq)
  // TERM-033: agentClient's send() never rejects (a failure is { ok: false, … }), so the old catch-to-null caught
  // nothing and a failed save went unseen. It is logged now; the value returned is the same, and no answer waits on it.
  const value = slim(last)
  return agentConversationStateSet(id, STATE_KEY, value).then((r) => {
    if (r?.ok) known.set(id, fpOf(value))                                // what the server holds now, as this session saw it
    if (!r?.ok) {
      console.warn(`[uct-agent] screener: this chat's last screen was not saved (${r?.status ? `HTTP ${r.status}` : r?.error || 'error'})`)
      if (latestSave.get(id) === seq) unsaved.set(id, { last, seq })      // the newest screen is not on the server
    } else if ((unsaved.get(id)?.seq ?? Infinity) <= seq) unsaved.delete(id)   // this save is at least as new as the held one
    return r
  })
}
/** The last screen stored for the current conversation → the screener's `last` shape, or null. */
export async function restoreLastScreen() {
  const id = activeConversationId()
  if (!id) return null
  const held = unsaved.get(id)
  const r = await agentConversationState(id, STATE_KEY)          // never rejects: a failure is { ok: false, … }
  if (held) {
    // the newest screen of this chat never reached the server: refine THAT one, never the older copy silently
    if (!r?.ok) { restoreNotes.set(id, UNCHECKED_NOTE); return { ...held.last, conversation: id } }      // (2) no check, no write
    const fp = fpOf(r.data?.value)
    if (fp === NULL_FP || known.get(id) === fp) {
      // (1)+(2): the server still holds what this session last saw there (or nothing): re-send the SAME save, and say so (3)
      const w = await persistLastScreen(held.last)
      restoreNotes.set(id, w?.ok ? RESAVED_NOTE : NOT_RESAVED_NOTE)
      return { ...held.last, conversation: id }
    }
    // (2): the server's copy changed since this session last saw it: a newer screen saved elsewhere wins, never overwritten
    unsaved.delete(id)
    restoreNotes.set(id, NEWER_ELSEWHERE_NOTE)
  }
  // TERM-033: a failed read is logged, and it is NOT "no last screen": the refinement says it couldn't read it and offers
  // a retry (LAST_SCREEN_UNREAD); the next refinement reads again
  if (!r?.ok) { console.warn(`[uct-agent] screener: this chat's last screen could not be read back (${r?.status ? `HTTP ${r.status}` : r?.error || 'error'})`); return LAST_SCREEN_FAILED }
  const v = r && r.ok ? r.data?.value : null
  known.set(id, fpOf(v))
  if (!v || typeof v !== 'object' || !v.spec || !Array.isArray(v.spec.filters)) return null
  return { spec: { filters: v.spec.filters, post: Array.isArray(v.spec.post) ? v.spec.post : [], sort: v.spec.sort || null,
    ...(v.spec.logic ? { logic: v.spec.logic } : {}), ...(v.spec.rank ? { rank: v.spec.rank } : {}) },
    name: v.name || null, savedId: v.savedId || null, total: Number.isFinite(v.total) ? v.total : 0, asOf: v.asOf || null,
    live: null, symbols: Array.isArray(v.symbols) ? v.symbols : [], ms: 0, restored: true, conversation: id }
}
export const LAST_SCREEN_UNREAD = "I couldn't read this chat's last screen back from UCT just now, so I didn't narrow anything. Say “try again” and I'll read it again, or run the screen again first."
export const NO_LAST_SCREEN = "Which screen should I narrow? Run one first, e.g. “stocks above their 20-day EMA with volume at least twice average”."
