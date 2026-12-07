// ── P1: THE PER-TURN CONVERSATION STATE, IN SHADOW (C:/w/DESIGN-CONVERSATIONAL-CONTEXT-1207.md §3.1, §4 P1) ──────────────────────
//
// ONE structured object per member turn, built in the browser from what UCT itself recorded (outcome rows, committed steps) and
// the live board:
//   turn          the member message now being answered (memory.beginTurn's counter)
//   last          the latest turn that committed a change: { turn, status, steps: [{ action, kind, targets: [id], outcome }], … }
//                 status = landed | partial | proposed | asked | refused | answered | none — from THIS module's own turn log
//                 (every record() outcome, by turn), not from memory's landed flag: an independent account of R1
//   selection     { id, kind: 'chart', at_turn: null } — the click (P5 fills at_turn)
//   focus         ≤ FOCUS_MAX entities, salience-ranked: { id, kind, role, turn, score }, score = weight × 0.5^(turns since)
//   open_question { turn, choices: [id] } | null — a target question UCT is waiting on
// Ids are STABLE for the conversation (`createIdRegistry`): an object keeps its id across turns and an id is never reused.
//
// ⛔ SHADOW. Nothing reads this to decide anything, and nothing here reaches the model or a request. Its only output is a CODES-ONLY
// diff between the referent answer the state gives (S1's own rules, run on the state through `stateMemory`, the adapter) and the
// live path's (referents.js on session memory), on the turn trace and the record telemetry (#4156's `ctx`). That measures
// disagreement before anything is switched over (P3/P4).

import { getCapability } from './capabilities'
import { liveReferent } from './referents'
import { resolve, stateFromMemory } from './referentResolver'

export const FOCUS_MAX = 8
const ROLE_WEIGHT = { written: 1.0, created: 0.9, asked: 0.8, shown: 0.6 }
const DECAY = 0.5
const KIND_PREFIX = { chart: 'c', result_set: 'r', watchlist: 'w', alert: 'a', indicator: 'i', layout: 'l', drawing: 'd', symbol: 'y' }

let enabled = true
/** Test-only: switch the shadow off, to pin that it changes nothing (the same conversation must give byte-identical requests). */
export const _setShadow = (on) => { enabled = !!on }
export const shadowOn = () => enabled

/** Conversation-scoped stable ids: (kind, real ref) → id; never reused within the conversation (REF-SHIFT fix 1's shape). */
export function createIdRegistry() {
  let ids = new Map()
  let counters = {}
  return {
    idOf(kind, real) {
      if (real == null) return null
      const k = `${kind}\u0000${real}`
      if (ids.has(k)) return ids.get(k)
      const p = KIND_PREFIX[kind] || 'o'
      counters[p] = (counters[p] || 0) + 1
      const id = `${p}${counters[p]}`
      ids.set(k, id)
      return id
    },
    size: () => ids.size,
    clear() { ids = new Map(); counters = {} },
  }
}

/** The state's own turn log: every recorded outcome, by member turn (kind + path only). */
export function createTurnLog() {
  let rows = new Map()
  return {
    note(turn, { kind, path = null } = {}) {
      if (typeof turn !== 'number' || !kind) return
      const list = rows.get(turn) || []
      if (list.length < 32) list.push({ kind: String(kind), path: path == null ? null : String(path) })
      rows.set(turn, list)
      if (rows.size > 16) rows.delete(Math.min(...rows.keys()))
    },
    of: (turn) => rows.get(turn) || [],
    clear() { rows = new Map() },
  }
}

const DIRECT = new Set(['fast', 'model', 'followup'])
/** One turn's status from its outcome rows (R1, independently of memory.noteOutcome). */
export function turnStatus(rows) {
  if (!rows?.length) return 'answered'
  const kinds = rows.map(r => r.kind)
  if (rows.every(r => r.kind === 'applied' && DIRECT.has(r.path))) return 'landed'
  if (kinds.includes('proposed')) return 'proposed'
  if (kinds.some(k => /^clarify/.test(k))) return 'asked'
  if (kinds.includes('applied')) return 'partial'
  if (kinds.some(k => /refused|failed|stopped/.test(k))) return 'refused'
  return 'answered'
}

const kindOf = (action) => { try { return getCapability(action)?.target || null } catch { return null } }

