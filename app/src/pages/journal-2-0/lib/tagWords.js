/**
 * A tag, a rule or a code as words: "early_exit" is "Early exit", "fomo" is "FOMO". A tag the member wrote as words keeps
 * them; only its first letter is made a capital. Compass's questions follow the same rule (api/services/journal_two/coach_words.py).
 */
const CAPITALS = { atr: 'ATR', ema: 'EMA', fomo: 'FOMO', orb: 'ORB', pnl: 'P&L', rsi: 'RSI', sma: 'SMA', spy: 'SPY', qqq: 'QQQ', uct: 'UCT', vcp: 'VCP', vwap: 'VWAP' }

export default function tagWords(tag) {
  const raw = String(tag ?? '').trim()
  const words = (/\s/.test(raw) ? raw : raw.replace(/[_-]+/g, ' ').trim()).split(/\s+/).map((w) => (Object.hasOwn(CAPITALS, w) ? CAPITALS[w] : w)).join(' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}
