// STRUCTURAL inputs for the rails (AUDIT correct-plan replays 12-08): facts read from the PLAN and the board, never new word
// lists. Kept outside the phrase-frozen rail files on purpose: nothing here reads what a sentence means beyond matching a name
// the board itself carries.

/**
 * A1 (class: a ticker going into a LIST is not a chart request). The tickers this plan adds to a watchlist whose NAME the
 * member's words carry ("put AAA and BBB on my Growth list and show AAA on the chart"). The chart rail's board-coverage
 * check (chartRail D23 / SEEN STAYS) sets these aside: they were asked for on the list, not on the board. A ticker the plan
 * only charts, or adds to a list the words never name, is untouched (the coverage check still holds it).
 * → Set of upper-case tickers.
 */
export function listedTickers(plan, words) {
  const w = String(words || '').toLowerCase()
  const out = new Set()
  for (const p of plan?.plans || []) {
    if (p?.kind !== 'watchlist') continue
    const name = String(p.snap?.name || '').trim().toLowerCase()
    if (name.length < 2 || !w.includes(name)) continue
    for (const it of p.items || []) {
      const syms = it?.op?.action === 'watchlist.add' ? it.op.args?.symbols : null
      if (Array.isArray(syms)) for (const s of syms) if (typeof s === 'string' && s.trim()) out.add(s.trim().toUpperCase())
    }
  }
  return out
}

/**
 * ONE shared predicate (P3 + GAP 2, AUDIT ruling 12-09): what the conversation's IMMEDIATELY previous member turn APPLIED, read
 * from its RECEIPTS: the undo entries its commits wrote, each item's before / after snapshot. Never from wording. Only that
 * turn: it must be the message right before this one (an older change, or one the member made, has no receipt here).
 * `revertTurns`: the turns whose change was itself a revert (GAP 2's no-ping-pong rule).
 * → { turn, items: [{ ref, kind, before, after }], wasRevert } | null
 */
export function previousTurnApplied(memory, undoStack, epoch = null, revertTurns = null) {
  let t = null, cur = null
  try { t = memory?.lastTurn?.(epoch) || null; cur = memory?.currentTurn?.() } catch { return null }
  if (!t || typeof cur !== 'number' || t.id !== cur - 1) return null
  const ids = new Set(t.undoIds || [])
  const items = (undoStack || []).filter(e => e && ids.has(e.id))
    .flatMap(e => (e.items || []).map(it => ({ ref: it.ref, kind: it.kind, before: it.before || null, after: it.after || null })))
  return items.length ? { turn: t.id, items, wasRevert: !!revertTurns?.has?.(t.id) } : null
}

const syms = (snap) => (snap?.symbols || (snap?.items || []).map(i => i?.sym) || []).filter(Boolean).map(x => String(x).toUpperCase())

/**
 * P3 (class: undoing the conversation's own previous addition destroys nothing the member had). The plan as the STATE rail
 * should judge it: a watchlist removal of symbols the PREVIOUS turn's receipt shows it ADDED to that same list (in its after,
 * not its before) is not counted as removing member state ("add AMD to Momentum" … "drop it from there again"). A symbol that
 * was already there (the add skipped it) is the member's and stays protected. Everything else is judged exactly as before.
 */
export function forStateRail(plan, prev) {
  const added = new Map()
  for (const it of prev?.items || []) {
    if (it.kind !== 'watchlist') continue
    const had = new Set(syms(it.before))
    added.set(String(it.ref), new Set(syms(it.after).filter(x => !had.has(x))))
  }
  if (!added.size || !Array.isArray(plan?.plans)) return plan
  let touched = false
  const plans = plan.plans.map(p => {
    const mine = p?.kind === 'watchlist' && Array.isArray(p.patch?.remove) ? added.get(String(p.ref)) : null
    if (!mine || !mine.size) return p
    const remove = p.patch.remove.filter(x => !mine.has(String(x?.sym || '').toUpperCase()))
    if (remove.length === p.patch.remove.length) return p
    touched = true
    return { ...p, patch: { ...p.patch, remove } }
  })
  return touched ? { ...plan, plans } : plan
}

// GAP 2: the changes a revert may undo, and the chart snapshot field each one sets
const INVERSE_FIELD = { 'chart.setTimeframe': ['timeframe', 'tf'], 'chart.setSymbol': ['symbol', 'symbol'] }

