// SC-8 — a saved screen AS OF A PAST SESSION: "what did my momentum scan show on Nov 20", "run my momentum scan as of last
// Friday" (screener.runSaved `date`; null = today's screen, exactly as before). Read-only (T1).
//
//   the member's words → a calendar day   the ONE resolver (agent/dateWords.js: ET days), never a second parser here
//   the calendar day   → a trading session the SERVER (POST /api/screener/asof → asof_scan.resolve_session on the exchange
//                                         calendar); a day with none comes back `market_closed`, and the answer says which
//                                         session it screened
//
// ⛔ A FUTURE DAY IS REFUSED, and a phrase with NO YEAR whose day this year is still ahead is ASKED (with the year it would
//    have used and the past one) — never guessed back a year.
// ⛔ AS OF THAT SESSION, PLAINLY: the answer, the card and the producer's summary say so; the table is that day's close
//    only — never today's quote or price columns, never the forward returns the past-day result also carries (out of
//    scope: they belong to the research presentation rules, owner 12-03).
// ⛔ EVERY RECEIPT NOTE THAT APPLIES IS SAID (owner research bar, proxy disclosure): asof_scan's receipt says what a past
//    day reads as TODAY's (classification, optionable/shortable flags), which criteria are rebuilt by rule, where the
//    fundamentals came from, and the survivorship. They pass through WORD FOR WORD, on the answer (under Details, the
//    card's lead says so) and on the producer's summary. The one sentence left out is the entry / forward-return one: the
//    forward fields are never shown.
// ⛔ The server's ENTRY RULE (asof_scan.ENTRY_RULE): a result without it was measured from the screened day's own close
//    (look-ahead, the pre-12-02 server) and is never shown — the Screener widget refuses it the same way.
import { resolveDateWord, dayWord, etToday, isoDayMs } from '../dateWords'

export const ENTRY_RULE = 'next_session_close'
const ROUTE = '/api/screener/asof'

const fullDay = (iso) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(isoDayMs(iso)))
// a year the member SAID: "2026-11-20", "nov 20 2026", "11/20/26"
const saidYear = (word) => /\d{4}/.test(word) || /^\d{1,2}\/\d{1,2}\/\d{2}$/.test(word)

/** The member's date words → { day: 'YYYY-MM-DD', word } | { error: <the sentence to say> }. Pure given `now`. */
export function resolveAsOfDate(raw, now = Date.now()) {
  const said = String(raw ?? '').trim()
  const r = resolveDateWord(said, now)
  if (!r) return { error: `I couldn't read “${said}” as a past day. Say it like “Nov 20”, 2026-11-20 or “last Friday”.` }
  if (r.sessions != null || r.month) return { error: `“${said}” is a span, and a past-day scan reads one session. Name a day, like “last Friday” or “Nov 20”.` }
  if (r.to === etToday(now)) return { error: 'That\'s today. For today\'s results, run it without a date.' }
  if (r.future) {
    if (saidYear(r.word)) return { error: `${fullDay(r.to)} hasn't happened yet. A past-day scan needs a session that has closed.` }
    const back = `${Number(r.to.slice(0, 4)) - 1}${r.to.slice(4)}`
    return { error: `“${said}” with no year would be ${fullDay(r.to)}, which hasn't happened yet.${isoDayMs(back) != null ? ` Did you mean ${fullDay(back)}?` : ''} Say the year and I'll run it.` }
  }
  return { day: r.to, word: r.word }
}

/** The screen as the past-day route takes it (the saved spec's own parts). */
export const asOfSpec = (s) => ({ filters: s?.spec?.filters || [], sort: s?.spec?.sort || null, rank: s?.spec?.rank || null, logic: s?.spec?.logic || null })

const PAST_ONLY = new Set([400, 404, 422])
/** One past-day read → { res } | { error, today? } (the server's own sentence where it has one). */
export async function readAsOf(spec, day) {
  let r, body
  try {
    r = await fetch(ROUTE, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ spec, date: day }) })
    body = await r.json().catch(() => ({}))
  } catch { return { error: 'the Screener could not be reached' } }
  // `today`: a limit of the PAST day only (that day is not held, a criterion has no history), so today's run is offered
  if (!r.ok) return { error: body?.detail || 'the past-day scan could not be run', ...(PAST_ONLY.has(r.status) && body?.detail ? { today: true } : {}) }
  if (body?.state !== 'done' || !body.result) return { error: body?.error || 'the past-day scan could not be run' }
  const res = body.result
  if (res.refused?.length) return { error: res.refused.map(x => `${x.label || x.key} — ${x.reason}`).join('; '), today: true }
  if (res.entry_rule !== ENTRY_RULE) return { error: 'the past-day result came back in an old shape. Please try again' }
  return { res }
}

