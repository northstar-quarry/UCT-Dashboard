// ── M1 PR4 · EXECUTION VERIFICATION: the board re-read after execute (design §1.5; AUDIT criterion E, S9) ─────────────
//
// After a row's last execution the board is RE-READ and compared with what each step's commit did. A step whose effect
// is no longer there, or that landed on the wrong target, is a MISMATCH — reported, never claimed as done:
//
//   inPlace       the step's effect still holds at the end of the row: every aspect key its commit changed (verifyReaders.js)
//                 still as it left it; a commit with no effect a reader can see falls back to the kind's own read-back
//                 (kind.landed / verifyBorn) of the patch it committed
//   onTarget      the write is on the step's target: the snapshot read under the ref IS that target (identity), and no
//                 OTHER target of the same kind changed in the commit's window on an aspect the step changed (a stray
//                 write). Until PR2a fills step.targets, the target is the op's intended ref (the plan's).
//   supersededBy  a LATER step of the same row changed the same aspect key on the same target: "done, then changed by
//                 step N" — the earlier effect is gone by design, so it is not a mismatch
//   saved         from the persist result the turn already awaited (the row's step.saved / its record kinds); no request
//   checked       false for a kind with no reader: "done (not verified)", counted — never reported as verified
//   a step recorded done/applied that landed NOTHING through commitPlan is a mismatch too (nothing to re-read)
//
// ⛔ NO NETWORK (M1-D10): kind.read / kind.list / kind.landed / kind.verifyBorn are synchronous reads of the host's state.
//   widgetInSync is never called here.
// ⛔ OFF: never reached — ledgerFor() is NOOP, commitHooks() gives commitPlan nothing, verify() is never called (AUDIT P1).
// ⛔ SHADOW (S9): the re-read is SYNCHRONOUS at the end of the row (after the save wait) and verify() returns a plain array:
//   the ledger records it on the steps (step.verify) and gives the hook site null — no await, no tick, no timer before the
//   lock opens. No outcome changes and nothing the member sees changes. ON (unreachable until the flag accepts it): one
//   afterRender frame first; a mismatch then moves its step to refused/verify-mismatch (assign).
// Content-free: every fact that reaches the row is an enum, a boolean or a step id (annotate's own rules); aspect VALUES
// stay inside this module for the length of one row and are dropped at verify.

import { registerVerifier, ledgerFor } from './ledger'
import { STEP_TAG } from './types'
import { getTargetKind } from '../capabilities'
import { READERS, effectOf, brokenAspects, overlaps } from './verifyReaders'
import { currentTurnId, turnMark } from '../trace'
import { afterRender } from '../frames'

const KEEP_ROWS = 8
const buffers = new Map()            // row id → { seq, landings: [], plan: { seq, pre, refs } | null }
let lastRun = null                   // tests / the shadow report: the last row's verifications (content-free)
// the shadow report's counts (content-free: template ids, kind names, booleans — never refs, words or values)
const census = { rows: 0, steps: 0, byTemplate: {}, landings: {}, mismatch: { inPlace: 0, onTarget: 0, noLanding: 0 }, unattributedLandings: 0, rowUs: [] }
const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now())
const timed = (b, fn) => { const t0 = now(); try { return fn() } finally { if (b) b.us = (b.us || 0) + Math.round((now() - t0) * 1000) } }
const bump = (o, k, n = 1) => { o[k] = (o[k] || 0) + n }
function count(row, vs, landings) {
  census.rows += 1
  census.steps += vs.length
  const att = attributionOf(row, landings)
  for (const v of vs) {
    bump(census.byTemplate, templateOf(v) || 'verified')
    if (isMismatch(v)) { if (v.noLanding) census.mismatch.noLanding += 1; else if (!v.onTarget) census.mismatch.onTarget += 1; else census.mismatch.inPlace += 1 }
  }
  for (const [i, l] of landings.entries()) {
    bump(census.landings, `${l.kind}:${READERS[l.kind] && l.effect && (Object.keys(l.effect).length > 0 || !READERS[l.kind].trivialLanded) ? 'checked' : 'unchecked'}`)
    if (!att[i].length) census.unattributedLandings += 1
  }
}

