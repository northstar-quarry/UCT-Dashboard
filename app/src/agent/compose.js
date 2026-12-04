// ── UCT Agent COMPOSITION: one capability's typed RESULT → another's ARGUMENT ──
//
// The narrow dataflow seam (see capabilities.js "TYPED OUTPUTS"). Generic: it knows
// no feature. A plan may contain
//   a PRODUCER   an op whose capability `produces` a type and that names its result
//                with `as` (e.g. a screen → an ordered ticker list), and
//   a CONSUMER   an op whose capability declares `inputs: { <arg>: <type> }`, with
//                that arg set to a reference { from, top } instead of a literal.
// `from` names a producer EARLIER in the same plan, or a registered standing source
// (the last screen). Nothing else can be referenced: no paths, no properties, no
// expressions — the only projection is "the first `top` items of that result".
//
// A consumer may also EXPAND (capability.expand): once its input is a concrete
// ticker list, it is replaced by the ordinary ops it stands for (widget.addCharts →
// widget.add + chart.setSymbol per ticker), so building runs through the SAME
// creators, placement, compensation and Undo as any request — never a second path.
//
// Before approval: references are validated and shown as pending ("the top 20
// results"); nothing runs. At APPLY: producers run fresh, the actual symbols replace
// the references, and the plan is re-planned and committed like any other — no model
// call, and nothing is written if a producer fails or a reference comes back empty.

import { getCapability, getOutputSource, getTargetKind, isRef, allCapabilityNames } from './capabilities'
import { mark } from './trace'
import { inheritStep } from './ledger/inherit'   // M1 PR2a: a built op keeps its step (identity when off)

// The most items one reference may carry (a screen → a watchlist). Matches the Screener's
// FILL_MAX: "all of them" past this is REFUSED with the real count, never cut to a first page.
export const MAX_TOP = 1000

/** [{ op, arg, ref, type }] for every typed reference in the ops. */
export function refsOf(ops) {
  const out = []
  for (const op of ops || []) {
    const cap = getCapability(op?.action)
    for (const [arg, type] of Object.entries(cap?.inputs || {})) {
      const v = op.args?.[arg]
      if (isRef(v)) out.push({ op, arg, ref: v, type })
    }
  }
  return out
}

/** Producer ops some later op references (by their `as`). */
export function consumedProducers(ops) {
  const wanted = new Set(refsOf(ops).map(r => r.ref.from))
  return (ops || []).filter(op => getCapability(op?.action)?.produces && op.args?.as && wanted.has(String(op.args.as)))
}

/**
 * A reference may name a context TARGET instead of a producer's alias — e.g.
 * {from: "<a saved watchlist's ref>"}: the production model does this (measured
 * 2026-10-07). It is bound here to that target kind's own READ-ONLY producer
 * (watchlist.show for a list), so the source is read fresh at apply exactly as if
 * the model had written the producer itself. Nothing else is accepted: the target
 * must be one the context listed (refMap), and its kind must register a query
 * capability that produces the input's type. → ops (producers first)
 */
// The read-only producer a target kind registers for a type (watchlist → watchlist.show).
const producerFor = (kind, type) => allCapabilityNames().map(getCapability).find(c => c.target === kind && c.produces === type && c.query) || null
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9%]+/g, ' ').trim()
const names = (name) => {
  const n = norm(name)
  const bare = n.replace(/\s+(watch ?list|list)$/, '')
  return [...new Set([n, bare].filter(x => x.length >= 2))]
}

/**
 * PROVENANCE: when the member's own words NAME a saved source (a watchlist) and a
 * symbol input carries, literally, that source's first N tickers, the model copied
 * them from what it was shown — the request was "from that list". Such a literal is
 * bound back to the source (a reference to it), so the list is read FRESH by id at
 * apply instead of trusting the copy. Explicit tickers ("chart SPY, QQQ…") are never
 * touched: only an exact ordered prefix of a source the message names is rebound,
 * and never into the op's own target (adding to a list is not reading from it).
 */
