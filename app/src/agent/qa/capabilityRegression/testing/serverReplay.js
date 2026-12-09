// CAPABILITY REGRESSION — the SERVER REPLAY recording (#4008's gap: no CI path sent a corpus plan through the server).
//
// The faithful model (testing/harness.jsx `faithful`) answers a case's canonical plan in the browser only; the server's
// gate between the model and the browser (turn.expand_compact_ops → turn.sanitize_envelope, with the context refs
// turn._context_refs reads) never saw one, so a plan the browser runs but the server refuses was invisible (every
// model-planned multiChart.set asked "Which one do you mean?" in production). Each plan the faithful model ANSWERS is
// recorded here with the request it answered, and serverReplay.test.jsx keeps tests/fixtures/agent_capreg_server_replay.json
// current; tests/test_uct_agent_capreg_server_replay.py replays every row through the server's own functions.
//
// VALUE-FREE: the context is reduced to what the server's target check reads for the plan — each TARGETED section's SHAPE
// (a list of entries or one object) and the targeted `ref`s, at the two positions a provider publishes one (a list entry,
// the section object), renamed by position to ref-shaped names (see `canonical`). No
// label, symbol, price or any other field of the context is kept. The plan's ops are the corpus's own (synthetic); the
// capabilities are the manifest entries the request sent for the plan's actions (schemas, no data).
export const replayLog = { label: null, step: null, rows: [] }

/** A request context → {section: [{ref}…] | {ref}}: only the sections that publish a ref, only the refs, shape kept. */
export function refsOnly(context) {
  const out = {}
  for (const [k, v] of Object.entries(context || {})) {
    if (Array.isArray(v)) {
      const refs = v.filter(e => e && typeof e === 'object' && !Array.isArray(e) && e.ref).map(e => ({ ref: String(e.ref) }))
      if (refs.length) out[k] = refs
    } else if (v && typeof v === 'object' && v.ref) out[k] = { ref: String(v.ref) }
  }
  return out
}

// an id minted at run time (a drawing's UUID, read from the context by a "$ctx:" arg) differs on every run: each distinct one
// becomes a stable placeholder of the same type ("uuid-1", "uuid-2", … in order of appearance), so the recording is
// deterministic. The server checks an id's TYPE (a string), never its value.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
function stableIds(v, seen) {
  if (typeof v === 'string' && UUID.test(v)) { if (!seen.has(v)) seen.set(v, `uuid-${seen.size + 1}`); return seen.get(v) }
  if (Array.isArray(v)) return v.map(x => stableIds(x, seen))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, stableIds(x, seen)]))
  return v
}

