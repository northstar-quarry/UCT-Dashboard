// CAPABILITY REGRESSION — the SERVER REPLAY recording (#4008's gap: no CI path sent a corpus plan through the server).
//
// The faithful model (testing/harness.jsx `faithful`) answers a case's canonical plan in the browser only; the server's
// gate between the model and the browser (turn.expand_compact_ops → turn.sanitize_envelope, with the context refs
// turn._context_refs reads) never saw one, so a plan the browser runs but the server refuses was invisible (every
// model-planned multiChart.set asked "Which one do you mean?" in production). Each plan the faithful model ANSWERS is
// recorded here with the request it answered, and serverReplay.test.jsx keeps tests/fixtures/agent_capreg_server_replay.json
// current; tests/test_uct_agent_capreg_server_replay.py replays every row through the server's own functions.
//
// VALUE-FREE: the context is reduced to what the server's target check reads — each section's SHAPE (a list of entries
// or one object) and the `ref`s at the two positions a provider publishes one (a list entry, the section object). No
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

/** Record one answered plan (called by `faithful` with the turn request's body and the envelope it returns). */
export function recordServerReplay(body, env) {
  if (!replayLog.label) return
  const acts = new Set((env.ops || []).map(o => o.action))
  replayLog.rows.push({
    case: replayLog.label,
    step: replayLog.step,
    interpreter: body?.interpreter ?? null,
    context: refsOnly(body?.context),
    // the capabilities the request SENT for the plan's actions (their arg schemas: what expand_compact_ops checks against)
    capabilities: (body?.capabilities || []).filter(c => acts.has(c.name)),
    envelope: { disposition: env.disposition, ops: (env.ops || []).map(o => ({ action: o.action, target: o.target, args: o.args ?? {} })) },
  })
}
