// ── M1 PR1 · THE REQUEST LEDGER (shadow only; design C:/w/M1-DESIGN-2026-11-28.md §1.2, AUDIT signature S1–S10) ──────────
//
// ONE ROW PER MEMBER ACTION. A row opens beside trace.turnStart (a typed send, a click through `exclusive`, or an entry
// wrapped by ledgerEntry: dismiss, a pending-task pick, the indicator doors) and closes in the same request's finally.
// Every line pushed and every outcome recorded while it is open is attributed to it (census), and to one of its steps.
//
//   mode     decided ONCE, at open: ledgerMode() (flag.js) — min(browser key, server config); off / shadow / on (ON-2)
//   off      ledgerFor() returns NOOP: frozen, every method returns undefined, nothing is read or written. No tag is set,
//            no line is added, no field reaches a request or a record. (on2Switch.test.js + the BASE_KWARGS_SHA pin test.)
//   shadow   rows are kept in THIS browser's memory only (the last 200). Nothing the member sees changes. A content-free
//            summary of each closed row (stats.js: counts, enums, timings — never words, values or ids) is POSTed only
//            when the SERVER's config said `ledger` for this admin (S10).
//
// The member's words stay in browser memory, keyed by row id, OUTSIDE the row object: an exported row (exportRow,
// window.__uctAgentLedgerRows) carries offsets, counts, enums and ids only, and validates against row.schema.json.

import { STEP_TAG, LEDGER_METHODS, PATH_TAGS, NOTE_KINDS } from './types'
import { OUTCOME_MAP, ENVELOPE_MAP, PUSH_ROLE_MAP, ACCOUNTING_KINDS, outcomeOf } from './outcomes'
import { ledgerMode, serverLedgerMode } from './flag'
import { currentTurnId, turnOutputMs, turnMarkMs } from '../trace'
import { TARGET_KINDS, TARGET_METHODS } from './types'
import { sendStats } from './stats'

const KEEP = 200
const RANK = { done: 0, asked: 1, unsupported: 2, refused: 3 }
const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now())

const state = {
  open: null,          // the open row
  depth: 0,            // nested opens (an entry inside an entry: a pending-task pick that calls send)
  rows: [],            // newest last, ≤ KEEP
  orphans: 0,          // pushes / records while NO row was open (the route census requires 0; AUDIT: 0 before any `on`)
  targetChecks: null,  // PR2a: per-step target verdicts, counted for the shadow report (freshTargetChecks)
  afterAbandon: 0,     // events whose row is no longer held (a reset, clear()): an ABANDONED owner's, or a closed row's own tail (explained, not orphans)
  droppedTail: false,  // (per event) target() found the event to be a dropped closed row's own tail: orphan() explains it
  abandonedRows: 0,    // rows closed as abandoned (an owner unmounted, or a test ended, while the row was open)
  slot: null,          // the owner slot of the call in progress (views swap it in: see view())
  orphanKinds: {},
  annotateDropped: 0,
  timings: [],         // the ledger's own µs per closed row (the < 2 ms p95 budget; the census report reads it)  // facts annotate() dropped (not a listed key / not a closed value): AUDIT rev 3
  unmapped: 0,         // record kinds with no OUTCOME_MAP key at run time (the kind census makes this 0 statically)
  lateTarget: null,    // the closed row a late event is appending to (this tick only)
  seq: 0,
}
const freshTargetChecks = () => ({ calls: 0, judged: 0, ok: 0, decline: 0, failed: 0, uncoveredWrite: 0, T1: {}, T2: {}, T3: {}, byPath: {}, items: 0, itemsRejected: 0, readerItems: 0, readerItemsRejected: 0 })
state.targetChecks = freshTargetChecks()
const copyChecks = (t) => ({ ...t, T1: { ...t.T1 }, T2: { ...t.T2 }, T3: { ...t.T3 }, byPath: { ...t.byPath } })
const priv = new WeakMap()      // row → { current, executing, auto, entered, stopped, evidence, sig, side, t0, us }
const texts = new Map()         // row id → the member's words (browser memory only; never exported, never sent)

// ── NOOP: the off ledger. Frozen; every method returns undefined and touches nothing (S1). ────────────────────────────
const noop = () => undefined
export const NOOP = Object.freeze(Object.assign(Object.create(null), { mode: 'off', on: false },
  Object.fromEntries(LEDGER_METHODS.map(m => [m, noop]))))

// ── helpers ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** FNV-1a 32-bit of the words, as 8 hex chars: lets a harness match a row to its message without the row holding it. */
export function hash32(s) {
  let h = 0x811c9dc5
  const t = String(s ?? '')
  for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h.toString(16).padStart(8, '0')
}
const newRowId = () => {
  state.seq += 1
  try { if (globalThis.crypto?.randomUUID) return `r-${globalThis.crypto.randomUUID()}` } catch { /* fall through */ }
  return `r-${Date.now().toString(36)}-${state.seq}`
}
const rowById = (id) => (state.open?.id === id ? state.open : state.rows.find(r => r.id === id) || null)
// (AUDIT-1 gate, #4116) a row an owner's slot points at is held by IDENTITY (the row object), never looked up by id: ids are turn
// ids, and a later row may carry the SAME turn id once the first is no longer held (a reset, clear()), so a lookup by id would
// hand an abandoned owner's late tail to that NEW row. Still held = the open row or one of the kept rows; else it was dropped.
const held = (row) => !!row && (state.open === row || state.rows.includes(row))
// a turn id an owner's slot still answers for (its OPEN row — another owner's clear() may have dropped it from the kept rows —, its
// abandoned row, or the row whose async tail it still accepts): never reused for a new row
const slotHoldsTurn = (tid) => { for (const sl of slots.values()) if (sl.open?.id === tid || sl.lastRowRef?.id === tid || sl.lastClosedRef?.id === tid) return true; return false }
const clickKind = (entry) => (entry === 'undo' ? 'undo' : entry === 'openChart' ? 'write' : 'control')
/** An op's identity across a JSON round trip / structuredClone (S7): action, target, args — the tag itself is dropped there. */
export function sigOf(op) {
  try { return `${String(op?.action ?? '')}|${String(op?.target ?? '')}|${JSON.stringify(op?.args ?? null)}` } catch { return null }
}

