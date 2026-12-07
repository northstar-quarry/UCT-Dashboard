// UCT Agent market data — the browser side of contract MD-1 (docs/agent/program/contracts/MD-1-market-data.md).
// Owner: agent-md. The ONLY way an Agent capability reads market data: capabilities never fetch() market
// endpoints themselves. Every answer is a DataEnvelope (source, as_of = the DATA's time, freshness class).
//
// Dark: while the server does not serve the gateway (GET /api/agent/config → data: false, the default), this
// answers `refused` locally and makes NO request.
import { agentDataRead, serverServesData } from '../agentClient'

export const CONTRACT = 'MD-1.0'
export const FRESHNESS = ['live', 'delayed', 'periodic', 'historical', 'unavailable']

function refusedLocally(kind, params, reason) {
  return {
    contract: CONTRACT, kind, params_echo: params, status: 'refused', freshness: 'unavailable', as_of: null,
    fetched_at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), delay_s: null, stale: false,
    source: 'uct-agent-gateway', coverage: null, data: null, notes: [reason], provider_calls: 0,
  }
}

// RESEARCH QUALITY (server UCT_AGENT_PROXY_NOTES): a read the server marks with `proxy` (its catalog's fixed sentence,
// "Using SPY (S&P 500 ETF) as the S&P 500 stand-in.") is remembered for its turn, and the panel says it once beside the
// answers (takeProxyNotes): every research answer that reads a declared stand-in discloses it, with no per-tool code.
const proxyNotes = new Map()            // turnId → Set of sentences (taken, so cleared, at the turn's end: useAgent)
const MAX_PROXY_NOTE = 160
const MAX_PROXY_TURNS = 4               // backstop: a turn that never reached its end never leaves more than this behind
// the catalog's ONE wording (study/catalog.py proxy_sentence); anything else is not shown — never a value, never free text
const PROXY_SHAPE = /^Using [A-Z][A-Z0-9.-]{0,9} \([A-Za-z0-9&' -]{1,60} ETF\) as the [A-Za-z0-9&' -]{1,60} stand-in\.$/
function noteProxy(turnId, envl) {
  const s = typeof envl?.proxy === 'string' ? envl.proxy.trim() : ''
  if (!s || s.length > MAX_PROXY_NOTE || !PROXY_SHAPE.test(s) || (envl.status !== 'ok' && envl.status !== 'partial')) return
  if (!proxyNotes.has(turnId)) {
    proxyNotes.set(turnId, new Set())
    while (proxyNotes.size > MAX_PROXY_TURNS) proxyNotes.delete(proxyNotes.keys().next().value)
  }
  proxyNotes.get(turnId).add(s)
}
/** Test seam: how many turns still hold notes (0 after every turn's end). */
export const _proxyNotesHeld = () => proxyNotes.size
/** The proxy sentences this turn's reads carried, in read order, once each; the turn's set is cleared. */
export function takeProxyNotes(turnId) {
  const s = proxyNotes.get(turnId)
  proxyNotes.delete(turnId)
  return s ? [...s] : []
}

/** One gateway read. `turnId` groups the reads of one Agent turn (the server's per-turn budget). */
export async function readData(kind, params = {}, { purpose = 'answer', turnId } = {}) {
  if (!serverServesData()) return refusedLocally(kind, params, 'the Agent data gateway is off')
  if (!turnId) return refusedLocally(kind, params, 'a turn id is required')
  const r = await agentDataRead({ kind, params, purpose, turn_id: turnId })
  if (!r.ok || !r.data || typeof r.data !== 'object') return refusedLocally(kind, params, r.error || 'the data gateway did not answer')
  noteProxy(turnId, r.data)
  return r.data
}
