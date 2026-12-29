// The only module that knows the /api/agent/* wire shapes.
import { ledgerMode } from './ledger/flag'
import { parseRatio, expandRatioTickers } from '../lib/ratioSymbol'

const FAILED = "UCT Agent couldn't complete that request. No changes were made."

async function post(url, body) {
  let r
  try {
    r = await fetch(url, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    return { ok: false, error: 'Could not reach UCT. Check your connection.' }
  }
  let data = null
  try { data = await r.json() } catch { /* empty */ }
  if (!r.ok) return { ok: false, status: r.status, error: (data && typeof data.detail === 'string' && data.detail) || "UCT Agent couldn't complete that request. No changes were made." }
  return { ok: true, data }
}

// ⛔ THE TURN-REPLY BOUNDARY (P2-A2, 2026-10-25): a 2xx is not a turn. The server's own gate
// (turn.sanitize_envelope) always sends {conversationId, envelope: {disposition, ops…}}; anything else
// — an empty or non-JSON body (an edge page, a proxy), no envelope, an unknown disposition, ops that are
// not a list of actions — is a FAILED turn here, before any caller reads it. Nothing runs from it, so
// "No changes were made" is true. A real server failure (an error status, an SSE error) is unchanged.
const TURN_DISPOSITIONS = new Set(['answer', 'clarify', 'apply', 'propose', 'unsupported'])
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
export function turnReply(res) {
  if (!res?.ok) return res
  const d = res.data
  const env = isObj(d) ? d.envelope : null
  const q = isObj(env) ? env.question : null
  const ok = isObj(env) && TURN_DISPOSITIONS.has(env.disposition)
    && (d.conversationId == null || typeof d.conversationId === 'string')
    && (env.ops == null || (Array.isArray(env.ops) && env.ops.every(o => isObj(o) && typeof o.action === 'string')))
    && (env.reply == null || typeof env.reply === 'string')
    && (q == null || (isObj(q) && (q.choices == null || Array.isArray(q.choices))))
    && (env.need_groups == null || Array.isArray(env.need_groups))
  if (ok) noteSettle(d)
  return ok ? res : { ok: false, status: res.status, malformed: true, error: FAILED }
}

// T-002: a turn's reply may ask to be told when its message is DONE (`nameAfterSettle`: the chat is still unnamed, and its
// one naming call waits until no reroute / repair / rail challenge of this request can still need that call). useAgent's
// send() says so once the message has finished (settleTurns), NEVER awaited: the member's turn never waits on it.
// The reply names its request (`settleRequest`); the settle sends it back, so a late settle never names on a newer request.
const settlePending = new Map()
function noteSettle(d) {
  if (d.nameAfterSettle === true && typeof d.conversationId === 'string' && d.conversationId && Number.isInteger(d.settleRequest)) settlePending.set(d.conversationId, d.settleRequest)
}
export function settleTurns() {
  for (const [cid, request] of [...settlePending]) {
    settlePending.delete(cid)
    void post('/api/agent/settle', { conversationId: cid, request })      // post never rejects; its answer is not read
  }
}
export function _resetSettle() { settlePending.clear() }

// ⛔ ADR-005 L5: an object marked `isolated: true` (an MD-1 envelope of a model-isolated kind, L2) never
// leaves the browser in a model request — removed at any depth from the request's model-bound parts, and
// the removal is counted (never its content). L6 strips again on the server: neither layer trusts the other.
const MODEL_BOUND = ['context', 'pending', 'reference', 'repair', 'history', 'memory']
let isolationDropped = 0
export const isolationDrops = () => isolationDropped
const DROP = Symbol('isolated')
function stripIsolated(v) {
  if (Array.isArray(v)) return v.map(stripIsolated).filter(x => x !== DROP)
  if (v && typeof v === 'object') {
    if (v.isolated === true) { isolationDropped += 1; return DROP }
    const out = {}
    for (const [k, x] of Object.entries(v)) { const y = stripIsolated(x); if (y !== DROP) out[k] = y }
    return out
  }
  return v
}
export function modelSafeBody(body) {
  if (!body || typeof body !== 'object') return body
  const before = isolationDropped
  const out = { ...body }
  for (const k of MODEL_BOUND) {
    if (!(k in out)) continue
    const y = stripIsolated(out[k])
    if (y === DROP) delete out[k]
    else out[k] = y
  }
  if (isolationDropped > before) {
    try { console.warn(`[uct-agent] removed ${isolationDropped - before} isolated value(s) from a model request (ADR-005 L5)`) } catch { /* ignore */ }
  }
  return out
}
export const agentTurn = async (body) => turnReply(await post('/api/agent/turn', modelSafeBody(withTurnLedger(body))))

// M1 ON-2 (the switch): a v1 turn body carries `ledger: 'on'` ONLY when the effective ledger mode (ledger/flag.js:
// min(browser key, server config), read now, per request) is `on` — the server then asks the model for step items, and
// only if ITS own mode for this admin is `on` too. Off or shadow the key is never sent (a caller's own `ledger` is dropped),
// and a body that had none is returned as the very same object (off identity).
export function withTurnLedger(body) {
  if (!body || typeof body !== 'object') return body
  let on = false
  try { on = ledgerMode() === 'on' } catch { on = false }
  return on ? { ...body, ledger: 'on' } : withoutLedger(body)
}
// Every OTHER turn sender (planner v2's turn / resume / step result): `ledger` never reaches the wire, whoever set it
// (AUDIT-2 F1). A body without one is the very same object.
export function withoutLedger(body) {
  if (!body || typeof body !== 'object' || !('ledger' in body)) return body
  const { ledger: _dropped, ...rest } = body
  return rest
}

/**
 * The same turn as `agentTurn`, over POST /api/agent/turn/stream (text/event-stream). `onEvent` gets
 * the server's early events — {t:'delta', text} (an answer's reply as written), {t:'retract'} (drop
 * it: a web search follows), {t:'status', stage} — and the result is EXACTLY agentTurn's: the final
 * event is /api/agent/turn's own JSON. Exactly ONE request per turn: an unexpected reply (an error
 * status, or anything but an event stream) is a failed turn, never re-sent on /api/agent/turn.
 * Kill switch: localStorage `uct.agent.stream = '0'` always asks the old way (before any request).
 */
export function streamingEnabled() {
  try { return globalThis.localStorage?.getItem('uct.agent.stream') !== '0' } catch { return true }
}
// Whether THIS server streams turns (GET /api/agent/config, read once when the Agent opens). Until it
// has answered yes, every turn is asked the old way — a server with streaming off sees no change at all.
let serverStream = { on: false, nl1: false, data: false, scan: false, kinds: null, news: false, planner: 'v1', coach: false, routingV2: false, ledger: 'off', study: false, planRepair: false, carryover: false, chooseLines: false, v2TargetCheck: null, targetRoles: false, v2Fastpath: 'all', v2Ask: false, failed: false, inflight: null, at: 0 }
const CONFIG_TTL_MS = 5 * 60 * 1000
export function loadAgentConfig() {
  if (serverStream.inflight) return serverStream.inflight
  if (serverStream.at && Date.now() - serverStream.at < CONFIG_TTL_MS) return Promise.resolve(serverStream.on)
  serverStream.inflight = fetch('/api/agent/config', { credentials: 'include', cache: 'no-store' })
    .then(r => (r.ok ? r.json() : null))
    .then((c) => {
      serverStream.on = !!(c && c.stream === true); serverStream.nl1 = !!(c && c.nl1 === true)
      serverStream.data = !!(c && c.data === true); serverStream.scan = !!(c && c.scan === true)
      serverStream.kinds = serverStream.data && Array.isArray(c.data_kinds) ? c.data_kinds.filter(k => typeof k === 'string') : null
      serverStream.news = !!(c && c.news === true); serverStream.failed = false
      serverStream.planner = c && c.planner === 'v2' ? 'v2' : 'v1'
      serverStream.coach = !!(c && c.coach === true)          // Wave 3 (UCT_AGENT_COACH): false unless the server says true
      serverStream.routingV2 = !!(c && c.routing_v2 === true)  // NLM-1 (UCT_AGENT_ROUTING_V2): false unless the server says true
      serverStream.ledger = c && (c.ledger === 'shadow' || c.ledger === 'on') ? c.ledger : 'off'   // M1 (UCT_AGENT_LEDGER): absent = off
      serverStream.study = !!(c && c.study === true)            // Research S4 (UCT_AGENT_STUDY, a listed admin only): absent = off
      serverStream.carryover = !!(c && c.carryover === true)    // carry-over tools (UCT_AGENT_CARRYOVER, default OFF): absent = off
      serverStream.chooseLines = !!(c && c.choose_lines === true)  // tool-choice lines (UCT_AGENT_CHOOSE_LINES, default OFF): absent = off
      serverStream.planRepair = !!(c && c.plan_repair === true)  // PLAN REPAIR (UCT_AGENT_PLAN_REPAIR): absent = off
      serverStream.railRepair = !!(c && c.rail_repair === true)  // R1 RAIL CHALLENGE (UCT_AGENT_RAIL_REPAIR_ENABLED, admin): absent = off
      serverStream.revertException = !!(c && c.revert_exception === true)  // GAP 2 REVERT EXCEPTION (UCT_AGENT_REVERT_EXCEPTION_ENABLED, admin): absent = off
      // v2 target check (UCT_AGENT_V2_TARGET_CHECK_ENABLED, default OFF): "apply" | "card"; absent (or anything else) = off
      serverStream.v2TargetCheck = c && (c.v2_target_check === 'apply' || c.v2_target_check === 'card') ? c.v2_target_check : null
      serverStream.v2Ask = !!(c && c.v2_ask === true)  // v2 structured ask (UCT_AGENT_V2_ASK_ENABLED, default OFF): absent = off
      serverStream.v2LayoutRefs = !!(c && c.v2_layout_refs === true)  // V2 LAYOUT REFS (UCT_AGENT_V2_LAYOUT_REFS_ENABLED, admin, DARK): absent = off
      serverStream.v2Fastpath = c && c.v2_fastpath === 'yield' ? 'yield' : 'all'   // v2 fast-path yield (UCT_AGENT_V2_FASTPATH_YIELD_ENABLED=1; planner v2 + v2_ask only): absent = all
      serverStream.targetRoles = !!(c && c.target_roles === true)  // target vs reference (UCT_AGENT_TARGET_ROLES_ENABLED, default OFF): absent = off
      serverStream.at = Date.now(); return serverStream.on
    })
    .catch(() => { serverStream.failed = true; return serverStream.on })
    .finally(() => { serverStream.inflight = null })
  return serverStream.inflight
}
export const serverStreams = () => serverStream.on && streamingEnabled()
// NL-1: whether THIS server serves it (UCT_AGENT_NL1). False until the config has answered yes, and on any error.
export const serverServesNl1 = () => serverStream.nl1 === true
// PROGRAM MD-1 / SC-1: whether THIS server serves the data gateway (UCT_AGENT_DATA) and its scan kinds (UCT_AGENT_SCAN).
// False until the config has answered yes, and on any error — so nothing reads the gateway while it is dark.
export const serverServesData = () => serverStream.data === true
export const serverServesScan = () => serverStream.data === true && serverStream.scan === true
// #621: the kinds THIS server activates (UCT_AGENT_DATA_KINDS -> config `data_kinds`), or null while the gateway is
// dark, the list is missing, or the config has not answered. A capability reads a kind only when it is listed here.
export const serverDataKinds = () => (serverStream.data === true && Array.isArray(serverStream.kinds) ? [...serverStream.kinds] : null)
// News -> Agent (UCT_AGENT_NEWS): true / false once the config has answered (false on any error, or an Agent this
// server does not serve), null while it has not.
export const serverNewsState = () => (serverStream.at ? serverStream.news === true : (serverStream.failed ? false : null))
export const _resetAgentConfig = () => { serverStream = { on: false, nl1: false, data: false, scan: false, kinds: null, news: false, planner: 'v1', coach: false, routingV2: false, ledger: 'off', study: false, planRepair: false, carryover: false, chooseLines: false, v2TargetCheck: null, targetRoles: false, v2Fastpath: 'all', v2Ask: false, failed: false, inflight: null, at: 0 } }
// carry-over tools (UCT_AGENT_CARRYOVER -> config `carryover`, default OFF): false until the config has answered true, and on
// any error. Off, every request is master's (carryover.js routeWith).
export const serverCarryover = () => serverStream.carryover === true
// tool-choice lines (UCT_AGENT_CHOOSE_LINES -> config `choose_lines`, default OFF): false until the config has answered true,
// and on any error. Off, no manifest entry carries `choose` (capabilities.manifestFor ctx.chooseLines).
export const serverChooseLines = () => serverStream.chooseLines === true
// v2 target check (config `v2_target_check`, default OFF): null until the config has answered "apply" / "card", and on any error
// (ONE gate, at load: only the exact strings "apply" / "card" are ever stored; anything else, absent or an error is null)
export const serverV2TargetCheck = () => serverStream.v2TargetCheck
/** v2 fast-path yield: 'yield' only when the server said so (and its planner is v2); otherwise 'all' (today). */
// (arming precondition) the yield drops the readers' local asks (clarify-target, clarify-count), so it holds only when v2 can ask:
// the structured ask (config `v2_ask`, UCT_AGENT_V2_ASK_ENABLED=1) must be on too
export const serverV2Fastpath = () => (serverStream.v2Fastpath === 'yield' && serverStream.planner === 'v2' && serverStream.v2Ask === true ? 'yield' : 'all')
// target vs reference (config `target_roles`, default OFF): false until the config has answered true, and on any error
export const serverTargetRoles = () => serverStream.targetRoles === true
// v2 structured ask (config `v2_ask`, default OFF): false until the config has answered true, and on any error. Only then does a
// v2 step result say `asked` — while off, every step-result body is master's (AUDIT B1, #4368)
export const serverV2Ask = () => serverStream.v2Ask === true
// V2 LAYOUT REFS (config `v2_layout_refs`, admin only, DARK): false until the config has answered exactly true, and on any error.
// Off, the v2 context and step bodies are master's byte for byte (C:/w/pl-notes/V2-CHART-REFS-1210.md).
export const serverV2LayoutRefs = () => serverStream.v2LayoutRefs === true
// Research S4 (UCT_AGENT_STUDY + UCT_AGENT_STUDY_USERS -> config `study`, a listed admin only): false until the config has
// answered true, and on any error.
export const serverServesStudy = () => serverStream.study === true
// PLAN REPAIR (UCT_AGENT_PLAN_REPAIR -> config `plan_repair`): false until the config has answered true, and on any error. Only
// then does the browser compute and send refTargets (a3k) — while off, every turn request is master's (blind review B1, #4152).
export const serverPlanRepair = () => serverStream.planRepair === true
export const serverRailRepair = () => serverStream.railRepair === true
export const serverRevertException = () => serverStream.revertException === true
// Wave 3 COACH (UCT_AGENT_COACH -> config `coach`): false until the config has answered true, and on any error.
export const serverServesCoach = () => serverStream.coach === true
// NLM-1 D1 (UCT_AGENT_ROUTING_V2 -> config `routing_v2`): false until the config has answered true, and on any error.
export const serverRoutingV2 = () => serverStream.routingV2 === true
// PLANNER v2 (Wave 1 A-05, UCT_AGENT_PLANNER=v2 → config `planner`): 'v1' until the config has answered 'v2', and on any error.
export const serverPlanner = () => (serverStream.planner === 'v2' ? 'v2' : 'v1')
// M1 request ledger (UCT_AGENT_LEDGER → config `ledger`, admin + UCT_AGENT_LEDGER_USERS only): 'off' until the config has
// answered, and on any error. ledger/flag.js caps it (ACCEPTED_MODES) and takes min(browser, server).
export const serverLedger = () => (serverStream.ledger === 'shadow' || serverStream.ledger === 'on' ? serverStream.ledger : 'off')
// One MD-1 gateway read (POST /api/agent/data) -> { ok, data: DataEnvelope } | { ok: false, error }.
// Only app/src/agent/data/client.js calls this.
export const agentDataRead = (body) => post('/api/agent/data', body)
export async function agentTurnStream(body, onEvent = () => {}) {
  if (!streamingEnabled()) return agentTurn(body)
  return streamTurn('/api/agent/turn/stream', withTurnLedger(body), onEvent)
}
// PLANNER v2 (STEP-1): the same event stream, ALWAYS streamed (the step events are the turn; the kill switch
// above is for v1's early reply text). `onEvent` gets {t:'step', …} and {t:'paused', …}; the result is the
// final event's JSON (its envelope is an `answer` with no ops — nothing executes from it).
export const agentTurnV2 = (body, onEvent = () => {}) => streamTurn('/api/agent/turn/stream', withoutLedger(body), onEvent)
export const agentResumeV2 = (body, onEvent = () => {}) => streamTurn('/api/agent/turn/resume', withoutLedger(body), onEvent)
export const agentStepResult = (body) => post('/api/agent/turn/step', withoutLedger(body))

async function streamTurn(url, body, onEvent) {
  let r
  try {
    r = await fetch(url, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(modelSafeBody(body)),
    })
  } catch {
    return { ok: false, error: 'Could not reach UCT. Check your connection.' }
  }
  // ⛔ NEVER RESENT. The request may already have been taken by the server (the member's message
  // stored, the daily allowance charged, a model call started), so a reply that is not the event stream
  // — any error status, or a 200 that is not text/event-stream (an edge page, an older server) — ends
  // the turn honestly. It is never re-asked on /api/agent/turn automatically: the member asks again.
  // (Nothing runs in the browser without a final envelope, so "No changes were made" stays true.)
  if (r.ok && !String(r.headers?.get?.('content-type') || '').includes('text/event-stream')) {
    return { ok: false, status: r.status, error: FAILED }
  }
  if (!r.ok || !r.body?.getReader) {
    let data = null
    try { data = await r.json() } catch { /* empty */ }
    return { ok: false, status: r.status, error: (data && typeof data.detail === 'string' && data.detail) || FAILED }
  }
  const reader = r.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true })
      let cut
      while ((cut = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, cut)
        buf = buf.slice(cut + 2)
        const line = block.split('\n').find(l => l.startsWith('data: '))
        if (!line) continue                                   // a comment (": open") or keep-alive
        let ev
        try { ev = JSON.parse(line.slice(6)) } catch { continue }
        if (ev?.t === 'final') { const { t: _t, ...data } = ev; return turnReply({ ok: true, data }) }
        if (ev?.t === 'error') return { ok: false, status: ev.status, error: ev.detail || FAILED }
        try { onEvent(ev) } catch { /* a display hiccup never breaks the turn */ }
      }
    }
  } catch {
    return { ok: false, error: 'The connection to UCT dropped before the answer finished. No changes were made.' }
  }
  return { ok: false, error: FAILED }
}
export const agentRecord = (body) => post('/api/agent/record', body)
// M1 (shadow): one CONTENT-FREE ledger summary per closed row (ledger/stats.js builds it to the closed schema; no text,
// no values, no ids). Sent only while the server's own config said `ledger` for this admin; never awaited by a turn.
export const agentLedgerStat = (body) => post('/api/agent/ledger', body)