const plural = (n, w) => `${Number(n).toLocaleString()} ${w}${n === 1 ? '' : (w.endsWith('ch') ? 'es' : 's')}`
/** "as of the close of Fri, Nov 20" for a session the server screened. */
export const asOfWhen = (session) => `as of the close of ${dayWord(session)}`
// a saved screen is said by its name; an ad-hoc screen (screener.run, name null) as "your screen"
const called = (name, start = false) => (name != null ? `“${name}”` : start ? 'Your screen' : 'your screen')
// `today`: the reason is a limit of that past day alone, so the screen can still run for today — said, as an offer
export const refusedLine = (name, day, why, today = false) => `I didn't run ${called(name)} as of ${dayWord(day)}: ${String(why).replace(/\.$/, '')}.${today ? ' I can run it for today.' : ''}`
/** SC-7 × SC-8: two named screens compared on a past day — not built; said with what CAN run, never a compare error. */
export const compareAsOfLine = (first, second, day) => `I can't compare “${first}” and “${second}” as of ${dayWord(day)} yet: a comparison runs on today's results only. I can compare them for today, or run “${first}” as of ${dayWord(day)} on its own.`
export const asOfCard = (name, day) => `Run your screen “${name}” ${asOfWhen(day)} — that day's matches, not today's; read when you apply`
/** The card for an ad-hoc screen (screener.run) as of a past day: its conditions in words, and AS OF that day. */
export const asOfRunCard = (words, day) => `Screen for ${words} ${asOfWhen(day)} — that day's matches, not today's; read when you apply`

// the entry rule's sentence ("Screened on …, entered at …'s close; every later return is measured from that entry.")
const isEntryNote = (n) => /every later return is measured from that entry/.test(n)
/** The receipt's notes to say: every one the server sent, as it words them, but the entry / forward-return one. */
export const receiptNotes = (res) => (Array.isArray(res?.notes) ? res.notes : []).filter(n => typeof n === 'string' && n.trim() && !isEntryNote(n)).map(n => n.trim())

/** The answer: that session's matches, said AS OF it; the table is the symbol and that day's close, nothing else. The
 *  lead is one line (the card); the receipt notes follow it one per line (present.js puts them under Details). */
export function asOfAnswer(name, res, show) {
  const rows = (res.rows || []).filter(x => x?.ticker)
  const shown = rows.slice(0, show)
  const notes = receiptNotes(res)
  const text = `${called(name, true)} ${asOfWhen(res.session)}: ${res.total ? `${plural(res.total, 'stock')} matched` : 'no stocks matched'}.`
    + (res.market_closed ? ` ${dayWord(res.requested)} was not a trading day, so this is the session before it.` : '')
    + ' These are that session\'s matches and closes, not today\'s.'
    + (shown.length < res.total ? ` Showing the first ${shown.length}.` : '')
    + (notes.length ? ` How a past day is read is under Details.\n${notes.join('\n')}` : '')
  const money = (v) => (typeof v === 'number' && Number.isFinite(v) ? `$${v.toFixed(2)}` : '—')
  return {
    text,
    table: shown.length ? { columns: [{ key: 'ticker', label: 'Symbol' }, { key: 'close', label: `Close on ${dayWord(res.session)}` }],
      rows: shown.map(x => ({ ticker: x.ticker, close: money(x.close_then) })) } : null,
  }
}

/** The producer's set: that session's names in the server's order (the screen's own sort / rank on that day). */
export function asOfSymbols(name, res, cap) {
  const symbols = (res.rows || []).map(x => x?.ticker).filter(Boolean)
  // the notes travel APART from the summary: compose gives each its own receipt line, so a restored receipt (present.js
  // itemFromTurn cuts a line at 300 characters) still holds every one in full
  return { symbols, count: res.total, cap, summary: `${called(name, true)} ${asOfWhen(res.session)}: ${plural(res.total, 'match')} (that session's, not today's)`, notes: receiptNotes(res) }
}