const L = () => ledgerFor(currentTurnId())
const safe = (fn, dflt) => { try { return fn() } catch { return dflt } }
const json = (v) => { try { return JSON.stringify(v ?? null) } catch { return null } }

function bufferOf(rowId) {
  let b = buffers.get(rowId)
  if (!b) {
    b = { seq: 0, landings: [], plan: null }
    buffers.set(rowId, b)
    while (buffers.size > KEEP_ROWS) buffers.delete(buffers.keys().next().value)
  }
  return b
}

/**
 * The step(s) a landing belongs to — the SAME precedence the ledger attributes outcomes by (ledger.js stepsFor): the step
 * a loop entered (compound / split / follow-up: L().current()) first, else the steps the landed ops were tagged with
 * (STEP_TAG, this row only), else none. A follow-up's ops keep the tag of the step that queued them, but its outcome is
 * recorded on the follow-up's own step — so the landing is that step's too.
 */
function stepsOfOps(rowId, ops, led) {
  // (V2) the step the loop entered AND the step(s) the landed ops were tagged with in this row: a follow-up that runs a
  // step-plan op under its own step is that step's work and the op's own step's. One landing either way (counted once)
  const out = []
  const c = safe(() => (led || L()).current(), null)
  if (c) out.push(c)
  for (const op of ops || []) {
    const t = op && typeof op === 'object' ? op[STEP_TAG] : null
    if (t && t.row === rowId && !out.includes(t.step)) out.push(t.step)
  }
  return out
}

/**
 * (V1, AUDIT 11-29: ONE authority) where the LEDGER puts an event of this row that no entered step and no own-row tag claims:
 * its own rule (ledger.js defaultStep: the request as a whole), asked of the ledger itself — it tags a probe with step null
 * (`tag`: step ?? current ?? defaultStep) — never re-derived here. The probe has no action and no signature (its args cannot
 * be serialised), so it leaves nothing on the row: no action, no signature entry, no side-map entry.
 */
const NO_SIG = 0n
function wholeStepOf(rowId, led) {
  return safe(() => {
    const probe = { args: NO_SIG }
    ;(led || L()).tag([probe], null)
    const t = probe[STEP_TAG]
    return t && t.row === rowId ? t.step : null
  }, null)
}

/** The steps each landing is judged on (the re-read and the census, one rule): its own (entered step / this row's op tags);
 *  else, in a row the ledger says RESUMES another (row.resumes: the approval of a card, ledger.js noteResume), the step the
 *  ledger recorded it on (asWhole); else the row's only step; else none (unattributed). */
export function attributionOf(row, landings) {
  const ids = new Set((row?.steps || []).map(s => s.id))
  const only = row?.steps?.length === 1 ? row.steps[0].id : null
  return landings.map((l) => {
    const own = (l.steps || []).filter(s => ids.has(s))
    if (own.length) return own
    if (row?.resumes?.row && l.asWhole && ids.has(l.asWhole)) return [l.asWhole]
    return only ? [only] : []
  })
}

