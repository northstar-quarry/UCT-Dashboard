// The onboarding watch step's "Add the UCT 20 leaders" (lane SR, top-tier audit round 3 #8).

/** The UCT 20 book's open positions: the leaders, one tap to watch them all. */
export const UCT20_LEADERS_URL = '/api/uct20/portfolio'
export async function uct20Leaders(fetchImpl = (u) => fetch(u)) {
  try {
    const r = await fetchImpl(UCT20_LEADERS_URL)
    if (!r.ok) return []
    const d = await r.json()
    const out = []
    for (const p of (Array.isArray(d?.open_positions) ? d.open_positions : [])) {
      const s = String(p?.symbol || p?.ticker || '').toUpperCase()
      if (s && !out.includes(s)) out.push(s)
    }
    return out
  } catch { return [] }
}