// RUN-INDEPENDENT REFS (CI #4014, rth-1 leg): the browser mints refs in the order the providers publish, and a section that
// loads asynchronously (the price alerts list) is in some requests and not others — it adds a section AND shifts every
// later ref (agent a2 → a4). So a row keeps only what the server's target check needs for THIS plan: the sections its ops
// name a ref of (as a target or in an arg), each with only those entries, shape kept (a list entry, or the section
// object), and every kept ref renamed by position, the ops' targets and args renamed the same way.
// ⛔ REF-SHAPED NAMES (AUDIT-1 #4014): the server gates on a ref's SHAPE in places (turn_v2._SHORT_REF
// ^[a-z]{1,3}\d{1,3}$, e.g. the refs a done step added), so a renamed ref is shaped like a production one: the kept
// sections, in key order, get the letters a, b, … z, ba, bb, … (a letter code no plan alias can collide with is skipped);
// a section object is `<letters>0`, a list entry at position i is `<letters><i+1>`. Deterministic, never two alike.
// ⛔ WHAT THE REDUCTION CAN NO LONGER SEE: a server defect that depends on an entry the plan does not name (a sibling,
// a section's count or length), or on the ORDER / numbering of the refs the browser minted. AUDIT-2: a future server
// check that reads siblings or counts must update canonical() first, or its rows replay an incomplete context.
export const REF_SHAPE = /^[a-z]{1,3}\d{1,3}$/              // turn_v2._SHORT_REF
const lettersOf = (n) => { let s = ''; do { s = String.fromCharCode(97 + (n % 26)) + s; n = Math.floor(n / 26) } while (n > 0); return s }
function canonical(context, ops) {
  const full = refsOnly(context)
  const where = new Map()                   // original ref → [section, position | null]
  for (const [k, v] of Object.entries(full)) {
    if (Array.isArray(v)) v.forEach((e, i) => where.set(e.ref, [k, i]))
    else where.set(v.ref, [k, null])
  }
  const named = new Set()
  const walk = (x) => { if (typeof x === 'string' && where.has(x)) named.add(x); else if (Array.isArray(x)) x.forEach(walk); else if (x && typeof x === 'object') Object.values(x).forEach(walk) }
  for (const o of ops) { walk(o.target); walk(o.args) }
  const aliases = new Set()
  const aliasWalk = (x) => { if (Array.isArray(x)) x.forEach(aliasWalk); else if (x && typeof x === 'object') for (const [k, y] of Object.entries(x)) { if (k === 'as' && typeof y === 'string') aliases.add(y); else aliasWalk(y) } }
  for (const o of ops) aliasWalk(o.args)
  const sections = [...new Set([...named].map(r => where.get(r)[0]))].sort()
  const prefix = {}
  let code = 0
  for (const k of sections) {
    const size = Array.isArray(full[k]) ? full[k].length : 0
    if (size > 998) throw new Error(`serverReplay: section ${k} has ${size} entries; a ref-shaped name holds 3 digits`)
    while ([...aliases].some(a => a.startsWith(lettersOf(code)) && /^\d+$/.test(a.slice(lettersOf(code).length)))) code++
    prefix[k] = lettersOf(code++)
  }
  const name = new Map([...named].map(r => { const [k, i] = where.get(r); return [r, `${prefix[k]}${i === null ? 0 : i + 1}`] }))
  for (const n of name.values()) if (!REF_SHAPE.test(n)) throw new Error(`serverReplay: renamed ref ${n} is not ref-shaped`)
  const ctx = {}
  for (const k of sections) {
    const v = full[k]
    ctx[k] = Array.isArray(v) ? v.filter(e => named.has(e.ref)).map(e => ({ ref: name.get(e.ref) })) : { ref: name.get(v.ref) }
  }
  const rename = (x) => (typeof x === 'string' && name.has(x) ? name.get(x)
    : Array.isArray(x) ? x.map(rename) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, rename(y)])) : x)
  return { context: ctx, ops: ops.map(o => ({ ...o, target: rename(o.target), args: rename(o.args) })), name }
}

/** Record one answered plan (called by `faithful` with the turn request's body and the envelope it returns). */
export function recordServerReplay(body, env) {
  if (!replayLog.label) return
  const acts = new Set((env.ops || []).map(o => o.action))
  const ops = stableIds((env.ops || []).map(o => ({ action: o.action, target: o.target, args: o.args ?? {} })), new Map())
  const c = canonical(body?.context, ops)
  replayLog.rows.push({
    case: replayLog.label,
    step: replayLog.step,
    interpreter: body?.interpreter ?? null,
    context: c.context,
    // the capabilities the request SENT for the plan's actions (their arg schemas: what expand_compact_ops checks against)
    capabilities: (body?.capabilities || []).filter(c2 => acts.has(c2.name)),
    envelope: { disposition: env.disposition, ops: c.ops },
    // PLAN REPAIR a3k (blind review F1 #4152): the target adapters the request said accept each KEPT ref (body.refTargets), under
    // the ref's renamed name — so tests/test_uct_agent_capreg_server_replay.py holds every correct plan to zero a3k faults
    ...(body?.refTargets && typeof body.refTargets === 'object'
      ? { refTargets: Object.fromEntries([...c.name].filter(([orig]) => Array.isArray(body.refTargets[orig])).map(([orig, n]) => [n, [...body.refTargets[orig]]])) }
      : {}),
  })
}