// ── commitPlan's hooks (runtime.js): onPlan before the first write, onLanded at each landed read-back ──────────────
// `self`: the CALLER's ledger view (its owner's slot: rev 6 per-instance rows), when the ledger passes it — the closures below
// run later inside commitPlan, outside any view, so they keep it rather than look a ledger up again
function hooksFor(row, self) {
  if (!row?.id) return undefined
  const led = self && typeof self.current === 'function' ? self : null
  const rowId = row.id
  const b = bufferOf(rowId)
  return {
    // the board as the plan found it: every target of the plan's kinds (for the stray-write check)
    onPlan(host, plan) { timed(b, () => {
      b.seq += 1
      const refs = new Set((plan?.plans || []).filter(p => !p.virtual).map(p => String(p.ref)))
      const pre = {}
      for (const kn of new Set((plan?.plans || []).map(p => p.kind))) {
        const reader = READERS[kn]
        const kind = getTargetKind(kn)
        if (!reader || !kind) continue
        pre[kn] = new Map()
        for (const s of safe(() => kind.list(host), []) || []) {
          const r = reader.refOf(s)
          if (r && !refs.has(r)) pre[kn].set(r, { snap: s, aspects: safe(() => reader.aspects(s), null) })
        }
      }
      b.plan = { seq: b.seq, pre, refs, strayed: new Set(), host }
    }) },
    onLanded(item) { timed(b, () => {
      const kn = item?.kind
      const kind = kn && getTargetKind(kn)
      if (!kind) return
      const host = b.plan?.host
      const ref = String(item.virtual ? item.realRef : item.ref)
      const reader = READERS[kn]
      const now = host ? safe(() => kind.read(host, ref), null) : null
      let effect = null
      let strays = 0
      let identityOk = true
      if (reader && host) {
        // a target this request CREATED is checked by the kind's own birth read-back (verifyBorn / landed on the re-planned
        // patch) — its settings normalise once it mounts; the board's chart count is the workspace landing's effect
        effect = item.virtual ? {} : effectOf(safe(() => reader.aspects(item.before), null), safe(() => reader.aspects(now), null))
        // a target GONE after its own commit (a deleted list) is a deletion, not a misroute: identity is judged only on a snapshot
        identityOk = now ? safe(() => reader.identity(now, ref), false) : true
        // a stray write: another target of this kind (not in the plan) changed an aspect this commit changed
        for (const [r, pre] of b.plan?.pre?.[kn] || []) {
          if (r === ref || b.plan.strayed.has(r)) continue
          const curSnap = safe(() => kind.read(host, r), null)
          // a target NOT in the plan that VANISHED during this commit (a misrouted delete) is a stray, whatever the effect
          if (!curSnap && pre.snap) { strays += 1; b.plan.strayed.add(r); continue }
          const cur = safe(() => reader.aspects(curSnap), null)
          if (!cur || !pre.aspects) continue
          const moved = Object.keys(effect).some(a => json(cur[a]) !== json(pre.aspects[a]) && !safe(() => reader.shares(item.before || now, pre.snap, a), false))
          if (moved) { strays += 1; b.plan.strayed.add(r) }
        }
      }
      const own = stepsOfOps(rowId, item.ops, led)
      // (V1) no entered step and no op of THIS row: the step the LEDGER records such an event on (kept for the re-read, which
      // uses it only for a row that resumes another — the ledger's own mapping, row.resumes)
      const asWhole = own.length || !(row?.steps || []).length ? null : wholeStepOf(rowId, led)
      b.landings.push({
        seq: b.plan?.seq ?? b.seq, kind: kn, ref, group: String(safe(() => kind.groupOf?.(ref), null) ?? ref),
        steps: own, ...(asWhole ? { asWhole } : {}), patch: item.patch ?? null, born: item.born ?? null, virtual: !!item.virtual,
        effect, strays, identityOk, at: Date.now(),
      })
    }) },
  }
}

// ── the re-read ──────────────────────────────────────────────────────────────────────────────────────────────────
function savedOf(step) {
  if (!step) return 'unknown'
  if (step.saved === false) return 'no'
  const k = step.outcome?.kinds || []
  if (k.includes('applied') || k.includes('save-late') || k.includes('undo')) return 'yes'
  return 'unknown'
}
const patchKeys = (p) => (p && typeof p === 'object' ? Object.keys(p) : [])

function judge(l, host) {
  const kind = getTargetKind(l.kind)
  const reader = READERS[l.kind]
  if (!kind || !reader || !l.effect) return { checked: false, inPlace: true, onTarget: true }
  const now = safe(() => kind.read(host, l.ref), null)
  // the kind's own read-back decides on whatever is there now — a deletion lands with NO snapshot (watchlist.landed:
  // deleteList → !snap); a kind that needs one says so itself (chart.landed(null) is false)
  const landed = l.born && kind.verifyBorn ? safe(() => kind.verifyBorn(host, l.ref, l.born), false)
    : l.patch ? safe(() => kind.landed(now, l.patch), false) : !!now
  const broken = now ? brokenAspects(l.effect, safe(() => reader.aspects(now), null)) : Object.keys(l.effect)
  const identity = !!now && safe(() => reader.identity(now, l.ref), false)
  // the step's OWN effect (the aspect keys its commit changed) decides: the kind's read-back of the whole patch is exact at
  // commit time, but at the END of the row a later step may legitimately have changed other keys of the same blob (an
  // indicator added after a chart-type change re-stores the settings). Only a commit whose effect the reader cannot see (a
  // view jump, a dialog) falls back to the kind's own landed / verifyBorn.
  const hasEffect = Object.keys(l.effect).length > 0
  // a kind whose own read-back is always true, with no effect its reader can see: nothing was checked (never "verified")
  if (!hasEffect && reader.trivialLanded) return { checked: false, inPlace: true, onTarget: true }
  return { checked: true, inPlace: hasEffect ? (!!now && broken.length === 0) : landed, onTarget: l.identityOk && (now ? identity : true) && l.strays === 0, broken }
}