function bindCopiedLiterals(ops, refMap, host, message) {
  const text = ` ${norm(message)} `
  if (!host || text.trim() === '') return ops
  const sources = []
  for (const [short, t] of Object.entries(refMap || {})) {
    const kind = getTargetKind(t.kind)
    const snap = kind?.read?.(host, t.ref)
    if (!snap?.name) continue
    if (!names(snap.name).some(n => text.includes(` ${n} `))) continue
    for (const cap of allCapabilityNames().map(getCapability)) {
      if (cap.target === t.kind && cap.produces && cap.query && cap.peekSymbols) {
        sources.push({ short, target: t.ref, type: cap.produces, symbols: (cap.peekSymbols(snap) || []).map(s => String(s).toUpperCase()) })
      }
    }
  }
  if (!sources.length) return ops
  return ops.map((op) => {
    const cap = getCapability(op?.action)
    let args = op.args
    for (const [arg, type] of Object.entries(cap?.inputs || {})) {
      const v = args?.[arg]
      if (!Array.isArray(v) || !v.length) continue
      const lit = v.map(s => String(s || '').trim().toUpperCase())
      const src = sources.find(s => s.type === type && s.target !== op.target && lit.length <= s.symbols.length && lit.every((x, i) => s.symbols[i] === x))
      if (src) args = { ...args, [arg]: { from: src.short, top: lit.length } }
    }
    return args === op.args ? op : { ...op, args }
  })
}

export function bindSourceRefs(opsIn, refMap, { host = null, message = '' } = {}) {
  const ops = bindCopiedLiterals(opsIn, refMap, host, message)
  const aliases = new Set((ops || []).filter(o => getCapability(o?.action)?.produces && o.args?.as).map(o => String(o.args.as)))
  const added = new Map()
  const out = []
  for (const op of ops || []) {
    const cap = getCapability(op?.action)
    let args = op.args
    for (const [arg, type] of Object.entries(cap?.inputs || {})) {
      const v = args?.[arg]
      if (!isRef(v) || aliases.has(v.from)) continue
      const t = refMap?.[v.from]
      if (!t) continue
      const prod = producerFor(t.kind, type)
      if (!prod) continue
      const alias = `src_${v.from}`
      if (!added.has(alias)) {
        const blank = Object.fromEntries(Object.keys(prod.args?.properties || {}).map(k => [k, null]))
        // The SHORT ref, like every op the model wrote: targets are translated to real refs
        // exactly once, afterwards. (A real id here was translated a second time whenever it
        // happened to look like another target's short ref — list "m1" became the market.)
        added.set(alias, { action: prod.name, target: v.from, args: { ...blank, as: alias } })
      }
      args = { ...args, [arg]: { from: alias, top: v.top } }
    }
    out.push(args === op.args ? op : { ...op, args })
  }
  return [...added.values(), ...out]
}

/** A sentence if any reference is malformed or points at nothing it may use. */
export function checkRefs(ops, host = null) {
  // Producers count wherever they sit in the plan (they always run before any
  // consumer at apply) — the model sometimes lists the consumer first.
  const seen = new Map()                                // alias → produced type
  for (const op of ops || []) {
    const cap = getCapability(op?.action)
    if (cap?.produces && op.args?.as) seen.set(String(op.args.as), cap.produces)
  }
  for (const op of ops || []) {
    const cap = getCapability(op?.action)
    for (const [arg, type] of Object.entries(cap?.inputs || {})) {
      const v = op.args?.[arg]
      if (!isRef(v)) continue
      const inPlan = seen.get(v.from)
      const src = getOutputSource(v.from)
      if (inPlan == null && !(src && src.type === type && src.available())) {
        return `“${v.from}” isn't a result I can use here.`
      }
      if (inPlan != null && inPlan !== type) return `“${v.from}” doesn't produce ${type}.`
      if (v.top !== null && (v.top < 1 || v.top > MAX_TOP)) return `“top” must be between 1 and ${MAX_TOP}.`
    }
  }
  // A producer's own arguments are checked BEFORE anything is proposed (a screen
  // with an unknown field never reaches a proposal, let alone a write).
  for (const p of consumedProducers(ops)) {
    const why = getCapability(p.action).validateProduce?.(p.args, p.target, host)
    if (why) return why
  }
  return null
}