function addStep(row, seed) {
  const id = `s${row.steps.length + 1}`
  const step = {
    id, kind: seed?.kind || 'write', span: seed?.span ?? null, spanSource: seed?.spanSource || 'none',
    actions: Array.isArray(seed?.actions) ? seed.actions.filter(a => typeof a === 'string').slice(0, 16) : [],
    targets: [], depends_on: cleanDeps(seed?.depends_on), status: 'planned',
    ...(seed?.parent && row.steps.some(s => s.id === seed.parent) ? { parent: seed.parent } : {}),
  }
  row.steps.push(step)
  priv.get(row).evidence.set(id, [])
  return step
}
function defaultStep(row) {
  const p = priv.get(row)
  // (PR1 rule, rev 4) with no step entered, an event is the request's as a whole: the automatic whole-message step when there
  // is one (it is the parent of every step seeded after it), else the step entered last, else the first
  if (row.steps.length) return row.steps.find(s => s.id === p.auto) || row.steps.find(s => s.id === p.lastEntered) || row.steps[0]
  const len = texts.get(row.id)?.length ?? 0
  const s = row.entry === 'send' ? addStep(row, { kind: 'write', span: { start: 0, end: len }, spanSource: 'whole' })
    : addStep(row, { kind: clickKind(row.entry), span: null, spanSource: 'click' })
  p.auto = s.id
  return s
}
function stepsFor(row) {
  const p = priv.get(row)
  if (Array.isArray(p.current)) return p.current
  if (p.current) return [p.current]
  if (p.executing?.length) return p.executing
  return [defaultStep(row).id]
}
function addEvidence(row, ev) {
  const p = priv.get(row)
  for (const id of stepsFor(row)) {
    if (!p.evidence.has(id)) continue
    p.evidence.get(id).push(ev)
  }
}
function addPath(row, path) {
  if (PATH_TAGS.includes(path) && !row.paths.includes(path)) row.paths.push(path)
}
function tagOf(op) {
  if (!op || typeof op !== 'object') return null
  const t = op[STEP_TAG]
  if (t) return t
  for (const r of [state.open, ...state.rows.slice().reverse()]) {
    const p = r && priv.get(r)
    if (!p) continue
    if (p.side.has(op)) return p.side.get(op)
    const s = sigOf(op)
    if (s && p.sig.has(s)) { const hit = p.sig.get(s); if (hit !== 'ambiguous') return hit }
  }
  return null
}
function noteResume(row, tag) {
  if (!tag || tag.row === row.id) return
  if (!row.resumes) row.resumes = { row: tag.row, steps: [] }
  if (row.resumes.row === tag.row && !row.resumes.steps.includes(tag.step)) row.resumes.steps.push(tag.step)
}

/** Recompute every step's outcome from its evidence (pure over the row's private evidence; re-run by late events). */
function finalize(row) {
  const p = priv.get(row)
  const counts = { done: 0, asked: 0, refused: 0, unsupported: 0 }
  for (const step of row.steps) {
    const ev = p.evidence.get(step.id) || []
    // (AUDIT rev 2: an accounting-assigned outcome joins the evidence and the WORST still wins — assign() can only move a
    //  step toward not-done; a step with no evidence of its own takes the assigned outcome)
    const strong = ev.filter(e => e.src !== 'push')
    const use = strong.length ? strong : ev
    let pick = null
    for (const e of use) if (!pick || RANK[e.outcome] > RANK[pick.outcome]) pick = e
    if (!pick && p.stopped && !p.entered.has(step.id) && step.id !== p.auto) pick = { outcome: 'refused', cause: 'stopped' }
    const kinds = [...new Set(ev.filter(e => e.kind).map(e => e.kind))]
    if (pick) {
      step.outcome = { outcome: pick.outcome, cause: pick.cause, kinds }
      counts[pick.outcome] += 1
    } else delete step.outcome
    if (ev.some(e => e.saved === false)) step.saved = false
    else delete step.saved
    step.status = step.outcome?.outcome === 'asked' && !p.resolved?.has(step.id) ? 'waiting' : 'terminal'
  }
  // (rev 4) a parent with no evidence of its own (the whole-message step, a study op) takes the WORST of its children's outcomes
  for (const step of [...row.steps].reverse()) {
    if (step.outcome) continue
    const kids = row.steps.filter(s => s.parent === step.id && s.outcome)
    if (!kids.length) continue
    let pick = null
    for (const k of kids) if (!pick || RANK[k.outcome.outcome] > RANK[pick.outcome]) pick = k.outcome
    step.outcome = { outcome: pick.outcome, cause: pick.cause, kinds: [] }
    counts[pick.outcome] += 1
    step.status = pick.outcome === 'asked' && !p.resolved?.has(step.id) ? 'waiting' : 'terminal'
  }
  const seen = Object.entries(counts).filter(([, n]) => n > 0).map(([k]) => k)
  if (seen.length) row.final = { outcome: seen.length === 1 ? seen[0] : 'partial', counts }
  else delete row.final
}
/** The row as it may leave this module: no words, no evidence, no private state (row.schema.json). */
export function exportRow(row) {
  return {
    v: 1, id: row.id, mode: row.mode, entry: row.entry, at: row.at,
    message: row.message ? { len: row.message.len, h: row.message.h } : null,
    paths: [...row.paths],
    ...(row.resumes ? { resumes: { row: row.resumes.row, steps: [...row.resumes.steps] } } : {}),
    steps: row.steps.map(s => ({
      id: s.id, kind: s.kind, span: s.span ? { start: s.span.start, end: s.span.end } : null, spanSource: s.spanSource,
      actions: [...s.actions], targets: (s.targets || []).map(t => ({ ...t })), depends_on: (s.depends_on || []).map(d => ({ ...d, ...(d.projection ? { projection: { ...d.projection } } : {}) })), status: s.status,
      ...(s.verify ? { verify: { ...s.verify } } : {}),
      ...(s.outcome ? { outcome: { outcome: s.outcome.outcome, cause: s.outcome.cause, kinds: [...s.outcome.kinds] } } : {}),
      ...(s.saved === false ? { saved: false } : {}),
      ...(s.parent ? { parent: s.parent } : {}),
    })),
    remainder: [],
    census: { pushes: { ...row.census.pushes }, records: { ...row.census.records }, unattributed: row.census.unattributed, late: row.census.late },
    ...(row.final ? { final: { outcome: row.final.outcome, counts: { ...row.final.counts } } } : {}),
    closed: row.closed,
  }
}