/**
 * GAP 2 (AUDIT ruling 12-09; T3, the exclusion gate is a SAFETY rail): the ops of this plan that are an exact REVERT of the
 * previous turn's change on a chart the words now exclude ("I meant QQQ, not SPY" re-setting SPY). An op qualifies only if ALL
 * hold: (a) the previous turn's RECEIPT shows the agent changed that target (previousTurnApplied, the same predicate P3 uses);
 * (b) the op restores the receipt's BEFORE value of the field it sets, and that field did change; (c) no other op of the plan
 * touches that target; (d) the previous turn's change was not itself a revert. → Set of the qualifying ops (by identity).
 */
export function revertOps(ops, prev) {
  const out = new Set()
  if (!prev || prev.wasRevert) return out                                                        // (a) none / (d) ping-pong
  const list = (ops || []).filter(Boolean)
  for (const o of list) {
    const f = INVERSE_FIELD[o.action]
    if (!f || typeof o.target !== 'string') continue
    const it = prev.items.find(x => x.kind === 'chart' && String(x.ref) === o.target)               // (a) the receipt's target
    if (!it?.before || !it?.after) continue
    const was = it.before[f[1]], now = it.after[f[1]]
    if (was == null || was === now || String(o.args?.[f[0]]) !== String(was)) continue             // (b) the exact inverse
    if (list.some(x => x !== o && String(x.target || '').replace(/^(?:ind|ixe):/, '') === o.target)) continue   // (c) nothing else on it
    out.add(o)
  }
  return out
}

/**
 * A2 (class: a stated count belongs to the plan's ops it describes). "set BOTH top charts to weekly and put an RSI on the
 * right bottom one": the unnamed-target screen reads "both" = 2 against the 3 charts the whole plan changes and cards it. The
 * count is covered when ONE action of the plan changes exactly that many charts (the other targets are then judged by the
 * position rail that follows, which reads "the right bottom one"). `chartOf(op)` → the chart an op changes, or null.
 */
export function countCovered(count, ops, chartOf) {
  if (!Number.isInteger(count) || count < 2) return false
  const by = new Map()
  for (const o of ops || []) {
    let c = null
    try { c = chartOf(o) } catch { c = null }
    if (!c || !o?.action) continue
    const set = by.get(o.action) || new Set()
    set.add(String(c))
    by.set(o.action, set)
  }
  // (AUDIT-2 B1, 12-09) the action whose charts the count covers, or null: the count excuses ONLY that action's ops; every
  // other op must be identified by the words on its own (the caller judges them with the unnamed rail, count aside)
  for (const [action, set] of by) if (set.size === count) return action
  return null
}

/**
 * The exclusion gate's member-facing line when it drops PART of a plan (a78c4 oracle finding, 12-09): it NAMES the chart(s)
 * whose change was left out, and stays true after the member applies the card (it never says "nothing has changed" — the
 * card's own Apply changes the rest). `opsIn` the plan before the gate, `kept` after it, `charts` host.charts.list().
 * A chart is named by its symbol (with its place when two charts share the symbol); an op whose target cannot be read is
 * covered by the generic clause. Pure: a78c4's onExcluded hook (D3) can say the same sentence.
 */
export function excludedLine(opsIn, kept, charts) {
  const keptTargets = new Set((kept || []).map(o => String(o?.target ?? '')))
  const strip = (r) => String(r).replace(/^[a-z]+:/i, '')
  const keptAdd = new Set((kept || []).flatMap(o => (Array.isArray(o?.args?.addTo) ? o.args.addTo.map(strip) : [])))
  const refs = []
  for (const o of opsIn || []) {
    const t = String(o?.target ?? '')
    if (t && !keptTargets.has(t)) refs.push(t)
    if (Array.isArray(o?.args?.addTo)) for (const r of o.args.addTo.map(strip)) if (!keptAdd.has(r)) refs.push(r)
  }
  const list = charts || []
  const byRef = new Map(list.map(c => [String(c?.ref), c]))
  const name = (c) => {
    const pos = c?.position ? String(c.position).replace(/-/g, ' ') : ''
    if (!c?.symbol) return pos ? `the ${pos} chart` : null
    const twin = list.filter(x => x?.symbol === c.symbol).length > 1
    return twin && pos ? `the ${pos} ${c.symbol} chart` : `the ${c.symbol} chart`
  }
  const names = [...new Set([...new Set(refs)].map(r => name(byRef.get(r))).filter(Boolean))]
  if (!names.length) return 'I left part of this out: it would have changed a chart your request leaves alone, so that part isn’t on the card.'
  const joined = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  const many = names.length > 1
  return `I left part of this out: the change${many ? 's' : ''} to ${joined} — your request leaves ${many ? 'them' : 'it'} alone — so ${many ? 'they aren’t' : 'it isn’t'} on the card.`
}