/** Build the state once per turn. `memory`: session memory, beginTurn already called. `question`: { turn, choices: [real ref] }. */
export function buildConversationState({ memory, host, epoch = null, log, registry, question = null } = {}) {
  const turn = memory?.currentTurn?.() ?? 0
  const cs = { turn, last: null, selection: null, focus: [], open_question: null }
  // the REAL refs behind the ids, for the adapter only (never exported in codes)
  const real = { lastCharts: [], board: null, symbols: null, subject: null, epoch: null }
  try {
    const t = memory?.lastTurn?.(epoch)
    if (t) {
      const status = turnStatus(log?.of?.(t.id))
      const steps = (t.ops || []).map(o => ({
        action: o.action, kind: kindOf(o.action),
        targets: typeof o.target === 'string' ? [registry.idOf('chart', o.target)] : [],
        outcome: status,
      }))
      cs.last = { turn: t.id, status, steps, charts: (t.charts || []).map(c => registry.idOf('chart', c)) }
      real.lastCharts = [...(t.charts || [])]
      real.board = t.board ? [...t.board] : null
      real.symbols = t.symbols ? { ...t.symbols } : null
      real.epoch = epoch
      const s = memory.subject?.('chart', epoch)
      if (s?.ref) real.subject = { ref: s.ref, symbol: s.symbol || null, board: s.board ? [...s.board] : null }
      for (const c of t.charts || []) cs.focus.push({ id: registry.idOf('chart', c), kind: 'chart', role: 'written', turn: t.id })
    }
  } catch { cs.last = null }
  try {
    const sel = host?.charts?.selected?.()
    if (sel) cs.selection = { id: registry.idOf('chart', sel), kind: 'chart', at_turn: null }
  } catch { cs.selection = null }
  try {
    for (const set of memory?.resultSets?.() || []) cs.focus.push({ id: registry.idOf('result_set', set.id), kind: 'result_set', role: 'shown', turn: null })
  } catch { /* result sets are optional */ }
  try {
    if (question && Array.isArray(question.choices)) {
      const choices = question.choices.filter(Boolean).slice(0, 12).map(r => registry.idOf('chart', r))
      cs.open_question = { turn: question.turn ?? turn - 1, choices }
      for (const id of choices) if (!cs.focus.some(f => f.id === id)) cs.focus.push({ id, kind: 'chart', role: 'asked', turn: question.turn ?? turn - 1 })
    }
  } catch { cs.open_question = null }
  // salience: role weight × decay per member turn since (a result set without a turn decays as one turn old)
  for (const f of cs.focus) {
    const age = typeof f.turn === 'number' ? Math.max(0, turn - f.turn - 1) : 1
    f.score = Math.round((ROLE_WEIGHT[f.role] || 0.5) * DECAY ** age * 1000) / 1000
  }
  cs.focus.sort((a, b) => b.score - a.score)
  cs.focus = cs.focus.slice(0, FOCUS_MAX)
  Object.defineProperty(cs, '_real', { value: real, enumerable: false })
  return cs
}

/** THE ADAPTER: a memory-shaped view of the state, so S1's rules (referents.js, via resolve) run on the STATE's own account
 *  (its turn log's status, its recorded board) instead of session memory's. */
export function stateMemory(cs) {
  const real = cs?._real || {}
  return {
    currentTurn: () => cs?.turn ?? 0,
    lastTurn: (epoch = null) => {
      if (!cs?.last) return null
      if (real.epoch != null && epoch != null && real.epoch !== epoch) return null
      return { id: cs.last.turn, ops: [], charts: [...real.lastCharts], undoIds: [], board: real.board ? [...real.board] : null, symbols: real.symbols ? { ...real.symbols } : null }
    },
    turnLanded: (id) => !!cs?.last && cs.last.turn === id && cs.last.status === 'landed',
    subject: (kind) => (kind === 'chart' && real.subject && real.lastCharts.length === 1 && real.lastCharts[0] === real.subject.ref ? { ...real.subject } : null),
    pronounLive: () => !!cs?.last && cs.last.turn === (cs.turn - 1),
  }
}

/** S1's resolver state built from the conversation state (stateFromMemory's shape; `stateFromMemory` stays the live path). */
export function stateFromConversation(cs, { host, epoch = null } = {}) {
  return stateFromMemory({ memory: stateMemory(cs), host, epoch })
}

const refCode = (r) => (r?.refs ? (r.from === 'set' ? 'set' : 'chart') : 'none')
/** CODES ONLY: does the state's referent answer agree with the live path's, at the turn's start? (no ids, no refs) */
export function referentDiff({ cs, memory, host, epoch = null }) {
  const live = liveReferent({ host, memory, epoch })
  const shadow = liveReferent({ host, memory: stateMemory(cs), epoch })
  const same = refCode(live) === refCode(shadow) && (live.refs?.size || 0) === (shadow.refs?.size || 0)
    && [...(live.refs || [])].every(r => shadow.refs?.has(r))
  return {
    agree: same, live: refCode(live), shadow: refCode(shadow),
    liveWhy: live.refs ? null : (live.why || null), shadowWhy: shadow.refs ? null : (shadow.why || null),
    status: cs?.last?.status || 'none', focus: cs?.focus?.length || 0, question: !!cs?.open_question,
  }
}

/** CODES ONLY: the same question for a PLAN (the onSubject slot): S1's resolve on the live state vs on the conversation state. */
export function planDiff({ cs, memory, host, epoch = null, words, ops }) {
  const a = resolve({ words, plan: ops, state: stateFromMemory({ memory, host, epoch }), host })
  const b = resolve({ words, plan: ops, state: stateFromConversation(cs, { host, epoch }), host })
  return { agree: a.status === b.status && a.ids.length === b.ids.length && a.ids.every(x => b.ids.includes(x)), live: a.status, shadow: b.status }
}