function keep(row) {
  state.rows.push(row)
  while (state.rows.length > KEEP) texts.delete(state.rows.shift().id)
}
function newRow(entry, message, mode) {
  // (the turn id, unless a row already has it: a turn an unmounted owner left open is still trace's current turn)
  const tid = currentTurnId()
  const id = tid && !rowById(tid) && !slotHoldsTurn(tid) ? tid : newRowId()
  const row = {
    v: 1, id, mode, entry, at: Date.now(),
    message: message == null ? null : { len: String(message).length, h: hash32(message) },
    paths: [], steps: [], remainder: [], census: { pushes: {}, records: {}, unattributed: 0, late: 0 }, closed: false,
  }
  priv.set(row, { current: null, lastEntered: null, executing: null, auto: null, entered: new Set(), stopped: false,
    evidence: new Map(), sig: new Map(), side: new WeakMap(), t0: now(), us: 0, resolved: null, claimed: new Map() })
  if (message != null) texts.set(id, String(message))
  return row
}
function purge() {
  state.rows.length = 0
  texts.clear()
  state.lateTarget = null
}
// (AUDIT, follow-up CHANGES) the tail is BOUND to the closed row's own request, never open-ended:
//   the row had a turn   → only an event of THAT turn (currentTurnId() === the turn the row closed in) is its late event
//   the row had no turn  → (dismiss / a door / a pending pick are not clicks through `exclusive`: no trace turn exists, so
//                           there is no id to match) only a turn-less event within TAIL_MS of the close
// anything else — another turn, an idle panel minutes later — stays an ORPHAN
export const TAIL_MS = 2000
function tailOf(sl) {
  const tid = currentTurnId()
  if (sl.lastClosedTurn) return tid === sl.lastClosedTurn
  return !tid && Date.now() - sl.lastClosedAt <= TAIL_MS
}
// a LATE event on a closed row is counted, but only a real fault may change what its steps came to (never a flip of a done step)
const LATE_FAULT_KINDS = new Set(['failed', 'applied-unsaved', 'save-late'])

/** The row a funnel event lands on: a late event's row this tick, else the open row, else (an owner that unmounted
 *  mid-turn: its turn still runs) that owner's abandoned row, as a late event. */
function target() {
  state.droppedTail = false
  if (state.lateTarget) return rowById(state.lateTarget)
  if (state.open) return state.open
  const sl = state.slot
  if (sl?.abandoned && sl.lastRowRef) { const r = sl.lastRowRef; if (held(r)) { r.census.late += 1; return r } }
  // (follow-up, AUDIT 2b) the owner's row CLOSED and its request left an async tail (dismiss's un-awaited read-back of a step
  // plan): until that owner opens its next row, what it still says is that row's — a late event, never an orphan
  if (sl?.lastClosedRef && tailOf(sl)) {
    const r = sl.lastClosedRef
    if (held(r)) { r.census.late += 1; return r }
    // (AUDIT-2, #4119) the closed row was DROPPED (another panel's clear(), a reset) while its own tail was in flight: the event
    // is that row's — EXPLAINED like an abandoned owner's tail after its row was dropped, never an orphan and never another row
    state.droppedTail = true
  }
  return null
}
function orphan(what) {
  // the abandoned row, or a closed row whose own tail this is, is no longer held (a reset, clear()): explained, never an orphan
  if (state.slot?.abandoned || state.droppedTail) { state.droppedTail = false; state.afterAbandon += 1; return }
  state.orphans += 1
  state.orphanKinds[what] = (state.orphanKinds[what] || 0) + 1
}
// a click that continues an earlier row (Apply, Cancel, a pick): the newest earlier row with a step still waiting
function waitingRow(exceptId) {
  for (let i = state.rows.length - 1; i >= 0; i--) {
    const r = state.rows[i]
    if (r.id !== exceptId && r.closed && r.steps.some(s => s.status === 'waiting')) return r
  }
  return null
}

