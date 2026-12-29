// ── CALENDAR capabilities (W2-C1): the earnings calendar, read only ───────────────────────────────────
//
// Two reads over the Calendar's own routes (api/routers/calendar.py), offered on /calendar. calendar.day is offered on
// /charts too (with no page loaded, the same route answers); there a stock's date stays stock.earnings's card, and a whole
// week stays the earnings-window screen, unless the model picks this read:
//   calendar.nextReport {symbol}   GET /api/calendar/next-report?sym=  — the next scheduled report date for ONE
//                                  symbol (the same lookup the page's header search makes on selection)
//   calendar.day {date}            the reports on one day (or the whole loaded week): read from the week the
//                                  PAGE has loaded (host.calendarPage), else GET /api/calendar?week= — the
//                                  page's own payload, by day and session (bmo / amc / tbd) and its econ events
// Nothing is written: my-sets, filters and views stay the page's own controls (W2-C2 points at them).
// ⛔ Tickers only, never a figure: a day's list is symbols and session; estimates stay on the page.

import { registerCapability, registerTargetKind, registerContextProvider } from '../capabilities'
import { etToday, isoDayMs, fmtDay } from '../dateWords'
import { wordsSelect } from '../routing'

const REF = 'calendar'
const TICKER = /^[A-Z][A-Z0-9.-]{0,9}$/
const upper = (s) => String(s || '').trim().toUpperCase().replace(/^\$/, '')
const SESSION_WORD = { bmo: 'before the open', amc: 'after the close', tbd: 'time not confirmed' }
const MAX_PER_SESSION = 12
/** "Wed, Jan 27, 2027" (the year said: a next report is often in the next one); anything unreadable as it came. */
const reportDay = (iso) => {
  const d = new Date(`${iso}T12:00:00Z`)
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

function snap(host) {
  const src = host?.calendarPage
  const p = src ? src.snapshot() : null
  return { ref: REF, label: 'Earnings calendar', page: p }
}
export const calendarKind = {
  name: 'calendar',
  boardScoped: false,
  selfDescribing: true,
  list: (host) => [snap(host)],
  read: (host, ref) => (ref === REF ? snap(host) : null),
  stateOf: (s) => ({ ...s }),
  patch: () => null,
  commit: async () => false,
  landed: () => true,
  undoPatch: () => null,
  fingerprint: () => 'calendar',
}

// TERM-033: a read that fails is null, and both callers below say null as "I couldn't read the calendar" (never as an
// empty calendar). The failure is now logged with its cause instead of disappearing.
const request = (u) => fetch(u, { credentials: 'include' }).then(r => (r.ok ? r.json() : null))
  .catch((e) => { console.warn(`[uct-agent] calendar: ${u} failed (${e?.message || "the request didn't reach UCT"})`); return null })
const isoOf = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null)
const mondayOf = (iso) => {
  const d = new Date(`${iso}T12:00:00Z`)
  const day = (d.getUTCDay() + 6) % 7
  d.setUTCDate(d.getUTCDate() - day)
  return d.toISOString().slice(0, 10)
}
const DAY = 86400000
const WEEKDAY = { monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6, sunday: 0 }
/** A day word ("today", "tomorrow", "yesterday", "Thursday" = that day of the CURRENT week, "2026-11-05") → YYYY-MM-DD, or null. */
export function dayOf(word, now = Date.now()) {
  const w = String(word || '').trim().toLowerCase()
  if (!w) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(w)) return isoDayMs(w) == null ? null : w
  const today = isoDayMs(etToday(now))
  if (w === 'today') return fmtDay(today)
  if (w === 'tomorrow') return fmtDay(today + DAY)
  if (w === 'yesterday') return fmtDay(today - DAY)
  if (w in WEEKDAY) {
    const dow = new Date(today).getUTCDay()
    const monday = today - ((dow + 6) % 7) * DAY
    return fmtDay(monday + ((WEEKDAY[w] + 6) % 7) * DAY)
  }
  return null
}
/** A whole week: "this week", "next week", "last week", "week of 2027-01-04" (any day in it) → its Monday, or null. */
export function weekOf(word, now = Date.now()) {
  const w = String(word || '').trim().toLowerCase()
  const step = { 'last week': -7, 'this week': 0, 'next week': 7 }[w]
  if (step !== undefined) return fmtDay(isoDayMs(mondayOf(etToday(now))) + step * DAY)
  const named = /^(?:the )?week of (\d{4}-\d{2}-\d{2})$/.exec(w)
  return named && isoDayMs(named[1]) != null ? mondayOf(named[1]) : null
}
/** The week as a table, one row a day: asked for a week, the card showed only its first line, one quiet Monday (live 2026-12-28). */
function weekTable(days) {
  const cell = (d, k) => {
    const list = d[k] || []
    return list.length ? `${list.slice(0, MAX_PER_SESSION).join(', ')}${list.length > MAX_PER_SESSION ? ` (+${list.length - MAX_PER_SESSION} more)` : ''}` : 'none'
  }
  const iso = Object.keys(days).sort()
  const tbd = iso.some(ds => (days[ds].tbd || []).length)
  return {
    columns: [{ key: 'day', label: 'Day' }, { key: 'bmo', label: 'Before the open' }, { key: 'amc', label: 'After the close' },
      ...(tbd ? [{ key: 'tbd', label: 'Time not confirmed' }] : [])],
    rows: iso.map(ds => ({ day: days[ds].label || ds, bmo: cell(days[ds], 'bmo'), amc: cell(days[ds], 'amc'), ...(tbd ? { tbd: cell(days[ds], 'tbd') } : {}) })),
  }
}
function dayLines(ds, d) {
  const parts = []
  for (const k of ['bmo', 'amc', 'tbd']) {
    const list = d[k] || []
    if (!list.length) continue
    parts.push(`${list.slice(0, MAX_PER_SESSION).join(', ')}${list.length > MAX_PER_SESSION ? ` (+${list.length - MAX_PER_SESSION} more)` : ''} ${SESSION_WORD[k]}`)
  }
  const econ = (d.econ || []).slice(0, 6)
  return `${d.label || ds}: ${parts.length ? parts.join('; ') : 'no earnings reports'}${econ.length ? `. Economic: ${econ.join(', ')}` : ''}`
}
async function weekFor(page, iso) {
  const monday = mondayOf(iso)
  if (page?.weekStart === monday && page.days && Object.keys(page.days).length) return { days: page.days, from: 'page' }
  const body = await request(`/api/calendar?week=${encodeURIComponent(monday)}`)
  if (!body?.days) return null
  const days = {}
  for (const [ds, d] of Object.entries(body.days)) {
    days[ds] = { label: d?.label || ds, ...Object.fromEntries(['bmo', 'amc', 'tbd'].map(k => [k, (d?.[k] || []).map(e => upper(e?.sym)).filter(Boolean)])), econ: (d?.econ || []).map(e => String(e?.title || e?.event || e?.name || '')).filter(Boolean) }
  }
  return { days, from: 'server' }
}