/** What will run, said before anything runs (for the proposal). */
export function pendingLines(ops, host = null) {
  const lines = []
  for (const p of consumedProducers(ops)) {
    const cap = getCapability(p.action)
    lines.push(cap.describeProduce ? cap.describeProduce(p.args, p.target, host) : `Run ${p.action}`)
  }
  for (const r of refsOf(ops)) {
    const src = getOutputSource(r.ref.from)
    if (src && !consumedProducers(ops).some(p => String(p.args.as) === r.ref.from)) lines.push(src.summary())
  }
  return [...new Set(lines)]
}

/**
 * SC-6: the first `top` of a source's ordered symbols, skipping the ones the member set aside BEFORE the cut ("the top 4 … but
 * not T12" is four others). `skip` is a Set of upper-case symbols read by #3802's reader (useAgent), or null. Pure.
 * → { picked, skipped: [the set-aside symbols the cut would otherwise have reached, upper case], short: fewer than `top` }
 */
export function takeTop(symbols, top, skip = null) {
  const all = symbols || []
  const n = top ?? MAX_TOP
  if (!skip || !skip.size) return { picked: all.slice(0, n), skipped: [], short: top != null && all.length < top }
  const up = (s) => String(s || '').toUpperCase()
  const picked = all.filter(s => !skip.has(up(s))).slice(0, n)
  // the part of the list the cut reached: up to the last symbol taken, or all of it when it ran out
  const reach = picked.length < n ? all : all.slice(0, all.indexOf(picked.at(-1)) + 1)
  const skipped = [...new Set(reach.filter(s => skip.has(up(s))).map(up))]
  return { picked, skipped, short: top != null && picked.length < top }
}

/**
 * Run the producers (fresh), substitute their actual symbols into the consumers.
 * → { ok:false, reason } | { ok:true, empty:boolean, ops, lines, outputs, skipped, short }
 * `ops` no longer contains the producers; substituted ops carry `trusted: true`
 * (their symbols came from UCT, not from model text). `skip` (SC-6): set-aside symbols left out BEFORE each `top` cut.
 */
export async function resolveRefs(ops, host, { skip = null } = {}) {
  const bad = checkRefs(ops, host)
  if (bad) return { ok: false, reason: bad }
  const producers = consumedProducers(ops)
  const outputs = new Map()
  const lines = []
  for (const p of producers) {
    const cap = getCapability(p.action)
    let res
    // The producer's own TARGET (e.g. which saved watchlist) travels with it.
    mark(`produce:${p.action}`)
    try { res = await cap.produce(p.args, host, p.target) } catch (e) { return { ok: false, reason: e?.message || 'that source could not be read' } }
    mark(`produced:${p.action}`, (res?.symbols || []).length)
    outputs.set(String(p.args.as), res)
    lines.push(res.summary)
  }
  for (const r of refsOf(ops)) {
    if (outputs.has(r.ref.from)) continue
    const src = getOutputSource(r.ref.from)
    let res
    mark(`resolve:${r.ref.from}`)
    try { res = await src.resolve(host) } catch (e) { return { ok: false, reason: e?.message || 'that result is not available' } }
    mark(`resolved:${r.ref.from}`, (res?.symbols || []).length)
    outputs.set(r.ref.from, res)
    lines.push(res.summary)
  }
  let empty = false
  const skipped = []                                    // SC-6: set-aside symbols left out before a cut
  let short = false                                     // …and a cut that then had fewer than asked
  const out = []
  for (const op of ops) {
    if (producers.includes(op)) continue
    const cap = getCapability(op?.action)
    let args = op.args
    let trusted = false
    const asked = {}                                    // arg → the `top` the member asked for
    for (const [arg] of Object.entries(cap?.inputs || {})) {
      const v = args?.[arg]
      if (!isRef(v)) continue
      const res = outputs.get(v.from)
      // "All of them" (top null) must be ALL of them: a producer that holds more than it could
      // hand over says so, and nothing is written — never a silent first-N.
      if (v.top == null && Number(res?.count) > (res?.symbols || []).length) {
        const n = Number(res.count).toLocaleString()
        return { ok: false, reason: `that's ${n} stocks — more than the ${(res.symbols || []).length.toLocaleString()} I put in one request. Narrow it (add a condition) or say how many (e.g. the top 200)` }
      }
      // ⛔ "The top 10" of a ranking whose field has no values would be an arbitrary 10: refused.
      if (v.top != null && res?.unranked) {
        const { label, dir } = res.unranked
        return { ok: false, reason: `${label} data is unavailable for those results, so the ${dir === 'asc' ? 'lowest' : 'highest'} ${v.top} by ${label} can't be established from the available data — nothing was added` }
      }
      const t = takeTop(res?.symbols, v.top, skip)
      const picked = t.picked
      for (const s of t.skipped) if (!skipped.includes(s)) skipped.push(s)
      if (t.skipped.length && t.short) short = true
      if (!picked.length) empty = true
      args = { ...args, [arg]: picked }
      asked[arg] = v.top
      trusted = true
    }
    out.push(trusted ? { ...op, args, trusted: true, asked } : op)
  }
  return { ok: true, empty, ops: out, lines, outputs, skipped, short }
}