// (AUDIT rev 3) annotate keeps ONLY the listed keys, each a closed enum, a boolean, a step id or a context-ref-shaped ref;
// anything else is dropped and counted (ledgerCensus().annotateDropped)
const REF = /^[a-z][a-z0-9_-]{0,31}$/
const DEP_FIELDS = ['chart', 'indicator', 'result', 'done']
/** DepRef[] kept closed: { step, field, projection?: { top?, column? } } (IC-8). Anything else is dropped. */
function cleanDeps(ds) {
  if (!Array.isArray(ds)) return []
  return ds.slice(0, 16).filter(d => d && /^s[0-9]{1,3}$/.test(String(d.step)) && DEP_FIELDS.includes(d.field)).map((d) => {
    const pr = d.projection && typeof d.projection === 'object' ? d.projection : null
    const projection = pr ? { ...(Number.isInteger(pr.top) && pr.top >= 0 && pr.top <= 1000 ? { top: pr.top } : {}), ...(typeof pr.column === 'string' && REF.test(pr.column) ? { column: pr.column } : {}) } : null
    return { step: String(d.step), field: d.field, ...(projection && Object.keys(projection).length ? { projection } : {}) }
  })
}
const STEP_ID = /^s[0-9]{1,3}$/
const T_KEYS = ['kind', 'ref', 'method']
// (M1 PR2a) the step checker's TargetRef (types.js) carries reader-only structure the row never stores — antecedent / set /
// claimedBy, and a quote the reader leaves null. checkTargets projects exactly those off before annotate, so annotateDropped
// stays what it is for: garbage. A quote that is NOT null (words), or any other extra key, still reaches cleanTargets and counts.
const READER_ONLY = ['antecedent', 'set', 'claimedBy']
const rowTarget = (t) => (t && typeof t === 'object' && !Array.isArray(t)
  ? Object.fromEntries(Object.entries(t).filter(([k, v]) => !READER_ONLY.includes(k) && !(k === 'quote' && v === null)))
  : t)
const V_KEYS = ['step', 'checked', 'inPlace', 'onTarget', 'saved', 'supersededBy', 'late']
const dropped = (n = 1) => { state.annotateDropped += n }
function cleanTargets(ts) {
  const out = []
  for (const t of ts.slice(0, 16)) {
    const ok = t && typeof t === 'object' && !Array.isArray(t) && TARGET_KINDS.includes(t.kind) && TARGET_METHODS.includes(t.method)
      && (t.ref == null || (typeof t.ref === 'string' && REF.test(t.ref)))
    if (!ok) { dropped(); continue }
    const extra = Object.keys(t).filter(k => !T_KEYS.includes(k)).length
    if (extra) dropped(extra)
    out.push({ kind: t.kind, ref: t.ref ?? null, method: t.method })
  }
  if (ts.length > 16) dropped(ts.length - 16)
  return out
}
function cleanVerify(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || typeof v.checked !== 'boolean' || typeof v.inPlace !== 'boolean'
    || typeof v.onTarget !== 'boolean' || !['yes', 'no', 'unknown'].includes(v.saved)) { dropped(); return null }
  const extra = Object.keys(v).filter(k => !V_KEYS.includes(k)).length
  if (extra) dropped(extra)
  if (v.supersededBy != null && !(typeof v.supersededBy === 'string' && STEP_ID.test(v.supersededBy))) dropped()
  if (v.late != null && v.late !== 'fault' && v.late !== 'save') dropped()
  return { checked: v.checked, inPlace: v.inPlace, onTarget: v.onTarget, saved: v.saved,
    ...(typeof v.supersededBy === 'string' && STEP_ID.test(v.supersededBy) ? { supersededBy: v.supersededBy } : {}),
    ...(v.late === 'fault' || v.late === 'save' ? { late: v.late } : {}) }
}