export async function agentConversations() {
  try {
    const r = await fetch('/api/agent/conversations', { credentials: 'include' })
    if (!r.ok) return []
    return (await r.json()).conversations || []
  } catch { return [] }
}

// History: rename / pin / delete one of the member's own chats; search across all of them.
async function send(url, method, body) {
  try {
    const r = await fetch(url, {
      method, credentials: 'include',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    })
    let data = null
    try { data = await r.json() } catch { /* empty */ }
    return r.ok ? { ok: true, data } : { ok: false, status: r.status, error: (data && typeof data.detail === 'string' && data.detail) || 'That didn’t work. Try again.' }
  } catch {
    return { ok: false, error: 'Could not reach UCT. Check your connection.' }
  }
}
const convUrl = (id) => `/api/agent/conversations/${encodeURIComponent(id)}`
export const renameConversation = (id, title) => send(convUrl(id), 'PATCH', { title })
export const pinConversation = (id, pinned) => send(convUrl(id), 'PATCH', { pinned })
export const deleteConversation = (id) => send(convUrl(id), 'DELETE')
// W1-C C-01 (builder-c): per-conversation STATE the server keeps beyond the session (today: `lastScreen`, the
// screener's last spec + result ids). useAgent notes the open conversation here so a capability can read / write
// its own state without holding the hook; null while no chat is open (a brand-new chat gets its id on its first turn).
let activeConversation = null
export const noteConversation = (id) => { activeConversation = typeof id === 'string' && id ? id : null }
export const activeConversationId = () => activeConversation
export const agentConversationState = (id, key) => send(`${convUrl(id)}/state/${encodeURIComponent(key)}`, 'GET')
export const agentConversationStateSet = (id, key, value) => send(`${convUrl(id)}/state/${encodeURIComponent(key)}`, 'PUT', { value })
export async function searchHistory(q) {
  const r = await send(`/api/agent/search?q=${encodeURIComponent(q)}`, 'GET')
  return r.ok ? (r.data?.results || []) : []
}

