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

import { getCapability, getOutputSource, getTargetKind, isRef, allCapabilityNames, givesType, isFixedOutputSource, outputSourceClash } from './capabilities'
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
 * KEPT answers (research-to-execution): a QUERY whose capability declares `keeps` (a type, or a list) is ANSWERED when
 * the request is proposed — the member sees it — and keeps its result under its `as` name, a standing source
 * (registerOutputSourceFamily). A later op references it like a producer; at APPLY the reference is resolved from what
 * was KEPT (exactly what the member saw), never by asking again, and the kept op is not answered a second time.
 */
export function keptAnswers(ops) {
  const wanted = new Set(refsOf(ops).map(r => r.ref.from))
  return (ops || []).filter(op => getCapability(op?.action)?.keeps && typeof op.args?.as === 'string' && wanted.has(op.args.as))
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
export const nameClash = (name) => `“${name}” could mean one of UCT's own results or your study's result, so I didn't change anything. Ask again and say which one you mean.`

export function checkRefs(ops, host = null) {
  // Producers count wherever they sit in the plan (they always run before any
  // consumer at apply) — the model sometimes lists the consumer first.
  const seen = new Map()                                // alias → produced type (or types: a kept answer)
  const keptNames = new Set()
  for (const op of ops || []) {
    const cap = getCapability(op?.action)
    if (cap?.produces && op.args?.as) seen.set(String(op.args.as), cap.produces)
    else if (cap?.keeps && typeof op.args?.as === 'string') { seen.set(op.args.as, cap.keeps); keptNames.add(op.args.as) }
  }
  for (const op of ops || []) {
    const cap = getCapability(op?.action)
    for (const [arg, type] of Object.entries(cap?.inputs || {})) {
      const v = op.args?.[arg]
      if (!isRef(v)) continue
      const inPlan = seen.get(v.from)
      // ⛔ (merge 12-02) a name that is BOTH one of UCT's fixed results (lastScreen) and a kept result (a study kept under it, in this
      // plan or earlier) is ambiguous: asked, never resolved to the fixed source behind the member's back
      if ((keptNames.has(v.from) && isFixedOutputSource(v.from)) || outputSourceClash(v.from)) return nameClash(v.from)
      const src = getOutputSource(v.from)
      if (inPlan == null && !(src && givesType(src.type, type) && src.available())) {
        return `“${v.from}” isn't a result I can use here.`
      }
      if (inPlan != null && !givesType(inPlan, type)) return `“${v.from}” doesn't produce ${type}.`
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

/**
 * A sentence when a referenced STANDING result (a source or a kept answer, never a producer that has not run yet) is
 * available but EMPTY (its `empty()`): there is nothing to propose — said plainly, and nothing runs. null otherwise.
 */
// the one sentence for a standing result with nothing to use (an empty study, or one whose every row the member set aside: the
// model-bound record of both is THIS text, so it never tells them apart)
export const emptyRefText = (emptyText) => `${emptyText || 'That result is empty'}, so I didn't create or change anything.`

export function emptyRefs(ops) {
  const producers = new Set(consumedProducers(ops).map(p => String(p.args.as)))
  for (const r of refsOf(ops)) {
    if (producers.has(r.ref.from)) continue
    const src = getOutputSource(r.ref.from)
    if (src && typeof src.empty === 'function' && src.available() && src.empty()) return emptyRefText(src.emptyText)
  }
  return null
}

/**
 * AUDIT-1 Q2: would this pending plan hit executor.js's "mixed" rail at APPLY? A consumer that EXPANDS once its reference
 * resolves (it will create widgets: widget.addCharts, study.openCharts) beside a change to another EXISTING target is
 * refused there — so it is said now, and no card is offered for it.
 */
export function expandMixes(plan, ops) {
  const expanders = new Set((ops || []).filter((o) => {
    const c = getCapability(o?.action)
    return !!c?.expand && Object.keys(c.inputs || {}).some(a => isRef(o.args?.[a]))
  }).map(o => String(o.target)))
  if (!expanders.size) return false
  return (plan?.plans || []).some(p => !p.virtual && !expanders.has(String(p.ref)))
}

/**
 * AUDIT-2 L1(b): a reference whose source refuses this consumer (a source's `refuseFor`: a kept study result whose model
 * level is not `values`, feeding a write that persists without provenance — watchlist.add) → that source's sentence.
 * A consumer that persists its own provenance declares `carriesProvenance` (widget.addCharts, study.openCharts). null = ok.
 */
export function persistRefusals(ops) {
  for (const r of refsOf(ops)) {
    const src = getOutputSource(r.ref.from)
    if (!src || typeof src.refuseFor !== 'function' || !src.available()) continue
    const why = src.refuseFor(r.op.action, getCapability(r.op.action)?.carriesProvenance === true)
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

// A producer's receipt notes (e.g. SC-8's past-day caveats), when it returns them apart from its summary: ONE receipt line
// each, never joined into one long line (a restored receipt cuts each line at 300 characters: present.js itemFromTurn)
const noteLines = (res) => (Array.isArray(res?.notes) ? res.notes.filter(n => typeof n === 'string' && n.trim()).map(n => n.trim()) : [])

/**
 * Run the producers (fresh), substitute their actual symbols into the consumers.
 * → { ok:false, reason } | { ok:true, empty:boolean, ops, lines, outputs }
 * `ops` no longer contains the producers; substituted ops carry `trusted: true`
 * (their symbols came from UCT, not from model text).
 */
// `setAside(symbol)` (optional): does the member's request set this ticker aside ("chart them all except X")? See below.
const symbolOf = (it) => (typeof it === 'string' ? it : it?.symbol) || null

/**
 * (merge 12-02) BEFORE the card: what the member's set-aside tickers take out of the study results this request uses — read from
 * the KEPT rows exactly as resolveRefs will at Apply (after `top`). → null (no study result feeds it) | { left: [tickers], total, kept,
 * emptyText }. Member-facing only: the caller never puts `left` or the counts into anything model-bound (records, history).
 */
export async function studySetAsidePreview(ops, host, setAside) {
  if (typeof setAside !== 'function') return null
  const left = new Set()
  let total = 0
  let kept = 0
  let emptyText = null
  let fed = false                                     // a study result feeds this request (null otherwise)
  for (const r of refsOf(ops)) {
    const src = getOutputSource(r.ref.from)
    if (!src || !givesType(src.type, r.type) || !src.available()) continue
    let res
    try { res = await src.resolve(host, r.type) } catch { continue }
    if (!res?.provenance) continue
    fed = true
    emptyText = emptyText || src.emptyText || null
    const list = Array.isArray(res.items) ? res.items : (res.symbols || [])
    for (const it of list.slice(0, r.ref.top ?? MAX_TOP)) {
      total += 1
      const s = symbolOf(it)
      if (s && setAside(s)) left.add(s)
      else kept += 1
    }
  }
  return fed ? { left: [...left], total, kept, emptyText } : null
}

export async function resolveRefs(ops, host, { setAside = null } = {}) {
  const bad = checkRefs(ops, host)
  if (bad) return { ok: false, reason: bad }
  const producers = consumedProducers(ops)
  const kept = keptAnswers(ops)                         // answered when proposed: resolved below from what they kept
  const outputs = new Map()
  const srcKey = (from, type) => `${from}|${type}`
  const lines = []
  for (const p of producers) {
    const cap = getCapability(p.action)
    let res
    // The producer's own TARGET (e.g. which saved watchlist) travels with it.
    mark(`produce:${p.action}`)
    try { res = await cap.produce(p.args, host, p.target) } catch (e) { return { ok: false, reason: e?.message || 'that source could not be read' } }
    mark(`produced:${p.action}`, (res?.symbols || []).length)
    outputs.set(String(p.args.as), res)
    lines.push(res.summary, ...noteLines(res))
  }
  for (const r of refsOf(ops)) {
    if (outputs.has(r.ref.from) || outputs.has(srcKey(r.ref.from, r.type))) continue
    const src = getOutputSource(r.ref.from)
    // a kept answer's result is gone (or a source stopped being available) between the proposal and its Apply: nothing runs
    if (!src || !givesType(src.type, r.type) || !src.available()) return { ok: false, reason: `“${r.ref.from}” isn't a result I can use any more — ask again` }
    // AUDIT-2 L1(b), at Apply too (fail closed): a consumer this source refuses gets nothing
    const refused = typeof src.refuseFor === 'function' ? src.refuseFor(r.op.action, getCapability(r.op.action)?.carriesProvenance === true) : null
    if (refused) return { ok: false, reason: refused.replace(/\.? Nothing was changed\.$/, '') }
    let res
    mark(`resolve:${r.ref.from}`)
    try { res = await src.resolve(host, r.type) } catch (e) { return { ok: false, reason: e?.message || 'that result is not available' } }
    mark(`resolved:${r.ref.from}`, (res?.items || res?.symbols || []).length)
    outputs.set(srcKey(r.ref.from, r.type), res)
    if (res?.summary && !lines.includes(res.summary)) lines.push(res.summary)
  }
  let empty = false
  const provenance = []
  const leftOut = new Set()                             // (merge 12-02) the set-aside tickers that WERE in the result: member-only
  const out = []
  for (const op of ops) {
    // a kept answer (any `keeps` query) was answered when the request was proposed: never answered again at Apply
    if (producers.includes(op) || kept.includes(op) || getCapability(op?.action)?.keeps) continue
    const cap = getCapability(op?.action)
    let args = op.args
    let trusted = false
    let tag = null                                      // AUDIT-1 Q1: the model-isolated result this op's values came from
    const asked = {}                                    // arg → the `top` the member asked for
    for (const [arg, type] of Object.entries(cap?.inputs || {})) {
      const v = args?.[arg]
      if (!isRef(v)) continue
      const res = outputs.get(v.from) || outputs.get(srcKey(v.from, type))
      // a typed source may hand over `items` (e.g. study rows: {symbol, date}); a ticker list is `symbols`
      const list = Array.isArray(res?.items) ? res.items : (res?.symbols || [])
      // "All of them" (top null) must be ALL of them: a producer that holds more than it could
      // hand over says so, and nothing is written — never a silent first-N.
      if (v.top == null && Number(res?.count) > list.length) {
        const n = Number(res.count).toLocaleString()
        return { ok: false, reason: `that's ${n} stocks — more than the ${list.length.toLocaleString()} I put in one request. Narrow it (add a condition) or say how many (e.g. the top 200)` }
      }
      // ⛔ "The top 10" of a ranking whose field has no values would be an arbitrary 10: refused.
      if (v.top != null && res?.unranked) {
        const { label, dir } = res.unranked
        return { ok: false, reason: `${label} data is unavailable for those results, so the ${dir === 'asc' ? 'lowest' : 'highest'} ${v.top} by ${label} can't be established from the available data — nothing was added` }
      }
      let picked = list.slice(0, v.top ?? MAX_TOP)
      // ⛔ (merge 12-02) a ticker the member's OWN words set aside ("chart them all except X": chartRail.tickerSetAside) is never
      // written from a model-isolated result: the model cannot drop it (it never sees the result) and the card names no symbol.
      // Applied after `top` (never a row past the N approved); everything set aside → empty, and nothing runs.
      if (res?.provenance && typeof setAside === 'function') picked = picked.filter(it => { const s = symbolOf(it); if (s && setAside(s)) { leftOut.add(s); return false } return true })
      if (!picked.length) empty = true
      args = { ...args, [arg]: picked }
      // a source that says its values are PROVENANCE-tracked (a kept study result): the op and what it used are tagged
      if (res?.provenance) { tag = v.from; provenance.push({ alias: v.from, items: picked }) }
      asked[arg] = v.top
      trusted = true
    }
    out.push(trusted ? { ...op, args, trusted: true, asked, ...(tag ? { provenance: tag } : {}) } : op)
  }
  return { ok: true, empty, ops: out, lines, outputs, provenance, setAside: [...leftOut] }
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
    out.push(...r.ops.map(o => inheritStep({ ...o, fromExpand: k, ...(op.trusted ? { trusted: true } : {}), ...(op.provenance ? { provenance: op.provenance } : {}) }, [op])))
    if (r.line) lines.push(r.line)
    if (r.proposal) proposal.push(r.proposal)
  }
  return { ok: true, ops: out, lines, proposal, expanded: k > 0 }
}