// ── the live ledger (shadow) ─────────────────────────────────────────────────────────────────────────────────────
const live = {
  open(entry, message, opts) {
    if (state.slot?.abandoned) return                     // an unmounted owner opens nothing (its turn's events are late)
    if (state.open) { state.depth += 1; return }
    const mode = ledgerMode()
    if (mode === 'off') { purge(); return }
    const row = newRow(entry, message, mode)
    if (opts?.resumes?.row) row.resumes = { row: String(opts.resumes.row), steps: (opts.resumes.steps || []).map(String) }
    else if (['approve', 'dismiss', 'choice'].includes(entry)) {
      const w = waitingRow(row.id)
      if (w) row.resumes = { row: w.id, steps: w.steps.filter(s => s.status === 'waiting').map(s => s.id) }
    }
    if (entry !== 'send') defaultStep(row)
    state.open = row
    if (state.slot) state.slot.lastClosedRef = null
    state.depth = 1
    keep(row)
  },
  close() {
    const row = state.open
    if (!row) return null
    if (state.depth > 1) { state.depth -= 1; return null }
    if (!row.steps.length) defaultStep(row)          // every row has a step: one nothing was said on is unaccounted
    finalize(row)
    row.closed = true
    state.open = null
    state.depth = 0
    if (state.slot) {                                // its async tail (this request's own, bound: tailOf) lands here, late
      state.slot.lastClosedRef = row
      state.slot.lastClosedTurn = currentTurnId()
      state.slot.lastClosedAt = Date.now()
    }
    // the asked steps of the row this one continued are settled by it (they stay "asked" in their own row's account)
    if (row.resumes) {
      const r0 = rowById(row.resumes.row)
      const p0 = r0 && priv.get(r0)
      if (p0) { p0.resolved = new Set([...(p0.resolved || []), ...row.resumes.steps]); finalize(r0) }
    }
    const out = exportRow(row)
    state.timings.push(priv.get(row).us)
    if (state.timings.length > 5000) state.timings.shift()
    if (serverLedgerMode() !== 'off') sendStats(out, { elapsedMs: now() - priv.get(row).t0, ledgerUs: priv.get(row).us, outputMs: turnOutputMs(), visibleMs: turnMarkMs('commit:end'), verifiedMs: turnMarkMs('verify:end') })
    return out
  },
  busy(entry, message) {
    if (entry === 'send' && !String(message ?? '').trim()) return       // an empty message is no request: no row
    const mode = state.open?.mode || ledgerMode()
    if (mode === 'off') return
    const row = newRow('busy', entry === 'send' ? String(message) : null, mode)
    defaultStep(row)
    const s = row.steps[0]
    s.kind = 'control'
    priv.get(row).evidence.get(s.id).push({ src: 'note', outcome: 'refused', cause: 'busy' })
    addPath(row, entry === 'send' ? 'local' : 'card')
    finalize(row)
    row.closed = true
    keep(row)
  },
  rowId() { return state.open?.id ?? null },
  // ── an owner (one useAgent) unmounted while its request ran: the row is CLOSED as abandoned — every step with no outcome
  // ends refused/abandoned — never left open; what that turn still says lands on it as late events (AUDIT 11-29)
  abandon() {
    const sl = state.slot
    if (!sl) return
    sl.abandoned = true
    const row = state.open
    if (!row) return
    const p = priv.get(row)
    if (!row.steps.length) defaultStep(row)
    finalize(row)
    for (const st of row.steps) if (!st.outcome) p.evidence.get(st.id).push({ src: 'note', kind: 'abandoned', outcome: 'refused', cause: 'abandoned' })
    finalize(row)
    row.closed = true
    sl.lastRowRef = row
    state.open = null
    state.depth = 0
    state.abandonedRows += 1
  },
  attach() { if (state.slot) state.slot.abandoned = false },   // (re)mounted: React StrictMode runs cleanup + setup once
  late(rowId, event) {
    const row = rowId ? rowById(rowId) : null
    if (!row) return
    row.census.late += 1
    if (event?.kind) {
      const m = outcomeOf({ outcomeData: event })
      row.census.records[event.kind] = (row.census.records[event.kind] || 0) + 1
      if (m) {
        // a late save settles the steps that committed in that row; a late fault takes the success back
        const p = priv.get(row)
        for (const s of row.steps) {
          const ev = p.evidence.get(s.id) || []
          if (ev.some(e => e.outcome === 'done' && e.cause === 'applied')) ev.push({ src: 'record', kind: event.kind, ...m })
        }
      }
    }
    if (state.lateTarget !== row.id) {
      state.lateTarget = row.id
      const settle = () => { if (state.lateTarget === row.id) state.lateTarget = null; finalize(row) }
      try { queueMicrotask(settle) } catch { Promise.resolve().then(settle) }
    }
    finalize(row)
    // PR4: the verifier hears the late event (event undefined = a chart fault), synchronously; what it returns is recorded on
    // that closed row (annotate's rules) — never a tick, never a receipt patch here
    const vs = ext.verifier?.late ? ext.verifier.late(exportRow(row), event) : null
    if (Array.isArray(vs)) { for (const v of vs) live.annotate(v?.step, { verify: v }); finalize(row) }
  },
  clear() {
    const open = state.open
    for (const r of state.rows) if (r !== open) texts.delete(r.id)
    state.rows = open ? [open] : []
    state.lateTarget = null
  },
  onPush(item) {
    const row = target()
    const role = String(item?.role || 'none')
    if (!row) { if (ledgerMode() !== 'off') orphan(`push:${role}`); return }
    row.census.pushes[role] = (row.census.pushes[role] || 0) + 1
    if (role === 'error') addPath(row, 'error')
    const m = PUSH_ROLE_MAP[role]
    if (m && !row.closed) addEvidence(row, { src: 'push', outcome: m.outcome, cause: m.cause, ...(item?.unsaved ? { saved: false } : {}) })
  },
  onRecord(body) {
    const row = target()
    const kind = String(body?.outcomeData?.kind || '(none)')
    if (!row) { if (ledgerMode() !== 'off') orphan(`record:${kind}`); return }
    row.census.records[kind] = (row.census.records[kind] || 0) + 1
    const t = body?.telemetry
    if (t?.path) addPath(row, String(t.path))
    if (t?.undo) addPath(row, 'undo')
    const m = outcomeOf(body)
    if (!m) { if (kind !== '(none)') state.unmapped += 1; return }
    if (m.stop) { priv.get(row).stopped = true; return }
    if (row.closed && !LATE_FAULT_KINDS.has(kind)) return            // late, not a fault: counted above, the outcome stands
    addEvidence(row, { src: 'record', kind, outcome: m.outcome, cause: m.cause, ...(m.saved === false ? { saved: false } : {}) })
    if (row.closed) finalize(row)
  },
  onEnvelope(env, path, refMap) {
    const row = state.open
    if (!row) return
    addPath(row, path || 'model')
    const m = ENVELOPE_MAP[env?.disposition]
    if (m) addEvidence(row, { src: 'envelope', outcome: m.outcome, cause: m.cause })
    // PR2b: the model's step items (only an `on` request: the listed admin, env on — ON-2): each becomes a step (source 1),
    // its ops tagged to it, its claimed targets kept for T2. Items that fail the checks → none: the derived steps, as before.
    if (!Array.isArray(env?.items) || !ext.items?.steps) return
    let got = null
    try { got = ext.items.steps(env, texts.get(row.id) ?? '', refMap || {}) } catch { got = null }
    if (!got) { state.targetChecks.itemsRejected += 1; return }
    state.targetChecks.items += 1
    const ids = live.seed(got.seeds)
    got.ops.forEach((idx, k) => { if (ids[k]) live.tag(idx.map(i => env.ops[i]).filter(o => o && typeof o === 'object'), ids[k]) })
    got.claimed.forEach((c, k) => { if (ids[k] && c.length) priv.get(row).claimed.set(ids[k], c) })
  },
  onPath(path, ops) {
    const row = state.open
    if (!row) return
    addPath(row, path)
    if (!Array.isArray(ops)) return
    const mine = []
    for (const op of ops) {
      const t = tagOf(op)
      if (!t) continue
      if (t.row !== row.id) { noteResume(row, t); continue }
      if (!mine.includes(t.step)) mine.push(t.step)
    }
    priv.get(row).executing = mine.length ? mine : null
  },
  note(kind) {
    const row = state.open
    const m = NOTE_KINDS.includes(kind) ? OUTCOME_MAP[kind] : null
    if (!row || !m) return
    addEvidence(row, { src: 'note', kind, outcome: m.outcome, cause: m.cause })
  },
  seed(seeds, ops) {
    const row = state.open
    if (!row || !Array.isArray(seeds) || !seeds.length) return []
    const p = priv.get(row)
    // (rev 4) the automatic whole-message step is KEPT: every step seeded after it is its child (unless the seed names its own
    // parent); with no evidence of its own it takes the worst of its children's outcomes (finalize)
    const len = texts.get(row.id)?.length ?? 0
    // (rev 5) a DepRef inside ONE seed() call may name a SIBLING by its index, { sibling: i, field } — resolved to that
    // sibling's id here (the ids exist only once seeded); anything that resolves to no earlier sibling is dropped
    const base = row.steps.length
    const sib = (d) => (d && Number.isInteger(d.sibling) && d.sibling >= 0 && d.sibling < seeds.length ? { ...d, step: `s${base + d.sibling + 1}`, sibling: undefined } : d)
    const ids = seeds.map((s01, k) => {
      const s00 = Array.isArray(s01?.depends_on) ? { ...s01, depends_on: s01.depends_on.filter(d => !(d && Number.isInteger(d.sibling) && d.sibling >= k)).map(sib) } : s01
      const s0 = p.auto && !s00?.parent ? { ...s00, parent: p.auto } : s00
      // a span outside the words this row holds is no span of them: the whole message, derived
      const bad = s0?.span && !(Number.isInteger(s0.span.start) && Number.isInteger(s0.span.end) && s0.span.start >= 0 && s0.span.end <= len && s0.span.start <= s0.span.end)
      if (bad) return addStep(row, { ...s0, span: { start: 0, end: len }, spanSource: 'derived' }).id
      // (IC-5) a child with no span of its own inherits its parent's
      const par = s0?.parent ? row.steps.find(x => x.id === s0.parent) : null
      if (s0?.span == null && par) return addStep(row, { ...s0, span: par.span ? { ...par.span } : null }).id
      if (s0?.span == null && s0?.spanSource !== 'click') return addStep(row, { ...s0, span: { start: 0, end: len } }).id
      return addStep(row, s0).id
    })
    if (Array.isArray(ops)) ops.forEach((op, i) => { if (ids[i] && op && typeof op === 'object') live.tag([op], ids[i]) })
    return ids
  },
  enter(step) {
    const row = state.open
    if (!row) return
    const p = priv.get(row)
    if (step == null) { p.current = null; p.executing = null; return }      // back to the request as a whole
    if (Array.isArray(step)) {
      const ids = step.filter(id => row.steps.some(x => x.id === id))
      p.current = ids.length ? ids : null
      for (const id of ids) { p.entered.add(id); row.steps.find(x => x.id === id).status = 'running' }
      return
    }
    const s = row.steps.find(x => x.id === step)
    if (!s) return
    p.current = s.id
    p.lastEntered = s.id
    p.entered.add(s.id)
    s.status = 'running'
  },
  tag(ops, step) {
    const row = state.open
    if (!row || !Array.isArray(ops)) return ops
    const p = priv.get(row)
    const sid = step ?? p.current ?? defaultStep(row).id
    const s = row.steps.find(x => x.id === sid)
    for (const op of ops) {
      if (!op || typeof op !== 'object') continue
      const had = tagOf(op)
      if (had && had.row !== row.id) { noteResume(row, had); continue }
      if (op[STEP_TAG]) continue
      const t = Object.freeze({ row: row.id, step: sid })
      try { op[STEP_TAG] = t } catch { /* frozen op */ }
      if (op[STEP_TAG] !== t) p.side.set(op, t)
      const g = sigOf(op)
      if (g) p.sig.set(g, p.sig.has(g) && p.sig.get(g).step !== sid ? 'ambiguous' : t)
      if (s && typeof op.action === 'string' && !s.actions.includes(op.action) && s.actions.length < 16) s.actions.push(op.action.slice(0, 60))
    }
    return ops
  },
  stepOf(op) { return tagOf(op)?.step ?? null },
  current() {
    const c = state.open ? priv.get(state.open).current : null
    return Array.isArray(c) ? c[0] ?? null : c
  },
  annotate(step, facts) {
    const row = state.open || (state.lateTarget ? rowById(state.lateTarget) : null)
    const s = row?.steps.find(x => x.id === step)
    if (!s || !facts || typeof facts !== 'object' || Array.isArray(facts)) { dropped(); return }
    const extra = Object.keys(facts).filter(k => k !== 'targets' && k !== 'verify').length
    if (extra) dropped(extra)
    if (facts.targets != null) { if (Array.isArray(facts.targets)) s.targets = cleanTargets(facts.targets); else dropped() }
    if (facts.verify != null) { const v = cleanVerify(facts.verify); if (v) s.verify = v }
  },
  assign(step, kind) {
    const row = state.open
    const m = OUTCOME_MAP[kind]
    const p = row && priv.get(row)
    if (!m || !p?.evidence.has(step) || !ACCOUNTING_KINDS.includes(kind)) return
    const ev = p.evidence.get(step)
    // done only for a step whose OWN recorded evidence is a noop (never a refused / failed / asked step made done)
    if (m.outcome === 'done' && !(ev.some(e => e.src === 'record' && (e.kind === 'noop' || e.kind === 'nothing-pending')) && ev.every(e => e.outcome === 'done'))) return
    ev.push({ src: 'accounting', kind, outcome: m.outcome, cause: m.cause, ...(m.saved === false ? { saved: false } : {}) })
  },
  // ── PR2–PR4: stubs (frozen names; each later PR implements its own, AUDIT-signed) ──
  // PR2a: the per-step target check (ledger/targetCheck.js registers it). It grounds each step's words, fills step.targets
  // (content-free), counts T1 / T2 / T3 for the shadow report — and returns the verdict ONLY under `on` (listed admin + env on):
  // in shadow it never changes what the member sees or what runs.
  checkTargets(ops, ctx) {
    const row = state.open
    if (!row || !ext.targets?.check || !Array.isArray(ops) || !ops.length) return null
    const own = (op) => { const t = tagOf(op); return t && t.row === row.id ? t.step : null }
    let res = null
    const cur = (() => { const c = priv.get(row).current; return Array.isArray(c) ? c[0] ?? null : c })()   // the step a loop entered
    const claimedOf = (sid) => priv.get(row).claimed.get(sid) || null                   // PR2b: the model's claimed targets (T2)
    try { res = ext.targets.check(peekRow(), ops, ctx || {}, { words: texts.get(row.id) ?? '', stepOf: own, current: cur, claimedOf }) } catch { res = { failed: true } }
    const tc = state.targetChecks
    tc.calls += 1
    if (!res || res.failed) { tc.failed += 1; return null }
    const path = String(ctx?.path || 'none')
    tc.byPath[path] = (tc.byPath[path] || 0) + 1
    // (AUDIT-1 + AUDIT-2 ruling (b), 11-29) DERIVED steps (a legacy model plan with no step of its own) stay INSIDE the check: they
    // drive T1 / T2 / T3 and the verdict, and are NEVER added to the row — its step set stays the one the request itself declared
    // (PR3's accounting reads those). A derived write clause no plan op landed on is counted, content-free.
    tc.uncoveredWrite += Number(res.uncoveredWrite) || 0
    if (res.reader === 'used') tc.readerItems += 1                       // (fix A) the instant reader's own per-clause items
    else if (res.reader === 'rejected') tc.readerItemsRejected += 1
    for (const [sid, targets] of res.targets || []) live.annotate(sid, { targets: Array.isArray(targets) ? targets.map(rowTarget) : targets })
    const h = res.hits || {}
    if (res.judged) tc.judged += 1
    for (const k of ['T1', 'T2', 'T3']) if (h[k]) { tc[k][h[k]] = (tc[k][h[k]] || 0) + 1 }
    if (res.verdict?.ok) tc.ok += 1
    if (res.verdict?.decline) tc.decline += 1
    return row.mode === 'on' ? res.verdict ?? null : null
  },
  canRun(step) { return ext.accounting?.canRun ? ext.accounting.canRun(peekRow(), step) ?? null : null },
  accounting() { return state.depth === 1 && ext.accounting?.accounting ? ext.accounting.accounting(peekRow()) ?? null : null },
  remainder(ctx) { return ext.accounting?.remainder ? ext.accounting.remainder(peekRow(), ctx, _wordsOf(state.open?.id)) ?? null : null },
  onLanded(item) { return ext.verifier?.onLanded ? ext.verifier.onLanded(peekRow(), item) : undefined },
  commitHooks() { return ext.verifier?.commitHooks ? ext.verifier.commitHooks(peekRow()) ?? undefined : undefined },
  verify(host) {
    if (!(state.depth === 1 && ext.verifier?.verify)) return null
    const got = ext.verifier.verify(peekRow(), host)
    if (!got) return null
    const apply = (vs) => { for (const v of Array.isArray(vs) ? vs : []) live.annotate(v?.step, { verify: v }); return vs }
    // a plain answer (shadow) is recorded NOW and nothing is returned: no tick before the lock opens (P1 in shadow too)
    if (typeof got.then !== 'function') { apply(got); return null }
    // what the verifier returns is RECORDED on the steps, content-free (annotate's rules). In shadow that is all: no outcome
    // changes and no receipt is patched (AUDIT rev 3: applying a verification to what the member sees is `on` only, PR4)
    const sl = state.slot
    return got.then((vs) => withSlot(sl, () => apply(vs)))        // (later: on this owner's row, not whoever is open then)
  },
}