export async function agentConversation(id) {
  try {
    const r = await fetch(`/api/agent/conversations/${encodeURIComponent(id)}`, { credentials: 'include' })
    if (!r.ok) return null
    return await r.json()
  } catch { return null }
}

/**
 * Which of these tickers does UCT NOT know? Exact-match against the same
 * /api/ticker-search the chart's own symbol search uses. A lookup failure is
 * "unknown": the Agent refuses rather than charting something it couldn't check.
 */
// A ticker found KNOWN stays known for a while: the proposal already looked it up,
// so Apply (minutes later at most) need not wait on the search again (~2s measured
// in production 2026-10-08). Unknown / failed lookups are never cached — they are
// asked again every time.
const KNOWN_TTL_MS = 10 * 60 * 1000
const knownAt = new Map()
export const _resetKnownTickers = () => knownAt.clear()

export async function unknownSymbols(symbols) {
  // a ratio (QQQ/SPY) is known when each of its symbols is
  const ratios = [...new Set(symbols)].map((s) => [s, parseRatio(s)]).filter(([, r]) => r)
  if (ratios.length) {
    const unknown = await unknownSymbols(expandRatioTickers([...symbols]))
    return new Set([...symbols].filter((s) => unknown.has(s) || parseRatio(s)?.legs.some((l) => unknown.has(l))))
  }
  const out = new Set()
  const now = Date.now()
  await Promise.all([...new Set(symbols)].map(async (s) => {
    if (now - (knownAt.get(s) ?? -Infinity) < KNOWN_TTL_MS) return
    try {
      const r = await fetch(`/api/ticker-search?q=${encodeURIComponent(s)}&limit=10`, { credentials: 'include' })
      const rows = r.ok ? ((await r.json()).results || []) : []
      if (rows.some(x => String(x.ticker || x.symbol || '').toUpperCase() === s)) knownAt.set(s, Date.now())
      else out.add(s)
    } catch { out.add(s) }
  }))
  return out
}