let registered = false
export function registerCalendarCapabilities() {
  if (registered) return
  registered = true
  registerTargetKind(calendarKind)
  let routedHere = false
  registerContextProvider({
    key: 'calendar',
    // /charts: sent only with the calendar group, armed by this turn's routing (refreshContext), a reroute included
    refreshGroup: 'calendar',
    refresh: ({ groups } = {}) => { if (groups) routedHere = true },
    build: (host, refFor, { message = '', nl1 = false } = {}) => {
      const s = snap(host)
      const asked = routedHere || nl1 || wordsSelect('calendar', message)
      routedHere = false
      if (!s.page) return host?.widgets && asked ? [{ ref: refFor('calendar', REF) }] : undefined
      const p = s.page
      const days = Object.entries(p.days || {}).map(([ds, d]) => `${ds}:${(d.bmo?.length || 0) + (d.amc?.length || 0) + (d.tbd?.length || 0)} reports`)
      return [{ ref: refFor('calendar', REF), label: 'The earnings calendar page (next report for a symbol; the reports on a day; read only)', week: p.weekLabel || p.weekStart || null, view: p.view, days }]
    },
  })

  registerCapability({
    name: 'calendar.nextReport',
    surfaces: ['calendar'],
    target: 'calendar', query: true,
    summary: 'Say when ONE stock next reports earnings (date and session), from UCT\'s calendar. Use it for "when does NVDA report?", "AMD\'s next earnings date".',
    hints: 'target = the ref of the calendar entry; symbol = the ticker, uppercase.',
    args: { type: 'object', properties: { symbol: { type: 'string' } }, required: ['symbol'], additionalProperties: false },
    fastWhole: true,
    fast: ({ raw }) => {
      const m = /^(?:when (?:does|is|will) \$?([A-Za-z][A-Za-z0-9.-]{0,9}) (?:report|reporting|next report|report next|report earnings|earnings)(?: next| again)?|\$?([A-Za-z][A-Za-z0-9.-]{0,9})(?:'s)? next (?:earnings|report)(?: date)?)[?.!]?$/i.exec(String(raw).trim())
      if (!m) return null
      const sym = upper(m[1] || m[2])
      return TICKER.test(sym) && sym !== 'I' ? { symbol: sym } : null
    },
    async answer(_s, { symbol }) {
      const sym = upper(symbol)
      if (!TICKER.test(sym)) return 'Which stock should I look up?'
      const r = await request(`/api/calendar/next-report?sym=${encodeURIComponent(sym)}`)
      if (!r) return `I couldn't read the calendar for ${sym} right now.`
      if (!r.date) return `UCT's calendar has no upcoming report date for ${sym}.`
      const when = r.timing && SESSION_WORD[r.timing] ? `, ${SESSION_WORD[r.timing]}` : ''
      return { text: `${sym} next reports on ${reportDay(r.date)}${when}.${r.date_est ? ' That day is an estimate: the company has not confirmed it.' : ''}`, link: { href: `/calendar?week=${encodeURIComponent(mondayOf(r.date))}`, label: 'Jump to that week' } }
    },
  })

  registerCapability({
    name: 'calendar.day',
    surfaces: ['calendar', 'charts'],
    target: 'calendar', query: true,
    summary: 'List the earnings reports on ONE day (tickers by session: before the open / after the close), or a whole week. Use it for "what reports on Thursday?", "who reports today?", "what\'s on this week?", "who reports next week?".',
    hints: 'target = the ref of the calendar entry; date = YYYY-MM-DD for one day; for a whole week the words "this week" or "next week" exactly as said (UCT works out the dates, never you), or "week of YYYY-MM-DD" when the member names a date; null = the week on the page. Tickers only — no estimates.',
    args: { type: 'object', properties: { date: { type: ['string', 'null'] } }, required: ['date'], additionalProperties: false },
    fastWhole: true,
    fast: ({ lower, host }) => {
      if (host?.calendarPage && /^(what('s| is) (on|coming|reporting|due) (this|the) week|what reports (are )?(on )?this week|who (reports|is reporting) this week|what('s| is) on the calendar( this week)?)[?.!]?$/.test(lower)) return { date: null }
      const m = /^(?:who (?:reports|is reporting)|what reports(?: are)?(?: on)?|what('s| is) (?:on|reporting|due)|which (?:stocks|names|companies) report) (today|tomorrow|yesterday|monday|tuesday|wednesday|thursday|friday|\d{4}-\d{2}-\d{2})[?.!]?$/.exec(lower)
      if (!m) return null
      const d = dayOf(m[2])
      return d ? { date: d } : null
    },
    async answer(s, { date }) {
      const page = s?.page || null
      const week = date ? weekOf(date) : null
      const want = date && !week ? dayOf(date) : null
      if (date && !week && !want) return `I couldn't read “${date}” as a day — say it as YYYY-MM-DD, or “Thursday”.`
      const anchor = want || week || page?.weekStart || isoOf(Date.now())
      const w = await weekFor(page, anchor)
      if (!w) return 'I couldn\'t read the calendar right now.'
      if (want) {
        const d = w.days[want]
        if (!d) return `${want} isn't in that calendar week.`
        return dayLines(want, d)
      }
      const lines = Object.keys(w.days).sort().map(ds => dayLines(ds, w.days[ds]))
      if (!lines.length) return 'No reports are on that week.'
      const first = Object.keys(w.days).sort()[0]
      return {
        text: [`Earnings reports, week of ${reportDay(first)}.`, ...lines].join('\n'),
        table: weekTable(w.days),
        link: { href: `/calendar?week=${encodeURIComponent(mondayOf(anchor))}`, label: 'Open that week' },
      }
    },
  })
}