// (V4, AUDIT 11-29 narrowed) a landing judged inside its row, where only ITS OWN later rewrites can stand in for it:
//  * effect: an aspect key (aspect + sub-key: one field / one indicator instance) that a LATER landing of the SAME step(s) on
//    the SAME target (kind + ref) also changed is judged by that later landing, not here; every other key is still judged
//    here — a different field, another target or another step never silences this check (all keys rewritten → in place)
//  * born: a created target's birth read-back (the kind's verifyBorn) is checked against its as-born settings with exactly the
//    fields a LATER landing in this row wrote on that target (its patch keys) taken at that later value — every other
//    as-born field is still checked
const sameSteps = (a, b) => a.length > 0 && a.length === b.length && a.every(x => b.includes(x))
function judgeInRow(landings, att, i, host) {
  const l = landings[i]
  const later = landings.slice(i + 1).map((m, k) => ({ m, steps: att[i + 1 + k] })).filter(x => x.m.kind === l.kind && String(x.m.ref) === String(l.ref))
  let own = l
  if (l.born && later.length) {
    const born = { ...l.born }
    for (const { m } of later) for (const key of Object.keys(born)) if (m.patch && typeof m.patch === 'object' && Object.hasOwn(m.patch, key)) born[key] = m.patch[key]
    own = { ...own, born }
  }
  const mine = later.filter(x => sameSteps(x.steps, att[i]))
  if (mine.length && l.effect && Object.keys(l.effect).length) {
    const kept = {}
    for (const [a, keys] of Object.entries(l.effect)) {
      const k2 = Object.fromEntries(Object.entries(keys).filter(([k]) => !mine.some(x => x.m.effect?.[a] && Object.hasOwn(x.m.effect[a], k))))
      if (Object.keys(k2).length) kept[a] = k2
    }
    if (!Object.keys(kept).length) {
      const j = judge(own, host)
      return j.checked ? { ...j, inPlace: true, broken: [], rewritten: true } : j
    }
    own = { ...own, effect: kept }
  }
  return judge(own, host)
}

// (design §1.5 onTarget: the landing's ref ∈ refs(step.targets)) — which landing kinds a TargetRef kind names. A step that
// carries targets (PR2a grounds them; empty today, so nothing changes until it does) is judged against THEM: a landing outside
// them is off target, and an intended target its step never landed on is not in place. Kinds not mapped here are not judged
// by targets (a drawing is keyed by symbol, its target by chart).
export const TARGET_KINDS_OF = Object.freeze({ chart: Object.freeze(['chart', 'indicatorEdits']), list: Object.freeze(['watchlist']) })
function targetRefsOf(step, landingKind) {
  const out = new Set()
  for (const t of step?.targets || []) if (t?.ref != null && (TARGET_KINDS_OF[t.kind] || []).includes(landingKind)) out.add(String(t.ref))
  return out
}