/**
 * (exclude-symbol) BEFORE the card: the reference-fed ops with the symbols a STANDING source holds now (the last screen …), taken
 * exactly as resolveRefs takes them at Apply (after `top`) — for the member's set-aside reading only; nothing runs, nothing is
 * written. A reference to a producer in this plan (it runs at Apply), or to a source not available / not readable now, is not
 * previewed (`complete: false`): the Apply-time reading still stands for it. → { ops: [substituted ops], complete }
 */
export async function previewRefs(ops, host, { skip = null } = {}) {
  const produced = new Set(consumedProducers(ops).map(p => String(p.args?.as)))
  const out = []
  const skipped = []
  let short = false
  let complete = true
  for (const op of ops || []) {
    const cap = getCapability(op?.action)
    let args = op.args
    let fed = false
    for (const [arg] of Object.entries(cap?.inputs || {})) {
      const v = args?.[arg]
      if (!isRef(v)) continue
      const src = produced.has(v.from) ? null : getOutputSource(v.from)
      let res = null
      if (src && src.available?.() !== false) { try { res = await src.resolve(host) } catch { res = null } }
      if (!res) { complete = false; fed = false; break }
      const t = takeTop(res.symbols, v.top, skip)       // SC-6: as resolveRefs takes them at Apply, set-aside ones skipped first
      for (const s of t.skipped) if (!skipped.includes(s)) skipped.push(s)
      if (t.skipped.length && t.short) short = true
      args = { ...args, [arg]: t.picked }
      fed = true
    }
    if (fed) out.push({ ...op, args, trusted: true })
  }
  return { ops: out, complete, skipped, short }
}

/**
 * Replace every op whose capability can EXPAND (and whose inputs are concrete)
 * with the ordinary ops it stands for. → { ok:false, reason } | { ok:true, ops, lines }
 * `lines` are the expansions' own receipt lines (used only once the ops landed).
 */
export function expandOps(ops) {
  const out = []
  const lines = []
  const proposal = []
  let k = 0
  for (const op of ops || []) {
    const cap = getCapability(op?.action)
    const pending = Object.keys(cap?.inputs || {}).some(a => isRef(op.args?.[a]))
    if (!cap?.expand || pending) { out.push(op); continue }
    k += 1
    const r = cap.expand(op.args || {}, { key: k, asked: op.asked || {}, target: op.target })
    if (r.error) return { ok: false, reason: r.error }
    // `fromExpand` groups the ops one request stands for (the planner's op budget
    // counts the REQUEST, not its expansion); `trusted` carries over (symbols that
    // came from UCT's own Screener / saved list are not looked up again).
    out.push(...r.ops.map(o => inheritStep({ ...o, fromExpand: k, ...(op.trusted ? { trusted: true } : {}) }, [op])))
    if (r.line) lines.push(r.line)
    if (r.proposal) proposal.push(r.proposal)
  }
  return { ok: true, ops: out, lines, proposal, expanded: k > 0 }
}
