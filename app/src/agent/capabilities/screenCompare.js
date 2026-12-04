// SC-7 COMPARE TWO SCREENS (screener.runSaved `compare`): "which names are in both my momentum scan and my pullback scan",
// "what's in my momentum scan but not my pullback scan". Pure set logic over UCT's own rows; the screens themselves are run
// by screener.js (the Screener's own route, every match up to FILL_MAX), never here.
//   both         in the first screen AND the second, in the FIRST screen's order
//   first_only   in the first screen, not in the second, in the first screen's order
//   second_only  in the second screen, not in the first, in the SECOND screen's order
// ⛔ NEVER A PARTIAL SET: a screen that holds more matches than one request reads (`cut`) is refused, with its count — comparing
// its first page would call a name "not in it" that is merely further down.
export const COMPARE_KEEPS = ['both', 'first_only', 'second_only']

// ⛔ NEVER A SET READ BACK INCOMPLETE (AUDIT-2 #3898): `cut` only says the screen is wider than one request reads. The pages
// read can still come back short, repeat a row or carry a blank ticker — the unique non-blank symbols read must be exactly the
// screen's own `total`, else the side is refused (`incomplete`), never compared as if whole.
/** → { ok: true, symbols } | { ok: false, which: 'first' | 'second', total[, incomplete: true] } | { ok: false, keep } */
export function compareSymbols(a, b, keep) {
  if (!COMPARE_KEEPS.includes(keep)) return { ok: false, keep }
  if (a?.cut) return { ok: false, which: 'first', total: a.total }
  if (b?.cut) return { ok: false, which: 'second', total: b.total }
  const up = (s) => String(s || '').trim().toUpperCase()
  const whole = (x) => (x?.symbols || []).length === Number(x?.total) && new Set((x?.symbols || []).map(up).filter(Boolean)).size === Number(x?.total)
  if (!whole(a)) return { ok: false, which: 'first', total: a?.total, incomplete: true }
  if (!whole(b)) return { ok: false, which: 'second', total: b?.total, incomplete: true }
  const inA = new Set((a?.symbols || []).map(up))
  const inB = new Set((b?.symbols || []).map(up))
  if (keep === 'both') return { ok: true, symbols: (a.symbols || []).filter(s => inB.has(up(s))) }
  if (keep === 'first_only') return { ok: true, symbols: (a.symbols || []).filter(s => !inB.has(up(s))) }
  return { ok: true, symbols: (b.symbols || []).filter(s => !inA.has(up(s))) }
}

const q = (n) => `“${n}”`
/** The member's words for a compare (pure). */
export function compareWords(keep, first, second) {
  if (keep === 'both') return { found: (n) => `In both ${q(first)} and ${q(second)}: ${n} stock${n === 1 ? '' : 's'}`, none: `No stock is in both ${q(first)} and ${q(second)}`, card: `Compare your screens ${q(first)} and ${q(second)}: the names in both` }
  if (keep === 'first_only') return { found: (n) => `In ${q(first)} but not in ${q(second)}: ${n} stock${n === 1 ? '' : 's'}`, none: `Every stock in ${q(first)} is also in ${q(second)}`, card: `Compare your screens ${q(first)} and ${q(second)}: the names only in ${q(first)}` }
  return { found: (n) => `In ${q(second)} but not in ${q(first)}: ${n} stock${n === 1 ? '' : 's'}`, none: `Every stock in ${q(second)} is also in ${q(first)}`, card: `Compare your screens ${q(first)} and ${q(second)}: the names only in ${q(second)}` }
}

/** The refusal for a screen whose matches came back incomplete (short, repeated or blank rows). */
export const readIncomplete = (name) => `${q(name)}’s results came back incomplete, so I didn't compare part of it. Please try again`

/** The refusal for a screen too wide to compare exactly. */
export const tooWide = (name, total, max) => `${q(name)} matches ${Number(total).toLocaleString()} stocks — more than the ${Number(max).toLocaleString()} I compare at once, so I didn't compare part of it. Add a condition to narrow it`