/** The verifications of one row's steps (pure over the row as peekRow exports it, the buffered landings and the host). */
export function verifyRow(row, host, landings) {
  const stepById = new Map((row?.steps || []).map(s => [s.id, s]))
  const hitTargets = new Map()          // step → the intended target refs its landings reached
  const per = new Map()
  const att = attributionOf(row, landings)
  const judged = landings.map((l, i) => ({ l, j: judgeInRow(landings, att, i, host), steps: att[i] }))
  judged.forEach(({ l, j, steps }, i) => {
    let supersededBy = null
    if (j.checked && !j.inPlace) {
      // a later commit of ANOTHER step of this row on the same target that changed the same aspect key (or patch key)
      for (let k = judged.length - 1; k > i; k--) {
        const m = judged[k]
        if (m.l.seq === l.seq || m.l.group !== l.group || m.steps.every(s => steps.includes(s))) continue
        if (overlaps(l.effect, m.l.effect) || patchKeys(l.patch).some(x => patchKeys(m.l.patch).includes(x))) { supersededBy = m.steps.find(s => !steps.includes(s)); break }
      }
    }
    if (j.checked && !j.inPlace && !supersededBy) {
      // undone in this same request ("…, then undo it"): the Undo stack is not a commitPlan, so it never lands — the later
      // step that UNDID it supersedes it; an undo inside one whole step supersedes it by that step itself
      const at = (row?.steps || []).findIndex(x => steps.includes(x.id))
      const undoer = (row?.steps || []).slice(at + 1).find(x => x.outcome?.cause === 'undone')
      const undos = (row?.census?.records?.undo || 0) + (row?.census?.records?.['undo-turn'] || 0)
      if (undoer) supersededBy = undoer.id
      else if (undos > 0 && steps.length) supersededBy = steps[0]
    }
    for (const s of steps) {
      const v = per.get(s) || { step: s, checked: false, inPlace: true, onTarget: true, n: 0 }
      v.n += 1
      const want = targetRefsOf(stepById.get(s), l.kind)
      if (want.size) {
        const hit = want.has(String(l.group)) || want.has(String(l.ref))
        if (hit) { const h = hitTargets.get(s) || new Set(); h.add(want.has(String(l.group)) ? String(l.group) : String(l.ref)); hitTargets.set(s, h) }
        else if (j.checked) { v.onTarget = false; v.offTargets = true }
      }
      if (j.checked) {
        v.checked = true
        if (supersededBy) v.supersededBy = supersededBy
        else if (!j.inPlace) v.inPlace = false
        if (!j.onTarget) v.onTarget = false
      }
      per.set(s, v)
    }
  })
  // an intended target (of a mapped kind its landings had) that none of its landings reached: the effect is not where it was asked
  for (const [sid, v] of per) {
    if (!v.checked) continue
    const st = stepById.get(sid)
    const kinds = new Set(judged.filter(x => x.steps.includes(sid)).map(x => x.l.kind))
    const want = new Set([...kinds].flatMap(k => [...targetRefsOf(st, k)]))
    const hit = hitTargets.get(sid) || new Set()
    if ([...want].some(r => !hit.has(r))) v.inPlace = false
  }
  const out = []
  const parts = []
  for (const step of row?.steps || []) {
    // only a step the row CLAIMS as done is verified: a refused / failed one (a plan that compensated what it had landed)
    // is already said as not done, and its landings were taken back by design
    if (step.outcome?.outcome !== 'done') continue
    const v = per.get(step.id)
    const applied = step.outcome?.outcome === 'done' && step.outcome.cause === 'applied' && (step.outcome.kinds || []).some(k => k === 'applied' || k === 'applied-unsaved')
    if (!v && !applied) continue
    if (!v && savedOf(step) === 'no') {
      // (V5) on screen but NOT saved (applied-unsaved: the save was refused or overtaken): no commitPlan read-back lands for it
      // by design — "On screen, NOT saved" (saved:'no'), never a mismatch; nothing was re-read, so it is not checked
      out.push({ step: step.id, checked: false, inPlace: true, onTarget: true, saved: 'no' })
      continue
    }
    if (!v && row.steps.some(s => s.parent === step.id)) { parts.push(step); continue }      // (V3) judged by its parts, below
    if (!v) {
      // recorded as applied, but nothing landed through commitPlan for it: nothing on the board to re-read → a mismatch
      out.push({ step: step.id, checked: true, inPlace: false, onTarget: true, saved: savedOf(step), noLanding: true })
      continue
    }
    const superseded = v.supersededBy && v.inPlace
    out.push({ step: step.id, checked: v.checked, inPlace: v.checked ? v.inPlace && !v.supersededBy : true, onTarget: v.onTarget, saved: savedOf(step),
      ...(superseded ? { supersededBy: v.supersededBy } : {}) })
  }
  // (V3, AUDIT 11-29) a step recorded applied with NO landing of its own but with parts (its follow-ups ran its ops) is
  // VERIFIED only if ALL its parts are verified. Precedence (AUDIT 11-29 rev 2), mismatch > not verified > verified:
  //  * ANY part that never LANDED (refused, asked, not done: no verification; or done with nothing landed: noLanding) — the
  //    step claims done and nothing landed for that part anywhere → the noLanding mismatch (the only part or one of several);
  //  * a part not in place / off target → a mismatch;
  //  * a part that LANDED but could not be re-read (a kind with no reader: not checked) → not verified;
  //  * all parts verified → verified.
  // Deepest first, so a part that is itself a parent is decided before its parent reads it
  const RANKS = { yes: 0, unknown: 1, no: 2 }
  const depth = (s) => { let d = 0; for (let p = s; p?.parent; p = row.steps.find(x => x.id === p.parent)) d += 1; return d }
  for (const step of parts.sort((a, b) => depth(b) - depth(a))) {
    const kids = row.steps.filter(s => s.parent === step.id)
    const vk = kids.map(k => out.find(v => v.step === k.id) || null)
    const saved = [savedOf(step), ...vk.filter(Boolean).map(v => v.saved)].reduce((w, s) => (RANKS[s] > RANKS[w] ? s : w), 'yes')
    if (vk.some(v => !v || v.noLanding)) {
      out.push({ step: step.id, checked: true, inPlace: false, onTarget: true, saved, noLanding: true })
    } else if (vk.some(v => isMismatch(v))) {
      out.push({ step: step.id, checked: true, inPlace: vk.every(v => !v || !isMismatch(v) || v.inPlace), onTarget: vk.every(v => !v || v.onTarget), saved })
    } else if (vk.every(v => v && v.checked)) {
      out.push({ step: step.id, checked: true, inPlace: true, onTarget: true, saved })
    } else {
      out.push({ step: step.id, checked: false, inPlace: true, onTarget: true, saved })
    }
  }
  // (IC-5) a parent step with no landing of its own (its children ran: one follow-up per chart) is what its children are:
  // checked if any is, in place / on target only if all are, saved the worst of theirs
  for (const step of row?.steps || []) {
    if (step.outcome?.outcome !== 'done' || out.some(v => v.step === step.id)) continue
    const kids = out.filter(v => (row.steps.find(s => s.id === v.step) || {}).parent === step.id)
    if (!kids.length) continue
    const saved = kids.reduce((w, v) => (RANKS[v.saved] > RANKS[w] ? v.saved : w), 'yes')
    out.push({ step: step.id, checked: kids.some(v => v.checked), inPlace: kids.every(v => v.inPlace || !!v.supersededBy || !v.checked), onTarget: kids.every(v => v.onTarget), saved })
  }
  // (V2) a step whose outcome is its parts' (no record of its own) can now hold a landing of its own (its op's tag): what is
  // SAVED of it is still its parts' — the worst of theirs, as IC-5 says, never "unknown" for want of its own record
  for (const v of out) {
    const st = stepById.get(v.step)
    if ((st?.outcome?.kinds || []).length) continue
    const kids = out.filter(x => stepById.get(x.step)?.parent === v.step)
    if (kids.length) v.saved = kids.reduce((w, x) => (RANKS[x.saved] > RANKS[w] ? x.saved : w), 'yes')
  }
  return out
}