// ── extension points for PR3 / PR4 (no edit of this file needed): registered implementations get the open row as
// peekRow() exports it — settled first (finalize), content-free, a copy — and decide with their own logic; an outcome
// they decide goes back through assign(step, kind). Nothing is registered in PR1: every one of these stays a stub.
const ext = { accounting: null, verifier: null, targets: null, items: null }
export function registerTargets(impl) { ext.targets = impl || null }
export function registerItems(impl) { ext.items = impl || null }
export function registerAccounting(impl) { ext.accounting = impl || null }
export function registerVerifier(impl) { ext.verifier = impl || null }
/** The open row, settled now (its steps' outcomes as they stand), exported (no words, no private state); null when none. */
export function peekRow() {
  const row = state.open
  if (!row) return null
  finalize(row)
  return exportRow(row)
}

// ── OWNERS (AUDIT 11-29): each useAgent instance owns its rows. Two panels (or a panel that unmounted mid-turn and a new one)
// never close, attribute to or reuse each other's row. A view is the ledger as one owner calls it: it swaps that owner's slot
// (its open row and depth) in for the call. Every method is timed (the < 2 ms p95 budget) and can never throw into a turn.
const DEFAULT_OWNER = Object.freeze({ name: 'default' })
const slots = new Map()          // owner → { open, depth, abandoned, lastRowRef, lastClosedRef, … }
const views = new WeakMap()      // owner → its frozen view
const slotOf = (owner) => { let sl = slots.get(owner); if (!sl) { sl = { open: null, depth: 0, abandoned: false, lastRowRef: null, lastClosedRef: null, lastClosedTurn: null, lastClosedAt: 0 }; slots.set(owner, sl) } return sl }
function view(owner) {
  let v = views.get(owner)
  if (v) return v
  v = Object.create(null)
  for (const m of LEDGER_METHODS) {
    v[m] = function timed(...args) {
      const t0 = now()
      const sl = slotOf(owner)
      const saved = [state.open, state.depth, state.slot]
      state.open = sl.open; state.depth = sl.depth; state.slot = sl
      const row = state.open
      try { return live[m](...args) } catch { return m === 'tag' ? args[0] : (m === 'stepOf' || m === 'current' || m === 'rowId' ? null : undefined) } finally {
        sl.open = state.open; sl.depth = state.depth
        const r = row || state.open
        const p = r && priv.get(r)
        if (p) p.us += Math.round((now() - t0) * 1000)
        ;[state.open, state.depth, state.slot] = saved
      }
    }
  }
  Object.defineProperty(v, 'mode', { get: () => slotOf(owner).open?.mode || ledgerMode(), enumerable: true })
  Object.defineProperty(v, 'on', { get: () => (slotOf(owner).open?.mode || ledgerMode()) === 'on', enumerable: true })   // ON-2: types.js `mode === 'on'`
  Object.freeze(v)
  views.set(owner, v)
  return v
}
const LIVE = view(DEFAULT_OWNER)
function withSlot(sl, fn) {
  const saved = [state.open, state.depth, state.slot]
  if (sl) { state.open = sl.open; state.depth = sl.depth; state.slot = sl }
  try { return fn() } finally {
    if (sl) { sl.open = state.open; sl.depth = state.depth }
    ;[state.open, state.depth, state.slot] = saved
  }
}
const anyOpen = () => { for (const sl of slots.values()) if (sl.open) return true; return false }

