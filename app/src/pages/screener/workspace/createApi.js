// The Create box's calls. Kept out of the panel: a component that names a screener address counts as a page of results.
const post = (url, body, signal) => fetch(url, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, signal, body: JSON.stringify(body) })
// It failed either way; the server's own sentence goes with it when there is one (`detail`).
async function failed(r) {
  let detail = null
  try { const d = (await r.json()).detail; if (typeof d === 'string') detail = d } catch { /* no sentence came with it */ }
  return Object.assign(new Error(detail || `compile ${r.status}`), { status: r.status, detail })
}

export async function createPlan(text, { screen = null, widgets = [], screens = [], board = null, widget = null, signal } = {}) {
  const r = await post('/api/screener/create', { text, screen, widgets, screens, boards: true, own: true, board, widget }, signal)
  if (r.ok) return r.json()
  throw await failed(r)
}

// Rules of the member's own (focus/ownRules.js). The server reads three at a time.
const AT_ONCE = 3
async function eachRule(what, rules, more, signal) {
  const sets = []
  for (let i = 0; i < rules.length; i += AT_ONCE) sets.push(rules.slice(i, i + AT_ONCE).map(({ rule, name }) => ({ rule, name: String(name || '').slice(0, 60) })))
  const read = await Promise.all(sets.map(async set => {
    const r = await post(`/api/screener/rules/${what}`, { rules: set, ...more }, signal)
    if (!r.ok) throw await failed(r)
    return (await r.json()).rules
  }))
  return read.flat()
}
/** How each rule's run over every stock stands: { handle, state: waiting|running|done|failed, checked, of, found, day, why, and when
 *  it is done: missing (stocks with no price that day), unjudged (too little history for the rule) }. */
export const runRules = (rules, signal) => eachRule('run', rules, {}, signal)
/** One stock against each rule: { day, parts: [{ text, days, n }] }. */
export const whyRules = (rules, symbol, signal) => eachRule('why', rules, { symbol }, signal)
/** The rules among the member's saved scans: { handle, saved, why }. */
export const keepRules = rules => eachRule('keep', rules, {})
