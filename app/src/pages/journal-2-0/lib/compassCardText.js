// A Compass card posted before cards lost their emoji (2026-12) still starts with one: drawn without it, so
// old and new cards in one thread read alike. Only Compass's own posted cards; a member's words are left alone.
const LEAD_GLYPH = /^\s*(?:\p{Extended_Pictographic}|\u2691)\uFE0F?\s+/u
export function cardText(message) {
  const text = message?.content || ''
  const source = message?.metadata?.source
  if (source === 'voice_session') return text.replace(/^\s*\p{Extended_Pictographic}\uFE0F?\s*Voice session/u, '**Voice session**')
  if (source !== 'proactive_daemon') return text
  return tidyOldCard(text.replace(LEAD_GLYPH, ''), message?.metadata?.symbol)
}

/**
 * A card stored before 2026-12-20 for a scanner row that had nothing to report ("A — NO_DATA" and no
 * pattern): new scans no longer post these, and the old ones say only a symbol's name, so the thread leaves
 * them out.
 */
export function isEmptyOldCard(message) {
  if (message?.metadata?.source !== 'proactive_daemon') return false
  return /^\s*(?:\p{Extended_Pictographic}\uFE0F?\s*)?\*\*[A-Z.-]+ — (?:NO_DATA|NONE|UNKNOWN)\*\*/u.test(message?.content || '')
}

// Cards posted before 2026-12-20 carry the engine's codes; drawn in the words new cards use:
// "**CRWD — WATCH — wedge** — CRWD" -> "**CRWD: wedge, watch**", "candle score 65; regime: bull_correction" ->
// "Candle score 65. Market: bull correction." Only those exact old shapes change.
function tidyOldCard(text, symbol) {
  const sym = String(symbol || '').toUpperCase()
  let t = text
  if (sym) {
    t = t.replace(new RegExp(`^\\*\\*${sym} — ([A-Z_]+)(?: — ([^*]+))?\\*\\* — ${sym}$`, 'm'),
      (_, alert, pattern) => `**${sym}: ${[pattern?.replace(/_/g, ' '), alert.toLowerCase()].filter(Boolean).join(', ')}**`)
  }
  // "**ASML reports earnings today** — ASML": the symbol once is enough.
  if (sym) t = t.replace(new RegExp(`^(\\*\\*[^*\\n]*\\b${sym}\\b[^*\\n]*\\*\\*) — ${sym}$`, 'm'), '$1')
  return t.replace(/^(candle score \d+)?(?:; )?(on your flagged list)?(?:; )?regime: ([a-z_]+)$/m, (_, score, flagged, regime) =>
    [score && score.replace(/^c/, 'C'), flagged && 'On your flagged list', `Market: ${regime.replace(/_/g, ' ')}`].filter(Boolean).join('. ') + '.')
}