/** The ledger a hook site calls, as `owner` (a useAgent instance; the default owner otherwise): its view while anything is held
 *  (an open row, rows, a late event, an abandoned owner), else NOOP when the effective mode is off. */
export function ledgerFor(turnId, owner = DEFAULT_OWNER) {   // eslint-disable-line no-unused-vars -- the design's signature (§1.2)
  const o = owner || DEFAULT_OWNER
  if (state.rows.length || state.lateTarget || slots.get(o)?.abandoned || anyOpen()) return view(o)
  return ledgerMode() === 'off' ? NOOP : view(o)
}

/**
 * Wrap a panel entry point that is not a click through `exclusive` (dismiss, a pending-task pick, the indicator doors):
 * one row per call. Off → the very function (same return value, same timing). `busy()`: the lock is held → a busy row,
 * and `fn` is not called (exactly as the entry points' own lock checks return nothing).
 */
export function ledgerEntry(entry, fn, { busy = null, voidReturn = false, owner = DEFAULT_OWNER } = {}) {
  const lf = (t) => ledgerFor(t, owner)
  return function ledgered(...args) {
    const L = lf(currentTurnId())
    if (L === NOOP) {
      if (busy && busy()) return undefined
      const r0 = fn(...args)
      return voidReturn ? undefined : r0
    }
    if (busy && busy()) { L.busy(entry, null); return undefined }
    L.open(entry, null)
    let r
    try { r = fn(...args) } catch (e) { lf(currentTurnId()).close(); throw e }
    if (r && typeof r.then === 'function') {
      const done = r.finally(() => { lf(currentTurnId()).close() })
      return voidReturn ? undefined : done
    }
    lf(currentTurnId()).close()
    return voidReturn ? undefined : r
  }
}