/** (V6) A verification as the ledger row stores it: everything but the census-only `noLanding` flag. */
export function forLedger(v) {
  if (!v || typeof v !== 'object' || !Object.hasOwn(v, 'noLanding')) return v
  const rest = { ...v }
  delete rest.noLanding
  return rest
}

/** A verification that says NOT done: checked, and off its place or off its target (a superseded step is not one). */
export const isMismatch = (v) => !!v && v.checked && !v.supersededBy && (!v.inPlace || !v.onTarget)

/**
 * The fixed template a step's verification reads as (PR3's accounting renders it with the member's own words):
 *   'verify.mismatch'      "Not in place: '<span>'"
 *   'verify.offTarget'     "Not in place: '<span>' — it changed a different chart"
 *   'verify.superseded'    "Done, then changed by step N: '<span>'"
 *   'verify.undone'        "Done, then undone in this request: '<span>'"
 *   'verify.notSaved'      "On screen, NOT saved: '<span>'"        (never counted as done: S2)
 *   'verify.unverified'    "Done (not verified): '<span>'"
 *   null                   verified: no extra line (a clean row says nothing more)
 */
export function templateOf(v) {
  if (!v) return null
  if (v.checked && !v.supersededBy && !v.onTarget) return 'verify.offTarget'
  if (isMismatch(v)) return 'verify.mismatch'
  if (v.saved === 'no') return 'verify.notSaved'
  if (v.supersededBy) return v.supersededBy === v.step ? 'verify.undone' : 'verify.superseded'
  if (!v.checked) return 'verify.unverified'
  return null
}

