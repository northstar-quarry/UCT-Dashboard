// ── M1 PR2b · THE MODEL'S STEP ITEMS → STEPS (design M1-D7 source 1; §1.3 "The model's items") ─────────────────────────
//
// The server asks the model for `items` ONLY when the request's ledger is `on` (ON-2: the listed admin, env on — ledger_stats and
// flag.js ACCEPTED_MODES). When an envelope carries them, the ledger's onEnvelope hands them here: each item that passes the
// SAME checks the server ran (ledger_check — the parity vectors in ../contract/ledger.contract.json) becomes a step whose
// span is its quote in the member's words, its ops tagged to it, and its claimed targets kept for T2. Anything that fails →
// null: the plan falls back to its derived steps (source 5), exactly as with no items. Nothing here edits or drops an op.
//
// Content-free out: spans (offsets), refs, indexes — never the quote's words.
import { registerItems } from './ledger'

const MAX_ITEMS = 16
const MAX_QUOTE = 120
const KINDS = ['new', 'correction', 'undo', 'question', 'unsupported']
const QUOTES = { '‘': "'", '’': "'", '“': '"', '”': '"', ' ': ' ' }
const isWs = (ch) => /\s/.test(ch)

/** The ONE normalisation both sides use (ledger_items.normalize): NFKC, plain quotes and spaces, lower case, collapsed. */
export function normalize(text) {
  const s = [...String(text ?? '').normalize('NFKC')].map(ch => QUOTES[ch] ?? ch).join('')
  return s.toLowerCase().replace(/\s+/g, ' ').trim()
}

// normalize(), keeping where each normalised character came from (code point by code point) — to place a quote's span
function normalizeMapped(text) {
  let out = ''
  const at = []
  let i = 0
  for (const cp of String(text ?? '')) {
    const n = [...cp.normalize('NFKC')].map(ch => QUOTES[ch] ?? ch).join('').toLowerCase()
    for (const ch of n) {
      if (isWs(ch)) { if (out && !out.endsWith(' ')) { out += ' '; at.push(i) } } else { out += ch; at.push(i) }
    }
    i += cp.length
  }
  if (out.endsWith(' ')) { out = out.slice(0, -1); at.pop() }
  return { out, at, len: i }
}

/** The quote's span in the member's words (UTF-16 offsets), or null when it is not there. */
export function spanOf(quote, message) {
  const q = normalize(quote)
  if (!q) return null
  const m = normalizeMapped(message)
  const k = m.out.indexOf(q)
  if (k < 0 || m.at[k] == null) return null
  const lastAt = m.at[k + q.length - 1]
  // the end: just past the last original code point the quote's last character came from
  const str = String(message)
  const cpLen = str.codePointAt(lastAt) > 0xffff ? 2 : 1
  return { start: m.at[k], end: lastAt + cpLen }
}

/** ledger_check's twin: { ok, codes } (codes sorted). Reports only. */
export function checkItems(items, nOps, message, validRefs) {
  const codes = new Set()
  if (!Array.isArray(items) || !items.length) return { ok: false, codes: ['no-items'] }
  if (items.length > MAX_ITEMS) return { ok: false, codes: ['too-many'] }
  const msg = normalize(message)
  const refs = new Set(validRefs || [])
  const seen = []
  const owner = new Map()
  items.forEach((it, i) => {
    if (!it || typeof it !== 'object' || Array.isArray(it)) { codes.add('bad-shape'); return }
    const id = it.id
    if (typeof id !== 'string' || !id) { codes.add('bad-shape'); return }
    if (seen.includes(id)) codes.add('id-dup')
    const q = it.quote
    if (typeof q !== 'string' || !q.trim() || [...q].length > MAX_QUOTE) codes.add('bad-quote')
    else if (!msg.includes(normalize(q))) codes.add('quote-not-found')
    if (!KINDS.includes(it.kind)) codes.add('bad-shape')
    if ('change' in it && typeof it.change !== 'boolean') codes.add('bad-shape')   // fulfilment accounting (2026-12-05)
    for (const k of Array.isArray(it.ops) ? it.ops : []) {
      if (typeof k !== 'number' || !Number.isInteger(k) || k < 0 || k >= nOps) codes.add('op-out-of-range')
      else if (owner.has(k)) codes.add('op-twice')
      else owner.set(k, i)
    }
    for (const d of Array.isArray(it.depends_on) ? it.depends_on : []) if (!seen.includes(d)) codes.add('dep-not-earlier')
    for (const t of Array.isArray(it.targets) ? it.targets : []) {
      if (!t || typeof t !== 'object' || Array.isArray(t)) { codes.add('bad-shape'); continue }
      if (t.ref != null && !refs.has(t.ref)) codes.add('ref-unknown')
      if (typeof t.quote !== 'string' || !t.quote.trim() || !msg.includes(normalize(t.quote))) codes.add('target-quote-not-found')
    }
    seen.push(id)
  })
  if (owner.size !== nOps) codes.add('op-missing')
  return { ok: codes.size === 0, codes: [...codes].sort() }
}

const KIND_OF = { new: 'write', correction: 'correction', undo: 'undo', question: 'answer', unsupported: 'answer' }

/**
 * env.items → { seeds, ops: number[][], claimed: { quote: Span, ref }[][] } | null.
 *   refMap: the request's context refs (the model's refs → { ref: the board's ref }); a claimed ref the map does not know,
 *   or a null ref, claims nothing (T2 judges only what the model said it read).
 */
export function itemSteps(env, message, refMap = {}) {
  const items = env?.items
  const ops = Array.isArray(env?.ops) ? env.ops : []
  const map = refMap && typeof refMap === 'object' ? refMap : {}
  if (!checkItems(items, ops.length, message, Object.keys(map)).ok) return null
  const ids = items.map(it => it.id)
  const seeds = []
  const claimed = []
  for (const it of items) {
    const span = spanOf(it.quote, message)
    if (!span) return null
    seeds.push({ kind: KIND_OF[it.kind] || 'write', span, spanSource: 'model',
      depends_on: (it.depends_on || []).map(d => ({ sibling: ids.indexOf(d), field: 'done' })) })
    const cl = []
    for (const t of it.targets || []) {
      const ref = t.ref != null ? map[t.ref]?.ref : null
      const qs = ref ? spanOf(t.quote, message) : null
      if (ref && qs) cl.push({ quote: qs, ref })
    }
    claimed.push(cl)
  }
  return { seeds, ops: items.map(it => [...it.ops]), claimed }
}

registerItems({ steps: itemSteps })