// ── census access (tests, the shadow report, the harness) ────────────────────────────────────────────────────────
export function ledgerCensus() {
  return { orphans: state.orphans, orphanKinds: { ...state.orphanKinds }, unmapped: state.unmapped, annotateDropped: state.annotateDropped, timings: [...state.timings],
    afterAbandon: state.afterAbandon, abandonedRows: state.abandonedRows, targetChecks: copyChecks(state.targetChecks), open: anyOpen(), rows: state.rows.map(exportRow) }
}
export function _resetLedger() {
  // a row still open (its owner never unmounted) is closed as abandoned first; owners keep their abandoned mark, so what their
  // turns still say after the reset is counted as afterAbandon, never as an orphan
  for (const [owner, sl] of slots) if (sl.open) view(owner).abandon()
  for (const [owner, sl] of slots) if (!sl.abandoned) slots.delete(owner)
  state.afterAbandon = 0; state.abandonedRows = 0; state.targetChecks = freshTargetChecks()
  state.open = null; state.depth = 0; state.rows = []; state.orphans = 0; state.orphanKinds = {}; state.unmapped = 0; state.annotateDropped = 0; state.timings = []; state.lateTarget = null
  texts.clear()
}
/** The member's words of a row (browser memory only — for PR2a/PR3 span text at render time; never exported). */
export const _wordsOf = (rowId) => texts.get(rowId) ?? null

if (typeof window !== 'undefined') window.__uctAgentLedgerRows = () => state.rows.map(exportRow)