// ON only (AUDIT rev 3: applying a verification to what the row SAYS is enforcement): a mismatch moves its step to
// refused/verify-mismatch. In shadow the verifications are only RECORDED on the steps (the ledger annotates what verify returns).
function enforce(row, vs, self) {
  if (row?.mode !== 'on') return
  const led = self && typeof self.assign === 'function' ? self : L()
  for (const v of vs) if (isMismatch(v)) led.assign(v.step, 'verify-mismatch')
}

/**
 * The registered verify(row, host) → Verification[]. Shadow: synchronous, a plain array (the ledger records it on the steps
 * and returns null to the hook site: no tick before the lock opens, AUDIT P1). On: a Promise, after one afterRender frame.
 */
function verify(row, host, self) {
  if (!row?.id) return null
  const b = buffers.get(row.id)
  buffers.delete(row.id)
  const landings = b?.landings || []
  const run = () => {
    const t0 = now()
    // the row the ledger settled for THIS caller at verify() (its owner's slot); nothing records during the one-frame wait
    // under `on`, and the default slot is never read (rev 6 owners). Enforce only while it is still the caller's open row.
    const vs = verifyRow(row, host, landings)
    const stillMine = !self || typeof self.rowId !== 'function' || self.rowId() === row.id
    if (stillMine) enforce(row, vs, self)
    count(row, vs, landings)
    if (census.rowUs.length < 20000) census.rowUs.push((b?.us || 0) + Math.round((now() - t0) * 1000))
    lastRun = { row: row.id, vs: vs.map(v => ({ ...v })), landings: landings.map(l => ({ kind: l.kind, checked: !!READERS[l.kind] && !!l.effect && (Object.keys(l.effect).length > 0 || !READERS[l.kind].trivialLanded), aspects: Object.keys(l.effect || {}), strays: l.strays })) }
    turnMark('verify:end')
    // (V6) what the LEDGER stores on the row's steps: its own closed shape (PR1 V_KEYS). `noLanding` stays in this census
    // (mismatch.noLanding) and in _lastVerify; the row keeps inPlace:false, which already says the step is not in place
    return vs.map(forLedger)
  }
  if (row.mode === 'on') return afterRender().then(run)
  return run()
}

// a late save / chart fault after the row closed (ledger.late forwards it; what this returns is recorded on that row).
// `self` (the caller's view) is taken for the contract; late() reads NO ledger state — it is pure over the closed row it is
// handed, so it can never read or write another owner's slot
function late(row, event, self) {     // eslint-disable-line no-unused-vars
  const out = []
  for (const s of row?.steps || []) {
    if (!s.verify) continue
    const save = event?.kind === 'save-late'
    out.push({ step: s.id, ...s.verify, saved: save ? (event.ok ? 'yes' : 'no') : s.verify.saved, late: save ? 'save' : 'fault', ...(save ? {} : { inPlace: false }) })
  }
  return out
}

export const VERIFIER = Object.freeze({ commitHooks: hooksFor, verify, late })
registerVerifier(VERIFIER)

/** Tests only. */
export const _verifyBuffers = () => buffers
export const _lastVerify = () => lastRun
export const _resetVerify = () => { buffers.clear(); lastRun = null }
/** The content-free verification census (the shadow report; ledger/verifyShadow.setup.js). */
export const verifyCensus = () => ({ rows: census.rows, steps: census.steps, byTemplate: { ...census.byTemplate }, landings: { ...census.landings },
  mismatch: { ...census.mismatch }, unattributedLandings: census.unattributedLandings, rowUs: [...census.rowUs] })
