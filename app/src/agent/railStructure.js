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
 * P3 (class: undoing the conversation's own previous addition destroys nothing the member had). The plan as the STATE rail
 * should judge it: a watchlist removal of symbols the conversation's PREVIOUS turn itself added to that same list (memory's
 * committed ops) is not counted as removing member state ("add AMD to Momentum" … "drop it from there again"). Everything
 * else in the plan — other symbols, other lists, deletes, renames — is judged exactly as before. Returns the plan unchanged
 * when nothing applies.
 */
export function forStateRail(plan, lastTurn) {
  const added = new Map()
  for (const o of lastTurn?.ops || []) {
    if (o?.action !== 'watchlist.add' || !Array.isArray(o.args?.symbols) || typeof o.target !== 'string') continue
    const set = added.get(o.target) || new Set()
    for (const s of o.args.symbols) if (typeof s === 'string' && s.trim()) set.add(s.trim().toUpperCase())
    added.set(o.target, set)
  }
  if (!added.size || !Array.isArray(plan?.plans)) return plan
  let touched = false
  const plans = plan.plans.map(p => {
    const mine = p?.kind === 'watchlist' && Array.isArray(p.patch?.remove) ? added.get(String(p.ref)) : null
    if (!mine) return p
    const remove = p.patch.remove.filter(x => !mine.has(String(x?.sym || '').toUpperCase()))
    if (remove.length === p.patch.remove.length) return p
    touched = true
    return { ...p, patch: { ...p.patch, remove } }
  })
  return touched ? { ...plan, plans } : plan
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
  return [...by.values()].some(set => set.size === count)
}
